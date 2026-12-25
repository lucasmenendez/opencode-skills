// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash } from 'node:crypto';

export const ref = (m) => m.providerID + '/' + m.id + (m.variant ? '#' + m.variant : '');
export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function check(value, keys) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw Error('Invalid routing settings');
}
export function policy(raw, models, parseRef) {
  check(raw, [
    'enabled',
    'failover',
    'strategy',
    'allowOverage',
    'maxFailovers',
    'cooldownSeconds',
    'providers',
    'controller',
  ]);
  const p = {
    enabled: false,
    strategy: 'priority',
    failover: false,
    allowOverage: false,
    maxFailovers: 2,
    cooldownSeconds: 300,
    providers: {},
    ...raw,
  };
  for (const key of ['enabled', 'failover', 'allowOverage'])
    if (typeof p[key] !== 'boolean') throw Error('Invalid ' + key);
  for (const [key, min, max] of [
    ['maxFailovers', 0, 10],
    ['cooldownSeconds', 1, 86400],
  ])
    if (!Number.isInteger(p[key]) || p[key] < min || p[key] > max) throw Error('Invalid ' + key);
  if (p.strategy !== 'priority') throw Error('Only priority routing is supported');
  if (p.controller !== undefined) {
    check(p.controller, ['enabled', 'models']);
    if (
      (p.controller.enabled !== undefined && typeof p.controller.enabled !== 'boolean') ||
      (p.controller.models !== undefined && !Array.isArray(p.controller.models))
    )
      throw Error('Invalid controller settings');
    const chain = p.controller.models?.map(parseRef) ?? [];
    if (
      p.controller.enabled &&
      (chain.length < 2 || new Set(chain.map((m) => m.providerID)).size !== chain.length)
    )
      throw Error('Controller requires at least two models on distinct providers');
    if (p.controller.models && new Set(p.controller.models).size !== p.controller.models.length)
      throw Error('Duplicate controller model');
  }
  check(p.providers, Object.keys(p.providers ?? {}));
  for (const [id, v] of Object.entries(p.providers)) {
    check(v, ['quotaScope', 'billingVerified']);
    if (
      !/^[a-zA-Z0-9._-]{1,100}$/.test(id) ||
      typeof v.quotaScope !== 'string' ||
      !/^[a-zA-Z0-9._-]{1,100}$/.test(v.quotaScope) ||
      (v.billingVerified !== undefined && typeof v.billingVerified !== 'boolean')
    )
      throw Error('Invalid provider policy');
  }
  if (p.enabled)
    for (const list of Object.values(models)) {
      if (new Set(list.map(ref)).size !== list.length) throw Error('Duplicate routing target');
    }
  return { ...p, revision: digest([models, p]) };
}
export function scopes(p, m) {
  return [
    'quota:' + (p.providers[m.providerID]?.quotaScope ?? m.providerID),
    'provider:' + m.providerID,
    'model:' + m.providerID + '/' + m.id,
  ];
}
export function resolve(
  config,
  targets,
  { agent, role, model, previous, exclude = [], changes = 0 },
  health,
  now
) {
  const p = config.routing,
    key = config[agent]?.length ? agent : role;
  const rejected = [];
  const block = (reason) => {
    const times = rejected.flatMap((r) => (r.until > now ? [r.until] : []));
    return {
      kind: 'blocked',
      reason,
      rejected,
      ...(times.length ? { nextRetryAt: Math.min(...times) } : {}),
    };
  };
  if (model && !config[key].some((t) => ref(t) === model)) return block('unauthorized');
  let list = targets[key];
  for (const candidate of config[key])
    if (!list.includes(candidate)) rejected.push({ model: ref(candidate), reason: 'inventory' });

  if (previous) list = [...list].sort((a, b) => Number(ref(b) === previous) - Number(ref(a) === previous));
  for (const t of list) {
    const value = ref(t);
    if (model && model !== value) continue;
    const records = scopes(p, t)
      .map((k) => health[k])
      .filter(Boolean);
    const unavailable = records.find(
      (r) => r.state !== 'ready' && (r.until == null || r.until > now || r.lease > now)
    );
    const reason =
      !p.allowOverage && p.providers[t.providerID]?.billingVerified !== true
        ? 'billing-unverified'
        : exclude.includes(value)
          ? 'already-tried'
          : previous && value !== previous && (!p.failover || changes >= p.maxFailovers)
            ? 'budget'
            : unavailable?.state;
    if (!reason)
      return { kind: 'selected', model: value, reason: 'priority', policyRevision: p.revision, rejected };
    rejected.push({ model: value, reason, ...(unavailable?.until ? { until: unavailable.until } : {}) });
    if (!p.failover || p.maxFailovers === 0) break;
  }
  return block('no-eligible-target');
}
