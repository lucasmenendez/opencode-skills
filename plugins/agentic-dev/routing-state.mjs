// SPDX-License-Identifier: AGPL-3.0-or-later
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { mkdir, lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

export const stateHome = () =>
  join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'agentic-dev');
export async function transaction(fn, dir = stateHome()) {
  if (!isAbsolute(dir)) throw Error('Router directory must be absolute');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.mode & 0o077 || info.uid !== process.getuid())
    throw Error('Unsafe router directory');
  const path = join(dir, 'routing.json'),
    lock = path + '.lock',
    temp = path + '.' + randomUUID();
  let handle;
  for (let i = 0; !handle; i++) {
    try {
      handle = await open(lock, 'wx', 0o600);
    } catch (e) {
      if (e.code !== 'EEXIST' || i >= 100) throw Error('Router locked; reconcile before retry');
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  try {
    let data = { version: 1, health: {}, pending: {} };
    try {
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size > 4194304 || stat.uid !== info.uid || stat.mode & 0o077)
        throw Error('Invalid router file');
      data = JSON.parse(await readFile(path, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    if (
      data.version !== 1 ||
      (data.recent !== undefined && !Array.isArray(data.recent)) ||
      ![data.health, data.pending].every((v) => v && typeof v === 'object' && !Array.isArray(v)) ||
      Object.values(data.health).some(
        (r) =>
          !['ready', 'cooldown', 'disabled', 'exhausted'].includes(r.state) ||
          !Number.isFinite(r.at) ||
          [r.until, r.lease].some((t) => t !== undefined && !Number.isSafeInteger(t))
      ) ||
      Object.values(data.pending).some(
        (d) =>
          !d?.decisionID ||
          !Number.isSafeInteger(d.expiresAt) ||
          !d.project ||
          !d.topic ||
          !d.taskID ||
          !d.agent ||
          !d.request ||
          !d.model
      )
    )
      throw Error('Invalid router state');
    const cutoff = Date.now() - 30 * 86400000;
    for (const [key, r] of Object.entries(data.health)) {
      if (r.state === 'ready' && r.at < cutoff) delete data.health[key];
    }
    const result = await fn(data);
    const json = JSON.stringify(data);
    if (Buffer.byteLength(json) > 4194304) throw Error('Router state is full');
    const file = await open(temp, 'wx', 0o600);
    try {
      await file.writeFile(json);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, path);
    return result;
  } finally {
    await handle.close();
    await unlink(lock);
    await unlink(temp).catch(() => {});
  }
}
