// SPDX-License-Identifier: AGPL-3.0-or-later
import { writeFileSync } from 'node:fs';
import { Plugin } from '@opencode/plugin';
export default Plugin.define({
  id: 'agentic-fixture',
  async setup(ctx) {
    await ctx.provider.transform((editor) => {
      for (const id of ['fixture-a', 'fixture-b', 'fixture-c'])
        editor.add({
          info: {
            id,
            name: id,
            activation: 'enabled',
            package: '@opencode/ai/providers/openai-compatible',
            settings: { baseURL: 'http://127.0.0.1:1/v1', apiKey: 'fixture' },
          },
          models: [
            {
              providerID: id,
              id: 'test',
              modelID: 'test',
              type: 'chat',
              name: 'test',
              enabled: true,
              capabilities: { tools: true, input: ['text'], output: ['text'] },
              variants: [],
              time: { released: 1 },
              cost: [],
              status: 'active',
              limit: { context: 64000, output: 8000 },
            },
          ],
        });
    });
    let step = 0,
      decisionID,
      child;
    const topic = 'demo',
      agent = 'agentic-worker';
    const { resume, rollback, controllerTest } = ctx.options;
    let testID,
      requests = 0;
    if (controllerTest) {
      await ctx.session.hook('http.request', async (e) => {
        if (e.sessionID === testID) {
          requests++;
          e.response = new Response('{"error":{"message":"insufficient_quota"}}', {
            status: 429,
            headers: { 'content-type': 'application/json' },
          });
          return;
        }
        const probe = await ctx.session.create({
          title: 'Quota switch',
          model: { id: 'test', providerID: 'fixture-a' },
        });
        testID = probe.id;
        const transitions = [];
        for (const expected of ['fixture-b', 'fixture-c']) {
          await ctx.session.prompt({ sessionID: testID, text: 'synthetic quota test' });
          let state;
          for (let i = 0; i < 100; i++) {
            state = await ctx.session.get({ sessionID: testID });
            if (state.model?.providerID === expected) break;
            await new Promise((r) => setTimeout(r, 25));
          }
          transitions.push({ requests, outcome: state.outcome, provider: state.model?.providerID });
        }
        writeFileSync('controller.json', JSON.stringify(transitions));
        const chunk = {
          id: 'chatcmpl-demo',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'test',
          choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        };
        e.response = new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        });
      });
      return;
    }
    await ctx.tool.hook('execute.after', (e) => {
      if (e.status === 'error') console.error('FIXTURE ERROR', e.tool, e.error?.message);
      if (e.tool === 'subagent') child = e.result?.metadata?.sessionID;
      if (e.tool === 'agentic_model_resolve' && e.result)
        decisionID = JSON.parse(e.result.content[0].text).decisionID;
    });
    await ctx.session.hook('http.request', async (e) => {
      const worker = e.agent === agent;
      if (worker || rollback) {
        const { tools = [] } = await e.request.clone().json();
        writeFileSync(
          rollback ? 'rollback.json' : 'worker.json',
          JSON.stringify(tools.map((t) => t.function.name))
        );
      }
      if (!worker && step === 0) {
        const stopped = await ctx.session.create({
          title: 'Offline switch',
          model: { id: 'test', providerID: 'fixture-a' },
        });
        await ctx.session.switchModel({
          sessionID: stopped.id,
          model: { providerID: 'fixture-b', id: 'test' },
        });
        const switched = await ctx.session.get({ sessionID: stopped.id });
        writeFileSync(
          'observed.json',
          JSON.stringify({ switched: switched.model?.providerID === 'fixture-b' })
        );
      }
      if (!worker && step === 4) {
        for (let i = 0; i < 100; i++) {
          const s = await ctx.session.get({ sessionID: child });
          if (s.outcome === 'failed' && s.time.idle >= s.time.busy) {
            console.error('FIXTURE FAILED CHILD');
            break;
          }
          await new Promise((r) => setTimeout(r, 20));
        }
      }
      if (worker) console.error('FIXTURE WORKER', e.model.providerID);
      if (worker && e.model.providerID === 'fixture-a') {
        e.response = new Response('{"error":{"message":"insufficient_quota"}}', {
          status: 429,
          headers: { 'retry-after': '60', 'content-type': 'application/json' },
        });
        return;
      }
      const review = { reviewed: true, evidence: 'Synthetic child, no jobs or edits' };
      const dispatch = (taskID, sessionID) => [
        ['agentic_model_resolve', { topic, taskID, agent, ...(sessionID ? { sessionID, ...review } : {}) }],
        ['agentic_delivery_state', { operation: 'intent', topic, taskID, decisionID }],
        ['subagent', { agent, description: 'fixture', prompt: 'say ok', sessionID }],
      ];
      const next = worker
        ? null
        : rollback
          ? step++ === 0
            ? ['agentic_delivery_state', { operation: 'read', topic }]
            : null
          : [
              ['agentic_delivery_state', { operation: 'init', topic }],
              ...dispatch('one'),
              ...(resume
                ? [
                    [
                      'agentic_delivery_state',
                      { operation: 'reconcile', topic, taskID: 'one', attempt: 1, ...review },
                    ],
                    ...dispatch('one', child),
                  ]
                : dispatch('two')),
            ][step++];
      const delta = next
        ? {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'call_' + step,
                type: 'function',
                function: { name: next[0], arguments: JSON.stringify(next[1]) },
              },
            ],
          }
        : { role: 'assistant', content: 'ok' };
      const chunk = {
        id: 'chatcmpl-demo',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'test',
        choices: [{ index: 0, delta, finish_reason: next ? 'tool_calls' : 'stop' }],
      };
      e.response = new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    await ctx.session.hook('retry', (e) => {
      console.error('FIXTURE RETRY', e.error.type);
    });
  },
});
