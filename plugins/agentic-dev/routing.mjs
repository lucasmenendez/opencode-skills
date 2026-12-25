// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { agents, availableTargets, parseRef } from './runtime.mjs';
import { resolve, ref, scopes, digest } from './router.mjs';
import { observe, retryAt } from './health.mjs';
import { transaction } from './routing-state.mjs';
import { inspectDelivery, recordIntent, recordOutcome, transition, validateTopic } from './ledger.mjs';

const roles = new Map(agents.map(([id, role]) => [id, role]));
const requireThat = (ok, message) => {
  if (!ok) throw Error(message);
};
// OpenCode materializes the implicit variant as "default" on child sessions.
const matchesModel = (m, expected) =>
  ref(m) === expected || (m.variant === 'default' && m.providerID + '/' + m.id === expected);
const terminal = (s) =>
  s.time?.idle >= (s.time?.busy ?? 0) && ['succeeded', 'failed', 'interrupted'].includes(s.outcome);
const current = (a) => a.segments?.findLast((s) => !s.rejected)?.model ?? a.model;
const changes = (list) => list.filter((value, i) => i && value !== list[i - 1]).length;
const reply = (value) => ({ content: JSON.stringify(value) });
const str = { type: 'string' };
const schema = (properties, required) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const checkReview = (input) =>
  requireThat(
    input.reviewed === true && input.evidence?.trim() && input.evidence.length <= 4000,
    'Review worktree, jobs and history; supply concise evidence'
  );

