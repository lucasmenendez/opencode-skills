// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const MAX_STATE_BYTES=1024*1024;
const LOCK_STALE_MS=60_000;
const TERMINAL=new Set(['returned','completed','blocked','failed','cancelled']);
const STATUSES=new Set(['dispatching','running','returned','completed','blocked','failed','ambiguous','cancelled']);
const SLUG=/^[a-z0-9](?:[a-z0-9._-]{0,78}[a-z0-9])?$/;

export function validateTopic(topic) {
  if (typeof topic!=='string' || !SLUG.test(topic) || topic==='.' || topic==='..') throw new Error('topic must be a filesystem-safe lowercase slug');
  return topic;
}
function safeDirectory(directory, create=false) {
  const root=realpathSync(directory);
  const delivery=join(root,'.delivery');
  try { const stat=lstatSync(delivery); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('.delivery must be a real directory, not a symlink'); }
  catch (error) { if (error.code==='ENOENT' && create) mkdirSync(delivery); else throw error; }
  return delivery;
}
function deliveryPaths(directory,topic,create=false) {
  validateTopic(topic);
  const delivery=safeDirectory(directory,create), dir=join(delivery,topic);
  try { const stat=lstatSync(dir); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Delivery path is not a real directory: ${dir}`); }
  catch (error) { if (error.code==='ENOENT' && create) mkdirSync(dir); else throw error; }
  const progress=join(dir,'progress.md');
  const stat=lstatSync(progress);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size>MAX_STATE_BYTES) throw new Error('progress.md must be a regular file no larger than 1 MiB');
  return {dir,progress,state:join(dir,'state.json'),lock:join(dir,'.state.lock')};
}
function emptyState(topic,parentSessionID) {
  return {schemaVersion:1,topic,parentSessionID,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),tasks:{}};
}
function validateState(state,topic) {
  if (!state || state.schemaVersion!==1 || state.topic!==topic || !state.tasks || typeof state.tasks!=='object' || Array.isArray(state.tasks))
    throw new Error(`Unsupported or invalid delivery state for ${topic}`);
  for (const [id,task] of Object.entries(state.tasks)) {
    if (!Array.isArray(task.attempts) || task.attempts.some(a=>!Number.isInteger(a.attempt) || !STATUSES.has(a.status)))
      throw new Error(`Invalid task record in delivery state: ${id}`);
  }
  return state;
}
async function readState(path,topic) {
  try {
    const entry=lstatSync(path);
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('state.json must be a regular file, not a symlink');
    const info=await stat(path);
    if (!info.isFile() || info.size>MAX_STATE_BYTES) throw new Error('state.json must be a regular file no larger than 1 MiB');
    return validateState(JSON.parse(await readFile(path,'utf8')),topic);
  } catch (error) { if (error.code==='ENOENT') return undefined; throw error; }
}
async function saveState(path,state) {
  state.updatedAt=new Date().toISOString();
  const serialized=JSON.stringify(state,null,2)+'\n';
  if (Buffer.byteLength(serialized)>MAX_STATE_BYTES) throw new Error('delivery state exceeds 1 MiB');
  const temp=join(path.slice(0,path.lastIndexOf('/')),`.state.${randomUUID()}.tmp`);
  try { await writeFile(temp,serialized,{flag:'wx',mode:0o600}); await rename(temp,path); }
  catch (error) { await rm(temp,{force:true}); throw error; }
}
async function withLock(paths,fn,{timeoutMs=2500}={}) {
  const deadline=Date.now()+timeoutMs;
  let lock;
  for (;;) {
    try {
      lock=await open(paths.lock,'wx',0o600);
      break;
    } catch (error) {
      if (error.code!=='EEXIST') throw error;
      try { if (Date.now()-(await stat(paths.lock)).mtimeMs>LOCK_STALE_MS) { await rm(paths.lock,{force:true}); continue; } }
      catch (statError) { if (statError.code==='ENOENT') continue; throw statError; }
      if (Date.now()>=deadline) throw new Error('Delivery state is locked by another session; retry shortly');
      await new Promise(resolve=>setTimeout(resolve,20));
    }
  }
  try { await lock.writeFile(JSON.stringify({pid:process.pid,createdAt:Date.now()})); return await fn(); }
  finally { await lock.close(); await rm(paths.lock,{force:true}); }
}
function currentAttempt(state,taskID,attempt) {
  const attempts=state.tasks[taskID]?.attempts;
  const item=attempts?.find(a=>a.attempt===attempt);
  if (!item) throw new Error(`No recorded attempt ${attempt} for task ${taskID}`);
  return item;
}
function assertParent(state,sessionID) {
  if (state.parentSessionID && state.parentSessionID!==sessionID) throw new Error('Only the delivery parent session may change its canonical state');
}
export async function inspectDelivery(directory,topic) {
  const paths=deliveryPaths(directory,topic);
  return withLock(paths,async()=>({progressPath:`.delivery/${topic}/progress.md`,state:await readState(paths.state,topic)}));
}
export async function initializeDelivery(directory,topic,parentSessionID) {
  if (typeof parentSessionID!=='string' || !parentSessionID) throw new Error('parentSessionID is required');
  const paths=deliveryPaths(directory,topic,true);
  return withLock(paths,async()=>{
    const current=await readState(paths.state,topic);
    if (current) { assertParent(current,parentSessionID); return current; }
    const state=emptyState(topic,parentSessionID); await saveState(paths.state,state); return state;
  });
}
export async function recordIntent(directory,topic,input,parentSessionID,routing) {
  const paths=deliveryPaths(directory,topic);
  return withLock(paths,async()=>{
    const state=await readState(paths.state,topic);
    if (!state) throw new Error('Initialize this delivery before recording dispatch intents');
    assertParent(state,parentSessionID);
    const {taskID,role,agent,model,effort,repository,baseCommit,worktreeDirectory,branch}=input;
    if (typeof taskID!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(taskID)) throw new Error('taskID must be a safe identifier');
    if (typeof role!=='string' || typeof agent!=='string' || typeof model!=='string') throw new Error('role, agent, and model are required');
    const attempts=state.tasks[taskID]?.attempts ?? [];
    const previous=attempts.at(-1);
    if (previous && !TERMINAL.has(previous.status)) throw new Error(`Task ${taskID} has an unresolved ${previous.status} attempt`);
    if (previous?.status==='ambiguous') throw new Error(`Task ${taskID} has an ambiguous attempt; reconcile it before retrying`);
    const attempt=previous ? previous.attempt+1 : 1;
    const entry={attempt,status:'dispatching',role,agent,model,effort:effort ?? null,repository:repository ?? resolve(directory),baseCommit:baseCommit ?? null,
      worktreeDirectory:worktreeDirectory ?? resolve(directory),branch:branch ?? null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),evidence:[]};
    if (routing) Object.assign(entry,routing);
    state.tasks[taskID]={id:taskID,attempts:[...attempts,entry]};
    await saveState(paths.state,state); return entry;
  });
}
export async function attachSession(directory,topic,{taskID,attempt,sessionID,repository,baseCommit,worktreeDirectory,branch},parentSessionID) {
  const paths=deliveryPaths(directory,topic);
  return withLock(paths,async()=>{
    const state=await readState(paths.state,topic);
    if (!state) throw new Error('Delivery state does not exist');
    assertParent(state,parentSessionID);
    if (typeof sessionID!=='string' || !sessionID) throw new Error('sessionID is required');
    for (const task of Object.values(state.tasks)) for (const record of task.attempts) {
      if (record.sessionID===sessionID && (task.id!==taskID || record.attempt!==attempt)) throw new Error('Session is already correlated with another task attempt');
    }
    const item=currentAttempt(state,taskID,attempt);
    if (item.sessionID===sessionID) return item;
    if (item.status!=='dispatching' || item.sessionID) throw new Error(`Cannot attach a session to a ${item.status} attempt`);
    item.sessionID=sessionID; item.status='running'; item.updatedAt=new Date().toISOString();
    if (repository) item.repository=resolve(repository);
    if (baseCommit) item.baseCommit=baseCommit;
    if (worktreeDirectory) item.worktreeDirectory=resolve(worktreeDirectory);
    if (branch) item.branch=branch;
    await saveState(paths.state,state); return item;
  });
}
export async function recordOutcome(directory,topic,{taskID,attempt,status,evidence,reviewed,candidateSHA},parentSessionID) {
  if (!['returned','completed','blocked','failed','ambiguous','cancelled'].includes(status)) throw new Error('Unsupported task outcome');
  if (typeof evidence!=='string' || !evidence.trim() || evidence.length>4000) throw new Error('A concise evidence string (1–4000 characters) is required');
  if (status==='completed' && reviewed!==true) throw new Error('Mark completed only after the parent reviews the diff');
  if (status==='completed' && candidateSHA && !/^[0-9a-f]{7,64}$/i.test(candidateSHA)) throw new Error('candidateSHA must be a Git SHA');
  const paths=deliveryPaths(directory,topic);
  return withLock(paths,async()=>{
    const state=await readState(paths.state,topic);
    if (!state) throw new Error('Delivery state does not exist');
    assertParent(state,parentSessionID);
    const item=currentAttempt(state,taskID,attempt);
    const transitions={
      dispatching:new Set(['blocked','failed','ambiguous','cancelled']),
      running:new Set(['returned','blocked','failed','ambiguous','cancelled']),
      returned:new Set(['completed','blocked','failed']),
    };
    if (!transitions[item.status]?.has(status)) throw new Error(`Cannot change an attempt from ${item.status} to ${status}`);
    item.status=status; item.updatedAt=new Date().toISOString();
    item.evidence=[...item.evidence,{at:item.updatedAt,text:evidence,reviewed:reviewed===true,...(candidateSHA?{candidateSHA}:{})}].slice(-20);
    if (status==='ambiguous') item.ambiguous=true;
    await saveState(paths.state,state); return item;
  });
}
export function reconcileAttempt(record,observation) {
  if (record.status==='completed' || record.status==='blocked' || record.status==='cancelled') return record.status;
  if (record.status==='dispatching' && !record.sessionID) return 'ambiguous';
  if (!record.sessionID) return 'ambiguous';
  if (!observation || observation.found===false) return 'ambiguous';
  if (observation.active===true) return 'running';
  if (observation.idle===true) return 'returned';
  return 'ambiguous';
}
export function ledgerStateHash(state) {
  return createHash('sha256').update(JSON.stringify(state)).digest('hex');
}

// Route transitions are serialized with ordinary ledger writes. Never copy tool input into the record.
export async function transition(directory,topic,parent,taskID,attempt,update){
  const paths=deliveryPaths(directory,topic);
  return withLock(paths,async()=>{
    const state=await readState(paths.state,topic);
    assertParent(state,parent);
    const item=currentAttempt(state,taskID,attempt);
    if(state.tasks[taskID].attempts.at(-1)!==item) throw Error('Superseded attempt');
    await update(item,state);
    item.updatedAt=new Date().toISOString();
    await saveState(paths.state,state);
    return item;
  });
}
