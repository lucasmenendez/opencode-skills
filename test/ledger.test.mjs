import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachSession, initializeDelivery, inspectDelivery, recordIntent, recordOutcome, reconcileAttempt } from '../plugins/agentic-dev/ledger.mjs';
const temp=()=>mkdtempSync(join(tmpdir(),'opencode-delivery-'));
function makeLedger(root,topic='topic') { const dir=join(root,'.delivery',topic);mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'progress.md'),'# Ledger\n');return dir; }
test('structured delivery state records intent, session, evidence, and reviewed completion',async()=>{
 const root=temp();try {
  makeLedger(root);await initializeDelivery(root,'topic','parent-1');
  const intent=await recordIntent(root,'topic',{taskID:'task-1',role:'standard',agent:'agentic-implementer',model:'p/model#high',effort:'high',baseCommit:'abcdef1234567'},'parent-1');
  assert.equal(intent.status,'dispatching');assert.equal(intent.attempt,1);
  const attached=await attachSession(root,'topic',{taskID:'task-1',attempt:1,sessionID:'child-1',baseCommit:'abcdef1234567'},'parent-1');
  assert.equal(attached.status,'running');
  await recordOutcome(root,'topic',{taskID:'task-1',attempt:1,status:'returned',evidence:'Patch written; tests pass'},'parent-1');
  await recordOutcome(root,'topic',{taskID:'task-1',attempt:1,status:'completed',evidence:'Reviewed diff at commit abcdef1',reviewed:true,candidateSHA:'abcdef1234567'},'parent-1');
  await assert.rejects(recordOutcome(root,'topic',{taskID:'task-1',attempt:1,status:'failed',evidence:'Attempt ended'},'parent-1'),/Cannot change an attempt from completed to failed/);
  const result=await inspectDelivery(root,'topic');
  assert.equal(result.state.tasks['task-1'].attempts[0].status,'completed');
  assert.equal(result.state.tasks['task-1'].attempts[0].sessionID,'child-1');
  assert.equal(lstatSync(join(root,'.delivery/topic/state.json')).mode & 0o777,0o600);
 } finally {rmSync(root,{recursive:true,force:true});}
});
test('ambiguous dispatch cannot be retried before manual reconciliation',async()=>{
 const root=temp();try {
  makeLedger(root);await initializeDelivery(root,'topic','parent-1');
  await recordIntent(root,'topic',{taskID:'task-1',role:'standard',agent:'agentic-worker',model:'p/m'},'parent-1');
  assert.equal(reconcileAttempt({status:'dispatching'},null),'ambiguous');
  await recordOutcome(root,'topic',{taskID:'task-1',attempt:1,status:'ambiguous',evidence:'Dispatch result was lost'},'parent-1');
  await assert.rejects(recordIntent(root,'topic',{taskID:'task-1',role:'standard',agent:'agentic-worker',model:'p/m'},'parent-1'),/unresolved ambiguous/);
 } finally {rmSync(root,{recursive:true,force:true});}
});
test('only the parent session mutates state and simultaneous intents are serialized',async()=>{
 const root=temp();try {
  makeLedger(root);await initializeDelivery(root,'topic','parent-1');
  await assert.rejects(recordIntent(root,'topic',{taskID:'task-1',role:'standard',agent:'agentic-worker',model:'p/m'},'child-2'),/parent session/);
  const inputs={taskID:'task-1',role:'standard',agent:'agentic-worker',model:'p/m'};
  const results=await Promise.allSettled([recordIntent(root,'topic',inputs,'parent-1'),recordIntent(root,'topic',inputs,'parent-1')]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.filter(x=>x.status==='rejected').length,1);
 } finally {rmSync(root,{recursive:true,force:true});}
});
test('ledger state refuses symlinked delivery directories and progress files',async()=>{
 const root=temp(),outside=temp();try {
  mkdirSync(join(outside,'topic'));writeFileSync(join(outside,'topic','progress.md'),'# outside');
  symlinkSync(outside,join(root,'.delivery'));
  await assert.rejects(initializeDelivery(root,'topic','parent-1'),/symlink/);
 } finally {rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});