export async function installRouting(ctx, config, owned, store = transaction) {
  const p = config.routing,
    directory = ctx.location.project.directory || ctx.location.directory;
  const project = digest(directory);
  const session = (sessionID) => ctx.session.get({ sessionID });
  async function closedChild(item, parent) {
    const s = await session(item.sessionID);
    requireThat(
      s?.id === item.sessionID &&
        s.parentID === parent &&
        s.agent === item.agent &&
        terminal(s) &&
        s.model &&
        matchesModel(s.model, current(item)),
      'Child active or unverified'
    );
    return s;
  }
  async function controller(call) {
    const s = await session(call.sessionID);
    requireThat(s?.id === call.sessionID && !s.parentID && !roles.has(call.agent), 'Controller only');
    return s;
  }
  async function latest(topic, parent, taskID) {
    const { state } = await inspectDelivery(directory, topic);
    requireThat(
      state?.parentSessionID === parent && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(taskID ?? ''),
      'Invalid task or parent'
    );
    return state.tasks[taskID]?.attempts ?? [];
  }
  async function choose(request, health, now) {
    const inventory = await ctx.model.list();
    return resolve(config, availableTargets(config, inventory), request, health, now);
  }
  async function reserve(input, call) {
    const parent = call.sessionID,
      topic = validateTopic(input.topic);
    const owner = await controller(call);
    const source = { type: 'tool', messageID: call.messageID, id: call.id };
    await ctx.permission.assert({
      sessionID: parent,
      agent: call.agent,
      source,
      action: 'read',
      resources: ['progress.md', 'state.json'].map((f) => join(directory, '.delivery', topic, f)),
    });
    const { agent, taskID, sessionID } = input,
      role = roles.get(agent);
    requireThat(role && owned.has(agent), 'Unmanaged agent');
    return store(async (state) => {
      const { health, pending } = state;
      const key = digest(parent),
        now = Date.now(),
        old = pending[key];
      requireThat(!old || (!old.attempt && old.expiresAt <= now), 'Pending dispatch; reconcile first');
      const attempts = await latest(topic, parent, taskID),
        last = attempts.at(-1);
      if (sessionID) {
        checkReview(input);
        requireThat(
          last?.sessionID === sessionID && last.agent === agent && last.status === 'returned',
          'Reconcile child before continuing'
        );
        const s = await session(sessionID);
        requireThat(s.parentID === parent && terminal(s) && s.outcome !== 'interrupted', 'Child unavailable');
      } else if (last) {
        requireThat(
          ['failed', 'blocked', 'completed', 'cancelled', 'returned'].includes(last.status),
          'Unresolved attempt'
        );
        checkReview(input);
      }
      for (const a of attempts) if (a.sessionID) await closedChild(a, parent);
      const history = attempts.flatMap(
        (a) => a.segments?.filter((s) => !s.rejected).map((s) => s.model) ?? [a.model]
      );
      const request = {
        agent,
        role,
        model: input.model,
        previous: history.at(-1),
        changes: changes(history),
        exclude: history.filter((m) => m !== history.at(-1)),
      };
      const decision = await choose(request, health, now);
      state.recent = [
        ...(state.recent ?? []),
        {
          key,
          project,
          revision: p.revision,
          at: now,
          taskID,
          agent,
          changes: request.changes,
          kind: decision.kind,
          model: decision.model,
          reason: decision.reason,
          rejected: decision.rejected.slice(0, 8),
        },
      ].slice(-64);
      if (decision.kind === 'blocked') return decision;
      for (const [id, reservation] of Object.entries(pending))
        if (!reservation.attempt && reservation.expiresAt <= now) delete pending[id];
      const model = parseRef(decision.model);
      if (role === 'auditor')
        decision.independence = owner.model?.id === model.id ? 'same-model' : 'unverified';
      const decisionID = randomUUID(),
        expiresAt = now + 120000;
      pending[key] = {
        project,
        topic,
        taskID,
        agent,
        role,
        sessionID,
        request,
        decisionID,
        expiresAt,
        model: decision.model,
        policyRevision: p.revision,
        prior: last?.attempt ?? 0,
        reviewed: !!last,
      };
      return { ...decision, decisionID, expiresAt, role, agent };
    });
  }
  const routeFields = (d) => ({
    decisionID: d.decisionID,
    policyRevision: d.policyRevision,
    model: d.model,
    routingReason: 'priority',
    quotaScope: scopes(p, parseRef(d.model))[0],
    createdAt: new Date().toISOString(),
  });
  const mutate = (d, parent, fn) => transition(directory, d.topic, parent, d.taskID, d.attempt, fn);
  async function delivery(input, call) {
    const parent = call.sessionID,
      key = digest(parent);
    await controller(call);
    return store(async ({ pending }) => {
      const d = pending[key],
        matches = d && d.project === project && d.topic === input.topic && d.taskID === input.taskID;
      if (input.operation === 'intent') {
        requireThat(
          matches &&
            d.decisionID === input.decisionID &&
            !d.attempt &&
            d.expiresAt > Date.now() &&
            d.policyRevision === p.revision &&
            ['agent', 'model', 'role', 'sessionID'].every((k) => input[k] === undefined || input[k] === d[k]),
          'Invalid reservation'
        );
        const last = (await latest(d.topic, parent, d.taskID)).at(-1);
        requireThat((last?.attempt ?? 0) === d.prior, 'Attempt changed');
        const segment = routeFields(d);
        if (d.reviewed) segment.reviewed = true;
        if (d.sessionID) {
          d.attempt = d.prior;
          return mutate(d, parent, (a) => {
            requireThat(a.status === 'returned' && a.sessionID === d.sessionID, 'Child changed');
            a.segments ??= [{ model: a.model }];
            a.segments.push(segment);
            a.status = 'dispatching';
          });
        }
        const item = await recordIntent(
          directory,
          d.topic,
          { ...input, agent: d.agent, role: d.role, model: d.model, effort: parseRef(d.model).variant },
          parent,
          { ...segment, segments: [segment], previousAttempt: d.prior || undefined }
        );
        d.attempt = item.attempt;
        return item;
      }
      const a = (await latest(input.topic, parent, input.taskID)).at(-1);
      requireThat(a && a.attempt === input.attempt, 'Unknown attempt');
      if (input.operation === 'attach') {
        requireThat(
          a.sessionID && a.sessionID === input.sessionID,
          'Only native metadata can attach a child'
        );
        return a;
      }
      if (input.operation === 'reconcile') {
        checkReview(input);
        const result = await transition(
          directory,
          input.topic,
          parent,
          input.taskID,
          a.attempt,
          async (item, state) => {
            requireThat(['ambiguous', 'dispatching', 'running'].includes(item.status), 'Already closed');
            const id = item.sessionID ?? (matches && d.childID);
            requireThat(!input.sessionID || input.sessionID === id, 'Missing native correlation');
            const segment = item.segments?.at(-1);
            if (
              item.status === 'dispatching' &&
              segment?.decisionID &&
              !segment.callID &&
              (!matches || !d.callID)
            ) {
              segment.rejected = true;
              item.status = item.sessionID ? 'returned' : 'blocked';
            } else if (!id) {
              throw Error('Missing native child evidence');
            } else {
              requireThat(
                !Object.values(state.tasks).some((t) =>
                  t.attempts.some((x) => x !== item && x.sessionID === id)
                ),
                'Duplicate child'
              );
              const s = await session(id);
              requireThat(
                s.id === id && s.parentID === parent && s.agent === item.agent && terminal(s),
                'Verify terminal child and parent'
              );
              requireThat(s.model && matchesModel(s.model, current(item)), 'Model mismatch');
              item.sessionID = id;
              item.observedModel = ref(s.model);
              if (segment) segment.observedModel = item.observedModel;
              item.status = s.outcome === 'interrupted' ? 'cancelled' : 'returned';
              item.nativeOutcome = s.outcome;
            }
            item.evidence.push({ at: new Date().toISOString(), text: input.evidence, reviewed: true });
          }
        );
        if (matches) delete pending[key];
        return result;
      }
      if (input.operation === 'outcome') {
        requireThat(!matches && !['dispatching', 'ambiguous'].includes(a.status), 'Reconcile dispatch first');
        if (a.sessionID) {
          const s = await closedChild(a, parent);
          requireThat(
            s.outcome === 'succeeded' ||
              ['failed', 'blocked', 'cancelled', 'ambiguous'].includes(input.status),
            'Review failed child'
          );
        }
        if (input.status === 'completed')
          requireThat(a.nativeOutcome !== 'failed', 'Failed child requires recovery');
        return recordOutcome(directory, input.topic, input, parent);
      }
      throw Error('Unsupported route operation');
    });
  }
  const targets = [...new Set(Object.values(config).flat().map(ref))];
  function providerStatus(health) {
    return targets.map((model) => ({
      model,
      scopes: scopes(p, parseRef(model)).map((k) => {
        const { state = 'unknown', source, at, until, lease } = health[k] ?? {};
        return {
          scope: k.split(':')[0],
          state,
          source,
          at,
          ageMs: at === undefined ? undefined : Math.max(0, Date.now() - at),
          until,
          lease,
        };
      }),
    }));
  }
  await ctx.tool.transform((editor) => {
    for (const [name, description, input, execute] of [
      [
        'agentic_model_resolve',
        'Reserve an approved target before intent. For continuation supply sessionID, reviewed and evidence.',
        schema(
          {
            topic: str,
            taskID: str,
            agent: str,
            model: str,
            sessionID: str,
            reviewed: { type: 'boolean' },
            evidence: str,
          },
          ['topic', 'taskID', 'agent']
        ),
        reserve,
      ],
      [
        'agentic_provider_status',
        'Show observed quota, provider and model health. Unknown quota is not a balance estimate.',
        schema({}, []),
        async (_, call) => {
          await controller(call);
          return store(({ health }) => providerStatus(health));
        },
      ],
      [
        'agentic_routing_status',
        'Inspect configured target health and pending dispatch without inference.',
        schema({}, []),
        async (_, call) => {
          await controller(call);
          return store(({ pending, recent = [] }) => {
            const key = digest(call.sessionID),
              d = pending[key];
            return {
              pending:
                d?.project === project
                  ? { topic: d.topic, taskID: d.taskID, attempt: d.attempt, expiresAt: d.expiresAt }
                  : null,
              decisions: recent
                .filter((r) => r.key === key && r.project === project && r.revision === p.revision)
                .slice(-10)
                .map(({ at, agent, taskID, changes, model, kind, reason, rejected }) => ({
                  at,
                  agent,
                  taskID,
                  changes,
                  model,
                  kind,
                  reason,
                  rejected,
                })),
            };
          });
        },
      ],
    ]) {
      requireThat(!editor.get(name), 'Routing tool collision');
      editor.add({
        name,
        description,
        input,
        options: { codemode: false },
        execute: async (i, c) => reply(await execute(i, c)),
      });
    }
  });
  await ctx.tool.hook('execute.before', async (e) => {
    if (e.tool !== 'subagent') return;
    const input = e.input ?? {};
    if (!owned.has(input.agent)) {
      if (input.sessionID)
        requireThat(!owned.has((await session(input.sessionID)).agent), 'Cannot reassign routed child');
      return;
    }
    await controller(e);
    const key = digest(e.sessionID);
    const approved = await store(async ({ pending, health }) => {
      const d = pending[key];
      requireThat(
        d?.project === project &&
          d.attempt &&
          !d.callID &&
          e.id &&
          e.messageID &&
          d.agent === input.agent &&
          (input.sessionID || undefined) === d.sessionID,
        'Missing or consumed intent'
      );
      const now = Date.now(),
        choice = await choose(d.request, health, now);
      const valid =
        owned.has(d.agent) &&
        d.policyRevision === p.revision &&
        d.expiresAt > now &&
        choice.model === d.model &&
        (!input.model || input.model === d.model);
      const attempts = await latest(d.topic, e.sessionID, d.taskID);
      for (const a of attempts) if (a.sessionID && a.attempt !== d.attempt) await closedChild(a, e.sessionID);
      if (d.sessionID) {
        const s = await session(d.sessionID);
        requireThat(
          s.parentID === e.sessionID && terminal(s) && s.outcome !== 'interrupted',
          'Child active or cancelled'
        );
      }
      await mutate(d, e.sessionID, (a) => {
        const seg = a.segments.at(-1);
        requireThat(
          a.status === 'dispatching' &&
            seg.decisionID === d.decisionID &&
            !seg.callID &&
            current(a) === d.model,
          'Invalid intent'
        );
        if (!valid || d.expiresAt <= Date.now()) {
          a.status = a.sessionID ? 'returned' : 'blocked';
          seg.rejected = true;
          seg.failureClass = 'rejected';
          return;
        }
        seg.callID = d.callID = e.id;
        seg.messageID = d.messageID = e.messageID;
      });
      if (!d.callID) {
        delete pending[key];
        return;
      }
      for (const k of scopes(p, parseRef(d.model))) {
        const r = health[k];
        if (r?.until <= now) r.lease = now + 60000;
      }
      return d.model;
    });
    requireThat(approved, 'Route rejected; resolve again');
    e.input = { ...input, model: approved };
    if (!input.sessionID) delete e.input.sessionID;
  });
  await ctx.tool.hook('execute.after', async (e) => {
    if (e.tool !== 'subagent' || !owned.has(e.input?.agent)) return;
    await store(async ({ pending }) => {
      const key = digest(e.sessionID),
        d = pending[key];
      if (!d || d.project !== project || d.callID !== e.id || d.messageID !== e.messageID) return;
      const id = e.status === 'completed' ? e.result?.metadata?.sessionID : undefined;
      if (id && (!d.sessionID || d.sessionID === id)) d.childID = id;
      const child = id ? await session(id).catch(() => undefined) : undefined;
      await mutate(d, e.sessionID, (a, state) => {
        const seg = a.segments.at(-1);
        requireThat(seg.callID === e.id && a.status === 'dispatching', 'Dispatch changed');
        const duplicate = Object.values(state.tasks).some((t) =>
          t.attempts.some((x) => x !== a && x.sessionID === id)
        );
        if (
          !child ||
          child.id !== id ||
          child.parentID !== e.sessionID ||
          child.agent !== a.agent ||
          duplicate ||
          (d.sessionID && d.sessionID !== id) ||
          !child.model ||
          !matchesModel(child.model, d.model) ||
          e.input.model !== d.model
        ) {
          a.status = 'ambiguous';
          seg.failureClass = 'unverified-child';
          return;
        }
        a.sessionID = id;
        a.status = 'running';
        a.observedModel = seg.observedModel = ref(child.model);
        delete a.nativeOutcome;
        delete pending[key];
      });
    });
  });
  function managed(e) {
    const role = roles.get(e.agent);
    return (
      owned.has(e.agent) &&
      role &&
      (config[e.agent].length ? config[e.agent] : config[role]).some((m) => matchesModel(e.model, ref(m)))
    );
  }
  await ctx.session.hook('http.response', async (e) => {
    if (!managed(e)) return;
    const now = Date.now(),
      status = e.response.status,
      after = retryAt(e.response.headers.get('retry-after'), now);
    await store(({ health }) => observe(health, p, e.model, { status, after, source: 'http' }, now));
  });
  const controllerRoute =
    p.controller?.enabled && p.failover && p.maxFailovers > 0 ? watchController(ctx, p, store) : undefined;
  await ctx.session.hook('retry', async (e) => {
    if (!managed(e)) {
      if (e.error.type === 'provider.quota' && controllerRoute && (await controllerRoute.record(e)))
        e.decision = { retry: false };
      return;
    }
    const { type, status, retryAfterMs } = e.error,
      now = Date.now();
    const quota = type === 'provider.quota';
    if (quota || status === 401) e.decision = { retry: false };
    const after = retryAfterMs > 0 ? now + retryAfterMs : undefined;
    await store(({ health }) => {
      const [, provider, model] = scopes(p, e.model);
      const recent = health[status === 401 ? provider : model];
      if (!quota && status && recent?.status === status && recent.at >= now - 2000) return;
      observe(
        health,
        p,
        e.model,
        { type: quota ? 'quota_exhausted' : type, status, after, reset: after, source: 'retry' },
        now
      );
    });
  });
  return { delivery, controller, cleanup: controllerRoute?.cleanup };
}

