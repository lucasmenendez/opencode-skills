// SPDX-License-Identifier: AGPL-3.0-or-later
import { execFileSync } from 'node:child_process';
import { symlinkSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sdk = resolve(process.argv[2] ?? 'node_modules');
const version = JSON.parse(readFileSync(join(sdk, '@opencode/plugin/package.json'))).version;
assert.equal(version, '2.6.7');
for (const resume of [false, true]) {
  const dir = mkdtempSync(join(tmpdir(), 'agentic-host-'));
  try {
    const write = (path, obj) => writeFileSync(join(dir, path), JSON.stringify(obj));
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, XDG_STATE_HOME: join(dir, 'state') };
    const run = (...args) =>
      execFileSync('opencode', args, { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    assert.match(run('--version'), /v2\.6\.7\b/);
    mkdirSync(join(dir, 'fixture'));
    mkdirSync(join(dir, '.delivery/demo'), { recursive: true });
    writeFileSync(join(dir, '.delivery/demo/progress.md'), '# Synthetic delivery');
    write('fixture/package.json', { name: 'agentic-fixture', type: 'module', exports: './index.mjs' });
    cpSync(join(root, 'test/fixtures/router-host.mjs'), join(dir, 'fixture/index.mjs'));
    cpSync(
      process.argv[3] ? resolve(process.argv[3]) : join(root, 'plugins/agentic-dev'),
      join(dir, 'agentic-dev'),
      { recursive: true, filter: (path) => !path.endsWith('/node_modules') }
    );
    symlinkSync(sdk, join(dir, 'node_modules'), 'dir');
    write('opencode.json', {
      plugins: [
        { package: join(dir, 'fixture'), options: { resume } },
        {
          package: join(dir, 'agentic-dev'),
          options: {
            models: { fast: ['fixture-a/test', 'fixture-b/test'] },
            routing: { enabled: true, failover: true, allowOverage: true },
          },
        },
      ],
    });
    const execute = () =>
      run(
        '--standalone',
        'run',
        '--auto',
        '--title',
        'fixture',
        '--model',
        'fixture-a/test',
        '--format',
        'json',
        'routing test'
      );
    const errors = execute()
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((e) => e.type === 'error' || e.part?.state?.status === 'error');
    assert.deepEqual(
      errors.map((e) => e.error?.message ?? e.part.state.error),
      []
    );
    const read = (path) => JSON.parse(readFileSync(join(dir, path)));
    assert.equal(read('observed.json').switched, true);
    const { tasks } = read('.delivery/demo/state.json');
    const first = tasks.one.attempts[0],
      last = (resume ? tasks.one : tasks.two).attempts[0];
    assert.equal(first.segments[0].observedModel, 'fixture-a/test#default');
    assert.equal(last.observedModel, 'fixture-b/test#default');
    assert.equal(first.sessionID === last.sessionID, resume);
    assert.equal(first.segments.length, resume ? 2 : 1);
    const { health, pending } = read('state/agentic-dev/routing.json');
    assert.deepEqual(pending, {});
    assert.equal(health['quota:fixture-a'].state, 'exhausted');
    assert.equal(health['model:fixture-b/test'].state, 'ready');
    const worker = read('worker.json');
    for (const name of ['agentic_model_resolve', 'agentic_delivery_state', 'subagent'])
      assert(!worker.includes(name));
    const options = read('opencode.json');
    options.plugins[0].options.rollback = true;
    options.plugins[1].options.routing.enabled = false;
    write('opencode.json', options);
    const rollback = execute()
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert(
      rollback.some((e) => e.part?.tool === 'agentic_delivery_state' && e.part.state.status === 'completed')
    );
    assert(!read('rollback.json').includes('agentic_model_resolve'));
    assert.deepEqual(read('.delivery/demo/state.json').tasks, tasks);
    if (resume) {
      options.plugins[0].options = { controllerTest: true };
      const routing = options.plugins[1].options.routing;
      routing.enabled = true;
      routing.maxFailovers = 2;
      routing.controller = { enabled: true, models: ['fixture-a/test', 'fixture-b/test', 'fixture-c/test'] };
      write('opencode.json', options);
      execute();
      assert.deepEqual(read('controller.json'), [
        { requests: 1, outcome: 'failed', provider: 'fixture-b' },
        { requests: 2, outcome: 'failed', provider: 'fixture-c' },
      ]);
      console.log('Passed failed controller switch without replay');
    }
    console.log('Passed native routing, worker tools and rollback', resume ? 'continuation' : 'new child');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
