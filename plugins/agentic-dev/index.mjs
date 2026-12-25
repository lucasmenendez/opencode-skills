// SPDX-License-Identifier: AGPL-3.0-or-later
import {installRouting} from './routing.mjs';
import { Plugin, Skill, Model, Provider } from '@opencode/plugin';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { registerSkills } from './skills.mjs';
import { agents, parseOptions, availableTargets, targetForAgent, openLedgers, controllerInstructions, permissionsForAgent } from './runtime.mjs';
import { attachSession, initializeDelivery, inspectDelivery, recordIntent, recordOutcome, validateTopic } from './ledger.mjs';
export default Plugin.define({
  id: 'agentic-dev',
  async setup(ctx) {
    const config = parseOptions(ctx.options);
    await registerSkills(ctx, Skill, fileURLToPath(new URL('./skills/', import.meta.url)), ['subagent-driven-development']);
    const targets = availableTargets(config, await ctx.model.list());
    const owned=new Set();
    await ctx.agent.transform(editor => {
      owned.clear();
      for (const [id, role, instructions] of agents) {
        if (editor.get(id)) continue;
        const target = targetForAgent(config,targets,id,role);
        if (!target) continue;
        owned.add(id);
        editor.update(id, agent => {
          agent.mode = 'subagent';
          agent.description = instructions;
          agent.system = `${instructions} Load the relevant Go skills when applicable. Follow AGENTS.md and the supplied brief. Do not push. Return the report path and evidence.`;
          agent.permissions.push(...permissionsForAgent(id));
          agent.model = { providerID: Provider.ID.make(target.providerID), id: Model.ID.make(target.id), ...(target.variant ? {variant: target.variant} : {}) };
        });
      }
    });
    const routing=config.routing?.enabled?await installRouting(ctx,config,owned):null;
    await ctx.tool.transform(editor => {
      // Preserve a user or earlier plugin tool with the same effective name.
      if (editor.get('agentic_model_inventory')) return;
      editor.add({
        name: 'agentic_model_inventory',
        description: 'List configured role defaults and per-subagent model targets currently available to OpenCode. Does not dispatch or change models.',
        input: {type:'object', properties:{}, additionalProperties:false},
        options: {codemode:false},
        execute: async () => ({content: JSON.stringify(availableTargets(config, await ctx.model.list()))}),
      });
    });
    await ctx.tool.transform(editor => {
      if (editor.get('agentic_delivery_state')) {
        if (routing) throw Error('Delivery tool collision');
        return;
      }
      editor.add({
        name: 'agentic_delivery_state',
        description: 'Read or update the versioned state for the current .delivery ledger. Dispatch intents and child session IDs must be recorded before and immediately after dispatch; only the parent session can mutate state.',
        input: {
          type: 'object',
          properties: {
            operation: {type:'string',enum:['read','init','intent','attach','outcome',...(routing?['reconcile']:[])]},
            ...(routing?{decisionID:{type:'string'}}:{}),
            topic: {type:'string'}, taskID: {type:'string'}, attempt: {type:'integer'},
            role: {type:'string'}, agent: {type:'string'}, model: {type:'string'}, effort: {type:'string'},
            repository: {type:'string'}, baseCommit: {type:'string'}, worktreeDirectory: {type:'string'}, branch: {type:'string'},
            sessionID: {type:'string'}, status: {type:'string',enum:['returned','completed','blocked','failed','ambiguous','cancelled']},
            evidence: {type:'string'}, reviewed: {type:'boolean'}, candidateSHA: {type:'string'},
          },
          required: ['operation','topic'], additionalProperties:false,
        },
        options: {codemode:false},
        execute: async (input, call) => {
          const topic=validateTopic(input.topic);
          const directory=ctx.location.project.directory || ctx.location.directory;
          const statePath=join(directory,'.delivery',topic,'state.json');
          const progressPath=join(directory,'.delivery',topic,'progress.md');
          const source={type:'tool',messageID:call.messageID,id:call.id};
          const write=input.operation!=='read';
          if (write && agents.some(([id])=>id===call.agent)) throw new Error('Delegated agents must return findings to the parent; they cannot mutate canonical delivery state');
          const resources=[progressPath,statePath];
          await ctx.permission.assert({sessionID:call.sessionID,agent:call.agent,source,action:'read',resources});
          if (write) await ctx.permission.assert({sessionID:call.sessionID,agent:call.agent,source,action:'edit',resources:[statePath]});
          if(routing && write){
            if(input.operation==='init') await routing.controller(call);
            else {
              const result=await routing.delivery(input,call);
              return {content:JSON.stringify(result)};
            }
          }
          let result;
          switch (input.operation) {
            case 'read': result=await inspectDelivery(directory,topic); break;
            case 'init': result=await initializeDelivery(directory,topic,call.sessionID); break;
            case 'intent': result=await recordIntent(directory,topic,input,call.sessionID); break;
            case 'attach': result=await attachSession(directory,topic,input,call.sessionID); break;
            case 'outcome': result=await recordOutcome(directory,topic,input,call.sessionID); break;
            default: throw new Error('Unsupported delivery state operation');
          }
          return {content:JSON.stringify(result)};
        },
      });
    });
    await ctx.session.hook('context', event => {
      if (agents.some(([id]) => id === event.agent)) {
        event.system.push({type:'text', text:'You are a delegated worker. Do not delegate; load relevant Go skills when available. Follow your brief and report concrete evidence.'});
        // Do not expose native delegation to delegated workers; permissions remain under OpenCode.
        delete event.tools.subagent;
        delete event.tools.task;
        delete event.tools.agentic_delivery_state;
        if(routing){
          delete event.tools.agentic_model_resolve;
          delete event.tools.agentic_routing_status;
          delete event.tools.agentic_provider_status;
        }
        if (event.agent === 'agentic-auditor' || event.agent === 'agentic-mapper') {
          delete event.tools.edit;
          delete event.tools.write;
          delete event.tools.apply_patch;
          // Shell can also mutate files: remove it for these strictly read-only workers.
          delete event.tools.bash;
          delete event.tools.shell;
        }
        return;
      }
      if(routing) event.system.push({type:'text',text:'Routing enabled. Initialize delivery, reserve with agentic_model_resolve, pass decisionID to intent, then use native subagent. Native attach is automatic. Reconcile uncertain work before retrying.'});
      event.system.push({type:'text', text:controllerInstructions(openLedgers(ctx.location.directory))});
    });
    return routing?.cleanup;
  },
});