// A retry hook runs inside the failing stream. Only the matching terminal
// event may change the next turn's selection. Never submit another prompt.
function watchController(ctx, p, store) {
  const chain = p.controller.models;
  const waiting = new Map();
  const abort = new AbortController();
  async function record(e) {
    if (roles.has(e.agent)) return false;
    const source = chain.find((model) => matchesModel(e.model, model));
    if (!source) return false;
    const session = await ctx.session.get({ sessionID: e.sessionID });
    if (
      session.id !== e.sessionID ||
      session.parentID ||
      !session.model ||
      !matchesModel(session.model, source)
    )
      return false;
    const now = Date.now();
    for (const [id, { at }] of waiting) if (now - at > 60000) waiting.delete(id);
    waiting.set(e.sessionID, { at: now, source });
    return true;
  }
  async function listen() {
    for await (const event of ctx.event.subscribe({
      types: ['session.execution.failed'],
      signal: abort.signal,
    })) {
      if (abort.signal.aborted) return;
      const { sessionID, error } = event.data;
      const { at, source } = waiting.get(sessionID) ?? {};
      if (!at || error?.type !== 'provider.quota' || event.created < at || event.created - at > 60000)
        continue;
      waiting.delete(sessionID);
      try {
        await switchFailedController(ctx, p, store, event, abort.signal, source);
      } catch {
        console.warn('agentic-dev: controller switch unconfirmed; verify the session model manually');
      }
    }
  }
  listen().catch(() => {
    if (!abort.signal.aborted) console.warn('agentic-dev: controller event stream unavailable');
  });
  return { record, cleanup: () => abort.abort() };
}

