import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseRef, parseOptions, availableTargets, targetForAgent, openLedgers, controllerInstructions, permissionsForAgent } from '../plugins/agentic-dev/runtime.mjs';
import { migrateGoModern, migrateGoSkill, migrateAgentic, replaceSection } from '../scripts/migrate.mjs';
import { readSkill, registerSkills } from '../plugins/agentic-dev/skills.mjs';
test('provider, model and variant parsing',()=>assert.deepEqual(parseRef('p/m#high'),{providerID:'p',id:'m',variant:'high'}));
test('reject malformed target and unknown role',()=>{assert.throws(()=>parseRef('m'));assert.throws(()=>parseOptions({models:{other:['p/m']}}));});
test('model configuration accepts individual subagent overrides over role defaults',()=>{
 const config=parseOptions({models:{standard:['base/model'],'agentic-mapper':['custom/map']}});
 const targets=availableTargets(config,[{providerID:'base',id:'model'},{providerID:'custom',id:'map'}]);
 assert.deepEqual(targets.standard,[parseRef('base/model')]);
 assert.deepEqual(targets['agentic-mapper'],[parseRef('custom/map')]);
 assert.deepEqual(targetForAgent(config,targets,'agentic-mapper','standard'),parseRef('custom/map'));
 assert.deepEqual(targetForAgent(config,targets,'agentic-implementer','standard'),parseRef('base/model'));
 const unavailable=availableTargets(config,[{providerID:'base',id:'model'}]);
 assert.equal(targetForAgent(config,unavailable,'agentic-mapper','standard'),undefined);
});
test('a configured subagent model works even when its role default is empty',()=>{
 const config=parseOptions({models:{'agentic-auditor':['p/reviewer']}});
 const targets=availableTargets(config,{data:[{providerID:'p',id:'reviewer'}]});
 assert.deepEqual(targetForAgent(config,targets,'agentic-auditor','auditor'),parseRef('p/reviewer'));
});
test('only approved, available, tool-capable targets in preference order',()=>{
 const config=parseOptions({models:{auditor:['a/off','a/no-tools','p/m#high','p/m','p/n'],fast:['p/n']}});
 const models=[{providerID:'a',id:'off',enabled:false},{providerID:'a',id:'no-tools',capabilities:{tools:false}},{providerID:'p',id:'m',variants:{high:{}}},{providerID:'p',id:'n'},{providerID:'unknown',id:'expensive'}];
 const targets=availableTargets(config,models);
 assert.deepEqual(targets.auditor,[parseRef('p/m#high'),parseRef('p/m'),parseRef('p/n')]);
 assert.deepEqual(targets.fast,[parseRef('p/n')]);assert.deepEqual(targets.strong,[]);
});
test('model inventory accepts the OpenCode list response envelope',()=>{
 const config=parseOptions({models:{standard:['p/m']}});
 const available=[{providerID:'p',id:'m'}];
 assert.deepEqual(availableTargets(config,{data:available}),availableTargets(config,available));
 assert.throws(()=>availableTargets(config,{models:available}),/data array/);
});
test('reject unknown variants rather than silently downgrade',()=>assert.deepEqual(availableTargets(parseOptions({models:{fast:['p/m#high']}}),[{providerID:'p',id:'m'}]).fast,[]));
test('auditor, mapper and planner receive read-only native permissions; workers cannot delegate',()=>{
 for(const id of ['agentic-auditor','agentic-mapper','agentic-planner']) {
  const permissions=permissionsForAgent(id);
  assert.ok(permissions.some(p=>p.action==='edit'&&p.effect==='deny'));
  assert.ok(permissions.some(p=>p.action==='shell'&&p.effect==='deny'));
  assert.ok(permissions.some(p=>p.action==='read'&&p.effect==='allow'));
 }
 assert.ok(permissionsForAgent('agentic-implementer').some(p=>p.action==='subagent'&&p.effect==='deny'));
});
test('open ledger scan skips complete ledgers and symlinks',()=>{
 const d=mkdtempSync(join(tmpdir(),'ledger-test-'));try{
 for(const [name,text] of [['open','- [ ] 9. Owner OK'],['closed','- [x] 9. Owner OK']]){mkdirSync(join(d,'.delivery',name),{recursive:true});writeFileSync(join(d,'.delivery',name,'progress.md'),text);}
 symlinkSync(join(d,'.delivery','open'),join(d,'.delivery','link'));
 assert.deepEqual(openLedgers(d),['.delivery/open/progress.md']);assert.match(controllerInstructions(openLedgers(d)),/Unfinished delivery/);
 }finally{rmSync(d,{recursive:true,force:true});}
});
test('open ledger scan notices unresolved structured state even if checklist says complete',()=>{
 const d=mkdtempSync(join(tmpdir(),'ledger-state-test-'));try{
  const dir=join(d,'.delivery','pending');mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'progress.md'),'- [x] 9. Owner OK');
  writeFileSync(join(dir,'state.json'),JSON.stringify({schemaVersion:1,topic:'pending',tasks:{t:{attempts:[{attempt:1,status:'ambiguous'}]}}}));
  assert.deepEqual(openLedgers(d),['.delivery/pending/progress.md']);
 } finally {rmSync(d,{recursive:true,force:true});}
});
test('go version migration removes executable directive',()=>{
 const t=migrateGoModern('# Modern Go\n## Detected Go version\n!`grep ...`\n## How to use this skill\nKeep this.');
 assert.doesNotMatch(t,/!`|AskUserQuestion/);assert.match(t,/module/);assert.match(t,/Keep this/);
});
test('Go cross-skill references use OpenCode skill mentions',()=>{
 assert.equal(migrateGoSkill('Use [[go-modern]] and [[go-code-quality]].'),'Use @go-modern and @go-code-quality.');
});
test('agentic role section and related skills adapted',()=>{
 const input='## 2. Roles and models\nold\n## 3. Lifecycle\nAskUserQuestion CLAUDE.md\nRelated skills: for Go repos, old tail';
 const output=migrateAgentic('SKILL.md',input);assert.match(output,/agentic_model_inventory/);assert.match(output,/AGENTS.md/);assert.doesNotMatch(output,/old tail|AskUserQuestion/);
});
test('migration refuses missing anchors',()=>assert.throws(()=>replaceSection('old','missing','end','new')));
test('skill registration preserves existing definitions',async()=>{
 const d=mkdtempSync(join(tmpdir(),'skill-test-'));try{
 mkdirSync(join(d,'example'));writeFileSync(join(d,'example','SKILL.md'),'---\nname: example\ndescription: Example skill\n---\nBody');
 assert.equal(readSkill(d,'example').content,'Body');
 const added=[];const Skill={ID:{make:x=>x},Name:{make:x=>x},Info:{fields:{path:{make:x=>x}}}};
 const ctx={skill:{transform:cb=>cb({get:()=>({existing:true}),add:x=>added.push(x)})}};
 await registerSkills(ctx,Skill,d,['example']);assert.deepEqual(added,[]);
 }finally{rmSync(d,{recursive:true,force:true});}
});
