// SPDX-License-Identifier: AGPL-3.0-or-later
import { scopes } from './router.mjs';

export function retryAt(header, now) {
  if (!header) return;
  const at = /^\d+$/.test(header)
    ? now + Number(header) * 1000
    : /^[A-Za-z]{3}, .* GMT$/.test(header)
      ? Date.parse(header)
      : NaN;
  if (Number.isSafeInteger(at) && at > now) return at;
}
// Accept only structured evidence. Never persist provider messages or response bodies.
export function observe(health, p, m, { status, type, after, reset, source }, now, random = Math.random) {
  const [quota, provider, model] = scopes(p, m);
  let key = model,
    state = 'cooldown',
    until,
    failures = 0;
  if (type === 'quota_exhausted') {
    key = quota;
    state = 'exhausted';
    if (Number.isSafeInteger(reset) && reset > now) until = reset;
  } else if (status === 401) {
    key = provider;
    state = 'disabled';
  } else if (
    status === 429 ||
    type === 'model_not_found' ||
    status >= 500 ||
    ['timeout', 'network', 'provider.timeout', 'provider.network'].includes(type)
  ) {
    failures = Math.min(8, (health[key]?.failures ?? 0) + 1);
    if (status !== 429 && type !== 'model_not_found' && failures < 2) state = 'ready';
    else
      until =
        after > now
          ? after
          : now +
            Math.ceil(
              Math.min(86400000, p.cooldownSeconds * 1000 * 2 ** (failures - 1) * (1 + random() / 5))
            );
  } else if (status >= 200 && status < 300) state = 'ready';
  else return;
  const prior = health[key];
  if (prior?.at > now || (state === 'ready' && prior?.until > now)) return;
  if (state === 'ready' && !failures)
    for (const k of [quota, provider]) {
      const r = health[k];
      if (r?.until <= now && r.at <= now) health[k] = { state, source, at: now };
    }
  health[key] = { state, source, at: now, until, failures, ...(Number.isInteger(status) ? { status } : {}) };
}