export async function switchFailedController(ctx, p, store, event, signal, expectedSource) {
  if (
    !p.controller?.enabled ||
    !p.failover ||
    !p.maxFailovers ||
    event.type !== 'session.execution.failed' ||
    event.data.error?.type !== 'provider.quota'
  )
    return;
  const chain = p.controller.models;
  const { sessionID, error } = event.data;
  const get = () => ctx.session.get({ sessionID });
  const failed = await get();
  const index = chain.findIndex((model) => failed.model && matchesModel(failed.model, model));
  if (index < 0 || (expectedSource && chain[index] !== expectedSource)) return;
  const primary = chain[index];
  const eligible = (s) =>
    s.id === sessionID &&
    !s.parentID &&
    !roles.has(s.agent) &&
    s.outcome === 'failed' &&
    terminal(s) &&
    s.time.idle === event.created &&
    s.model &&
    matchesModel(s.model, primary);
  if (!eligible(failed)) return;
  // Only move forward, even if an earlier provider has since recovered.
  const remaining = chain.slice(index + 1).map(parseRef);
  const config = { routing: p, controller: remaining };
  const targets = availableTargets(config, remaining.length ? await ctx.model.list() : [], ['controller']);
  await store(async (state) => {
    const now = Date.now();
    const reset = error.retryAfterMs > 0 ? event.created + error.retryAfterMs : undefined;
    observe(
      state.health,
      p,
      parseRef(primary),
      { type: 'quota_exhausted', source: 'retry', reset },
      event.created
    );
    const request = { agent: 'controller', role: 'controller', previous: primary, changes: index };
    const choice = resolve(config, targets, request, state.health, now);
    if (signal?.aborted || choice.kind !== 'selected') return;
    const fallback = choice.model;
    const candidate = parseRef(fallback);
    const latest = await get();
    if (signal?.aborted || !eligible(latest) || latest.time.busy !== failed.time.busy) return;
    await ctx.session.switchModel({ sessionID, model: candidate });
    const updated = await get();
    requireThat(updated.model && matchesModel(updated.model, fallback), 'Controller switch unverified');
    state.recent = [
      ...(state.recent ?? []),
      {
        key: digest(sessionID),
        project: digest(ctx.location.project.directory || ctx.location.directory),
        revision: p.revision,
        at: now,
        agent: 'controller',
        changes: index + 1,
        kind: 'selected',
        model: fallback,
        reason: 'provider.quota',
        rejected: choice.rejected,
      },
    ].slice(-64);
  });
}
