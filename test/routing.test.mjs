// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOptions } from '../plugins/agentic-dev/runtime.mjs';
const models = { fast: ['a/org/m', 'b/org/m'] };
test('reject unsafe routing policy', () => {
  for (const field of [
    { strategy: 'random' },
    { maxFailovers: -1 },
    { cooldownSeconds: 0 },
    { failover: 1 },
    { token: 'secret' },
  ])
    assert.throws(() => parseOptions({ models, routing: { enabled: true, ...field } }));
});
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { availableTargets, parseRef } from '../plugins/agentic-dev/runtime.mjs';
import { resolve, ref } from '../plugins/agentic-dev/router.mjs';
import { observe, retryAt } from '../plugins/agentic-dev/health.mjs';
import { transaction } from '../plugins/agentic-dev/routing-state.mjs';
import { installRouting, switchFailedController } from '../plugins/agentic-dev/routing.mjs';
import { initializeDelivery, inspectDelivery } from '../plugins/agentic-dev/ledger.mjs';
const a = parseRef('a/org/m'),
  b = parseRef('b/org/m');
const inventory = [a, b].map((m) => ({ ...m, type: 'chat', capabilities: { tools: true } }));
const agent = 'agentic-worker',
  request = { agent, role: 'fast' };
const routing = {
  enabled: true,
  failover: true,
  providers: {
    a: { quotaScope: 'one', billingVerified: true },
    b: { quotaScope: 'two', billingVerified: true },
  },
};
const config = parseOptions({ models, routing });
function select(c = config, h = {}, r = request, now = 100, list = inventory) {
  return resolve(c, availableTargets(c, { data: list }), r, h, now);
}
test('routing is opt-in and validates inventory and strict billing', () => {
  assert.equal(parseOptions({ models }).routing, undefined);
  assert.equal(select().model, ref(a));
  assert.equal(select(parseOptions({ models, routing: { enabled: true } })).kind, 'blocked');
  assert.equal(select(config, {}, { ...request, model: 'other/m' }).reason, 'unauthorized');
  assert.equal(select(config, {}, request, 100, [{ ...inventory[0], type: 'image' }, b]).kind, 'blocked');
  for (const target of ['a/org/m#high', 'a/missing']) {
    assert.equal(select(parseOptions({ models: { ...models, [agent]: [target] }, routing })).kind, 'blocked');
  }
  assert.throws(() => parseOptions({ models: { fast: [ref(a), ref(a)] }, routing }));
});
test('rate limit, shared quota, unknown reset, disabled failover and budget', () => {
  const h = {};
  observe(h, routing, a, { status: 429, after: 500 }, 100);
  assert.equal(select(config, h).model, ref(b));
  assert.equal(select(config, h, request, 500).model, ref(a));
  assert.equal(select(config, h, { ...request, previous: ref(a), changes: 2 }).kind, 'blocked');
  assert.equal(select(parseOptions({ models, routing: { ...routing, failover: false } }), h).kind, 'blocked');
  observe(h, routing, a, { status: 200 }, 90);
  assert.equal(h['model:a/org/m'].at, 100);
  observe(h, routing, a, { type: 'quota_exhausted' }, 200);
  assert.equal(h['quota:one'].until, undefined);
  const shared = parseOptions({
    models,
    routing: { ...routing, providers: { a: routing.providers.a, b: routing.providers.a } },
  });
  assert.equal(select(shared, h, request, 1e9).kind, 'blocked');
  assert.equal(select(config, h, request, 1e9).model, ref(b));
  observe(h, routing, b, { status: 401 }, 300);
  assert.equal(select(config, h).kind, 'blocked');
});
test('Retry-After dates, narrow model scope and unknown errors', () => {
  assert.equal(retryAt('10', 100), 10100);
  assert.equal(retryAt('Thu, 01 Jan 1970 00:01:00 GMT', 10), 60000);
  for (const value of ['never', '-1', '1.5', '']) assert.equal(retryAt(value, 0), undefined);
  const h = {};
  for (const status of [400, 403, 404]) observe(h, routing, a, { status }, 100);
  assert.deepEqual(h, {});
  observe(h, routing, a, { status: 503 }, 100);
  observe(h, routing, a, { status: 503 }, 200, () => 0);
  assert.equal(h['model:a/org/m'].state, 'cooldown');
  assert.deepEqual(Object.keys(h), ['model:a/org/m']);
});
function temp(t) {
  const path = mkdtempSync(join(tmpdir(), 'route-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
test('serialize concurrent transactions and fail closed on corrupt state', async (t) => {
  const dir = temp(t);
  await Promise.all(
    [1, 2, 3].map((i) =>
      transaction((s) => (s.health['model:' + i] = { at: Date.now(), state: 'ready' }), dir)
    )
  );
  assert.equal(await transaction((s) => Object.keys(s.health).length, dir), 3);
  const path = join(dir, 'routing.json');
  writeFileSync(path, '{bad');
  await assert.rejects(transaction(() => {}, dir));
  assert.equal(readFileSync(path, 'utf8'), '{bad');
});
async function fixture(t) {
  const dir = temp(t),
    parent = 'parent',
    hooks = {},
    tools = {},
    sessions = { parent: { id: parent } };
  for (const topic of ['demo', 'other']) {
    mkdirSync(join(dir, '.delivery', topic), { recursive: true });
    writeFileSync(join(dir, '.delivery', topic, 'progress.md'), '# Task');
    await initializeDelivery(dir, topic, parent);
  }
  const hook = (name, fn) => (hooks[name] = fn);
  const ctx = {
    location: { project: { directory: dir } },
    model: { list: async () => ({ data: inventory }) },
    permission: { assert: async () => {} },
    session: { hook, get: async ({ sessionID }) => sessions[sessionID] },
    tool: { hook, transform: (fn) => fn({ get: (name) => tools[name], add: (v) => (tools[v.name] = v) }) },
  };
  const store = (fn) => transaction(fn, join(dir, 'store'));
  const { delivery } = await installRouting(ctx, config, new Set([agent]), store);
  const call = { sessionID: parent, agent: 'build', id: 'call', messageID: 'msg' };
  const input = { topic: 'demo', taskID: 'task', agent };
  const reserve = async (extra = {}, caller = call) =>
    JSON.parse((await tools.agentic_model_resolve.execute({ ...input, ...extra }, caller)).content);
  const intent = async (d) => delivery({ ...input, operation: 'intent', decisionID: d.decisionID }, call);
  const event = { ...call, tool: 'subagent', input: { agent, prompt: 'preserve' } };
  const inspect = async () => (await inspectDelivery(dir, 'demo')).state.tasks.task.attempts.at(-1);
  return { tools, hooks, store, call, reserve, intent, event, inspect, sessions, delivery, input };
}
test('single pending parent across topics, no worker mutation or override bypass', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.reserve({}, { ...f.call, agent }), /Controller/);
  const d = await f.reserve();
  await assert.rejects(f.reserve({ topic: 'other' }), /Pending/);
  await f.intent(d);
  await assert.rejects(f.intent(d));
  f.event.input.model = 'unapproved/model';
  await assert.rejects(f.hooks['execute.before'](f.event), /rejected/);
  assert.equal((await f.inspect()).status, 'blocked');
});
test('health change after intent closes it without changing destination', async (t) => {
  const f = await fixture(t);
  await f.intent(await f.reserve());
  await f.hooks['retry']({
    agent,
    model: a,
    error: { type: 'provider.quota', status: 429, message: 'sensitive' },
  });
  await assert.rejects(f.hooks['execute.before'](f.event));
  assert.equal((await f.inspect()).model, ref(a));
  assert.equal((await f.reserve({ reviewed: true, evidence: 'no child' })).model, ref(b));
  assert.equal(await f.store((s) => JSON.stringify(s).includes('sensitive')), false);
});
test('lost attach blocks replay and unrelated child reconciliation', async (t) => {
  const f = await fixture(t);
  await f.intent(await f.reserve());
  await f.hooks['execute.before'](f.event);
  assert.deepEqual(f.event.input, { agent, prompt: 'preserve', model: ref(a) });
  await assert.rejects(f.hooks['execute.before'](f.event));
  await f.hooks['execute.after']({ ...f.event, status: 'error' });
  assert.equal((await f.inspect()).status, 'ambiguous');
  f.sessions.stranger = {
    id: 'stranger',
    agent,
    parentID: 'parent',
    model: a,
    time: { idle: 1 },
    outcome: 'succeeded',
  };
  await assert.rejects(
    f.delivery(
      {
        ...f.input,
        operation: 'reconcile',
        attempt: 1,
        sessionID: 'stranger',
        reviewed: true,
        evidence: 'unknown',
      },
      f.call
    )
  );
  await assert.rejects(f.reserve());
});
test('active child cannot be closed; continuation needs terminal evidence and retains ID', async (t) => {
  const f = await fixture(t);
  await f.intent(await f.reserve());
  await f.hooks['execute.before'](f.event);
  const s = (f.sessions.child = {
    id: 'child',
    agent,
    parentID: 'parent',
    model: a,
    time: { busy: 20, idle: 10 },
    outcome: 'failed',
  });
  await f.hooks['execute.after']({
    ...f.event,
    status: 'completed',
    result: { metadata: { sessionID: 'child' } },
  });
  const review = {
    ...f.input,
    operation: 'reconcile',
    attempt: 1,
    evidence: 'checked worktree and jobs',
    reviewed: true,
  };
  await assert.rejects(f.delivery(review, f.call));
  await assert.rejects(f.delivery({ ...review, operation: 'outcome', status: 'failed' }, f.call));
  s.time.idle = 30;
  await f.delivery(review, f.call);
  await f.hooks.retry({ agent, model: a, error: { type: 'provider.quota' } });
  const d = await f.reserve({ ...review, sessionID: 'child' });
  await f.intent(d);
  f.event.input = { agent, sessionID: 'child' };
  await f.hooks['execute.before'](f.event);
  s.model = b;
  await f.hooks['execute.after']({
    ...f.event,
    status: 'completed',
    result: { metadata: { sessionID: 'child' } },
  });
  const record = await f.inspect();
  assert.equal(record.sessionID, 'child');
  assert.deepEqual(
    record.segments.map((x) => x.model),
    [ref(a), ref(b)]
  );
});
test('expired intent is closed before execution and stale state cannot reopen it', async (t) => {
  const f = await fixture(t);
  await f.intent(await f.reserve());
  await f.store(({ pending }) => (Object.values(pending)[0].expiresAt = 0));
  await assert.rejects(f.hooks['execute.before'](f.event), /rejected/);
  assert.equal((await f.inspect()).status, 'blocked');
  await assert.rejects(f.hooks['execute.before'](f.event), /consumed/);
});
test('half-open model permits only one lease and preserves the external cooldown', async (t) => {
  const f = await fixture(t);
  await f.store(({ health }) => observe(health, routing, a, { status: 429, after: 2 }, 1));
  await f.intent(await f.reserve());
  await f.hooks['execute.before'](f.event);
  const h = await f.store(({ health }) => health);
  assert.equal(select(config, h, request, Date.now()).model, ref(b));
  assert.equal(select(config, h, request, h['model:a/org/m'].lease + 1).model, ref(a));
});
test('quota stops native retry, cancellation and pre-HTTP errors never invent quota', async (t) => {
  const f = await fixture(t);
  for (const type of ['provider.no-route', 'cancelled', 'context-overflow']) {
    const event = { agent, model: a, error: { type }, decision: { retry: false } };
    await f.hooks.retry(event);
  }
  assert.deepEqual(await f.store((s) => s.health), {});
  const e = { agent, model: a, error: { type: 'provider.quota' }, decision: { retry: true } };
  await f.hooks.retry(e);
  assert.equal(e.decision.retry, false);
  assert.equal((await f.reserve()).model, ref(b));
});
test('status tools report sanitized evidence and decisions only to the controller', async (t) => {
  const f = await fixture(t);
  await f.hooks['http.response']({
    model: a,
    agent,
    response: new Response('private response', {
      status: 429,
      headers: { 'retry-after': '90', authorization: 'private header' },
    }),
  });
  await f.reserve();
  const health = JSON.parse((await f.tools.agentic_provider_status.execute({}, f.call)).content);
  assert.equal(health[0].scopes[2].source, 'http');
  assert.equal(health[0].scopes[0].state, 'unknown');
  assert.equal(JSON.stringify(health).includes('private'), false);
  const routes = JSON.parse((await f.tools.agentic_routing_status.execute({}, f.call)).content);
  assert.equal(routes.decisions[0].model, ref(b));
  assert.equal(routes.decisions[0].rejected[0].reason, 'cooldown');
  await assert.rejects(f.tools.agentic_provider_status.execute({}, { ...f.call, agent }), /Controller/);
});
test('independent processes serialize a half-open probe across restarts', async (t) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const dir = temp(t);
  const moduleURL = new URL('../plugins/agentic-dev/routing-state.mjs', import.meta.url);
  const code = `import {transaction} from ${JSON.stringify(moduleURL.href)};
   const result=await transaction(async ({health})=>{
     if(health['model:a/m']?.lease>Date.now()) return 'blocked';
     await new Promise(resolve=>setTimeout(resolve,30));
     health['model:a/m']={state:'cooldown',at:1,until:2,lease:Date.now()+60000};
     return 'probe';
   },process.argv[1]);
   console.log(result);`;
  const outputs = await Promise.all(
    [1, 2].map(() => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, dir]))
  );
  assert.deepEqual(outputs.map((x) => x.stdout.trim()).sort(), ['blocked', 'probe']);
});
test('controller switch requires opt-in, an ordered list of distinct providers', () => {
  const controller = { enabled: true, models: ['a/org/m', 'b/org/m'] };
  assert.doesNotThrow(() => parseOptions({ models, routing: { ...routing, controller } }));
  assert.doesNotThrow(() =>
    parseOptions({
      models,
      routing: { ...routing, controller: { enabled: true, models: ['a/org/m', 'b/org/m', 'c/m'] } },
    })
  );
  for (const list of [[], ['a/org/m'], ['a/org/m', 'a/other'], ['a/org/m', 'b/org/m', 'a/m']])
    assert.throws(() =>
      parseOptions({ models, routing: { ...routing, controller: { enabled: true, models: list } } })
    );
});
test('controller switch only on current terminal quota failure, without replay', async () => {
  const p = { ...config.routing, controller: { enabled: true, models: [ref(a), ref(b)] } };
  const failure = {
    type: 'session.execution.failed',
    created: 20,
    data: { sessionID: 'root', error: { type: 'provider.quota' } },
  };
  const root = { id: 'root', agent: 'build', outcome: 'failed', time: { busy: 5, idle: 20 }, model: a };
  let current,
    changes = 0;
  const ctx = {
    location: { project: { directory: '/demo' } },
    model: { list: async () => inventory },
    session: {
      get: async () => current,
      switchModel: async ({ sessionID, model }) => {
        assert.equal(sessionID, 'root');
        changes++;
        current = { ...current, model };
      },
      prompt: () => assert.fail('never replay'),
    },
  };
  const state = { health: {} },
    store = (fn) => fn(state);
  for (const invalid of [
    { parentID: 'other' },
    { agent },
    { model: b },
    { outcome: 'interrupted' },
    { time: { busy: 30, idle: 20 } },
    { time: { busy: 5, idle: 21 } },
  ]) {
    current = { ...root, ...invalid };
    await switchFailedController(ctx, p, store, failure);
  }
  current = root;
  await switchFailedController(ctx, p, store, {
    ...failure,
    data: { sessionID: 'root', error: { type: 'provider.rate-limit' } },
  });
  await switchFailedController(ctx, config.routing, store, failure);
  await switchFailedController(ctx, p, store, failure, AbortSignal.abort());
  // The user selects a different model between the first read and the locked check.
  await switchFailedController(
    ctx,
    p,
    (fn) => {
      current = { ...root, model: b };
      return store(fn);
    },
    failure
  );
  current = root;
  state.health['quota:two'] = { state: 'exhausted', at: 10 };
  await switchFailedController(ctx, p, store, failure);
  assert.equal(changes, 0);
  delete state.health['quota:two'];
  await switchFailedController(ctx, p, store, failure);
  await switchFailedController(ctx, p, store, failure);
  assert.equal(changes, 1);
  assert.equal(current.model.providerID, 'b');
  assert.equal(state.health['quota:one'].state, 'exhausted');
});
test('three-provider routing skips exhausted or unverified scopes and never wraps around', async () => {
  const chain = ['a/org/m', 'b/org/m', 'c/org/m'];
  const providers = { ...routing.providers, c: { billingVerified: true, quotaScope: 'three' } };
  const options = {
    models: { fast: chain },
    routing: { ...routing, providers, controller: { enabled: true, models: chain } },
  };
  const config = parseOptions(options);
  const c = parseRef(chain[2]);
  const list = [...inventory, { ...c, type: 'chat', capabilities: { tools: true } }];
  const health = {};
  for (const target of [a, b, c]) {
    assert.equal(select(config, health, request, 100, list).model, ref(target));
    observe(health, config.routing, target, { type: 'quota_exhausted' }, 100);
  }
  assert.equal(select(config, health, request, 100, list).kind, 'blocked');
  const p = config.routing;
  const session = { id: 'root', model: a, outcome: 'failed', time: { busy: 1, idle: 2 } };
  const switches = [];
  const ctx = {
    location: { project: { directory: '/demo' } },
    model: { list: async () => list },
    session: {
      get: async () => session,
      switchModel: async ({ model }) => {
        session.model = model;
        switches.push(ref(model));
      },
    },
  };
  const failure = {
    type: 'session.execution.failed',
    created: 2,
    data: { sessionID: 'root', error: { type: 'provider.quota' } },
  };
  const state = { health: {} };
  const run = (source, policy = p) =>
    switchFailedController(ctx, policy, (fn) => fn(state), failure, undefined, source);
  await run(chain[0]);
  assert.deepEqual(switches, [chain[1]]);
  await run(chain[0]);
  await run(chain[1], { ...p, maxFailovers: 1 });
  assert.deepEqual(switches, [chain[1]]);
  delete state.health['quota:one'];
  await run(chain[1]);
  await run(chain[2]);
  assert.deepEqual(switches, [chain[1], chain[2]]);
  assert.equal(state.health['quota:three'].state, 'exhausted');
  session.model = a;
  state.health = {};
  await run(chain[0], {
    ...p,
    providers: { ...providers, b: { quotaScope: 'two', billingVerified: false } },
  });
  assert.equal(switches.at(-1), chain[2]);
  assert.equal(switches.length, 3);
});
