// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { addConfigArrayEntry, findConfigArrayEntries, parseJSONC, removeConfigArrayEntry } from './jsonc.mjs';
import { parseOptions } from '../plugins/agentic-dev/runtime.mjs';

const repoRoot = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const packageVersion=JSON.parse(readFileSync(join(repoRoot,'package.json'),'utf8')).version;
export const components = ['opencode-go','agentic-dev'];
const skillIDs = ['go-best-practices','go-code-quality','go-modern'];
const manifestName = '.opencode-skills-manifest.json';
const localPlugin = resolve(repoRoot,'plugins/agentic-dev');

export function configLocation({scope='project', cwd=process.cwd(), env=process.env}={}) {
  if (scope === 'project') {
    const root=resolve(cwd);
    const file=['opencode.jsonc','opencode.json'].map(n=>join(root,n)).find(existsSync) ?? join(root,'opencode.json');
    return {root,config:file,skillsRoot:join(root,'.opencode','skills'),manifest:join(root,manifestName)};
  }
  if (scope !== 'user') throw new Error('scope must be project or user');
  const configRoot=join(env.XDG_CONFIG_HOME || homedir()+'/.config','opencode');
  const file=['opencode.jsonc','opencode.json'].map(n=>join(configRoot,n)).find(existsSync) ?? join(configRoot,'opencode.json');
  return {root:configRoot,config:file,skillsRoot:join(configRoot,'skills'),manifest:join(configRoot,manifestName)};
}
function readConfig(path) {
  return existsSync(path) ? readFileSync(path,'utf8') : '{}\n';
}
function parseModels(models={}) {
  const options=parseOptions({models});
  return Object.fromEntries(Object.entries(options).filter(([,values])=>values.length).map(([role,values])=>[
    role, values.map(({providerID,id,variant})=>`${providerID}/${id}${variant ? '#'+variant : ''}`),
  ]));
}
function pluginDefinition(models,{preserveEmpty=false}={}) {
  const entry={package:localPlugin};
  if (Object.keys(models).length || preserveEmpty) entry.options={models};
  return entry;
}
function parseEntry(entry) {
  return entry && typeof entry==='object' && !Array.isArray(entry) && entry.package===localPlugin;
}
function digestTree(path) {
  const hash=createHash('sha256');
  const visit=(dir,prefix='')=>{
    for (const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
      const abs=join(dir,entry.name), rel=prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error(`Unexpected symlink in source package: ${abs}`);
      if (entry.isDirectory()) visit(abs,rel);
      else if (entry.isFile()) { hash.update(rel); hash.update('\0'); hash.update(readFileSync(abs)); hash.update('\0'); }
    }
  };
  visit(path);
  return hash.digest('hex');
}
function atomicWrite(path, text) {
  mkdirSync(dirname(path),{recursive:true});
  const temp=join(dirname(path),`.${basename(path)}.${process.pid}.${Date.now()}.tmp`);
  try { writeFileSync(temp,text,{flag:'wx',mode:0o600}); renameSync(temp,path); }
  catch (error) { rmSync(temp,{force:true}); throw error; }
}
function targetForLink(scope, skillsRoot, id) {
  const source=join(repoRoot,'plugins/opencode-go/skills',id);
  return {path:join(skillsRoot,id),target:realpathSync(source)};
}
function currentLink(path) {
  try {
    const stat=lstatSync(path);
    return stat.isSymbolicLink() ? realpathSync(path) : null;
  } catch { return undefined; }
}
function rejectSymlink(path,label) {
  try { if (lstatSync(path).isSymbolicLink()) throw new Error(`${label} must not be a symlink: ${path}`); }
  catch (error) { if (error.code!=='ENOENT') throw error; }
}
function ensureSafeInstallPaths(location) {
  rejectSymlink(location.config,'OpenCode config');
  rejectSymlink(location.manifest,'Installer manifest');
  rejectSymlink(dirname(location.skillsRoot),'Skills directory');
  rejectSymlink(location.skillsRoot,'Skills directory');
}
function plannedLinks(scope, location, selected) {
  return selected.includes('opencode-go') ? skillIDs.map(id=>targetForLink(scope,location.skillsRoot,id)) : [];
}
function configEntry(source, desired, previous) {
  const entries=findConfigArrayEntries(source,'plugins');
  const matches=entries.filter(parseEntry);
  if (matches.length>1) throw new Error('Multiple agentic-dev entries exist in OpenCode config; remove duplicates first');
  const stringCollision=entries.some(e=>e===localPlugin);
  if (stringCollision) throw new Error('agentic-dev is already configured as a string entry; convert it to an object entry before installing');
  if (!matches.length) return {source:addConfigArrayEntry(source,'plugins',desired),entry:desired,owned:true,changed:true};
  const found=matches[0];
  if (JSON.stringify(found)===JSON.stringify(desired)) return {source,entry:found,owned:previous?.owned===true,changed:false};
  if (previous && previous.owned && JSON.stringify(found)===JSON.stringify(previous.entry)) {
    const removed=removeConfigArrayEntry(source,'plugins',e=>JSON.stringify(e)===JSON.stringify(found));
    return {source:addConfigArrayEntry(removed.source,'plugins',desired),entry:desired,owned:true,changed:true};
  }
  throw new Error('An agentic-dev config entry already exists with different options; preserve it and resolve the conflict manually');
}
function loadManifest(path,location,scope) {
  if (!existsSync(path)) return undefined;
  rejectSymlink(path,'Installer manifest');
  const value=JSON.parse(readFileSync(path,'utf8'));
  if (value.schemaVersion!==1 || value.repoRoot!==repoRoot) throw new Error(`Installation manifest is invalid or belongs to another checkout: ${path}`);
  if (value.scope!==scope || !Array.isArray(value.links)) throw new Error(`Installation manifest is malformed: ${path}`);
  const expected=new Map(skillIDs.map(id=>[join(location.skillsRoot,id),realpathSync(join(repoRoot,'plugins/opencode-go/skills',id))]));
  for (const link of value.links) if (!link || expected.get(link.path)!==link.target || typeof link.owned!=='boolean') throw new Error(`Installation manifest contains an unmanaged link: ${path}`);
  if (value.plugin && (!parseEntry(value.plugin.entry) || typeof value.plugin.owned!=='boolean')) throw new Error(`Installation manifest contains an unmanaged plugin entry: ${path}`);
  return value;
}
export function installLocal({scope='project',cwd=process.cwd(),env=process.env,selected=['opencode-go','agentic-dev'],models={},clearModels=false,dryRun=false}={}) {
  if (!selected.length || selected.some(id=>!components.includes(id))) throw new Error('Select opencode-go, agentic-dev, or both');
  const location=configLocation({scope,cwd,env});
  ensureSafeInstallPaths(location);
  const oldManifest=loadManifest(location.manifest,location,scope);
  if (oldManifest && oldManifest.scope!==scope) throw new Error('Installation scope does not match the existing manifest');
  let normalizedModels=parseModels(models);
  const hasModelInput=Object.values(models).some(values=>Array.isArray(values)&&values.length>0);
  const priorModels=oldManifest?.plugin?.entry?.options?.models;
  if (!hasModelInput && !clearModels && priorModels) normalizedModels=priorModels;
  const desired=pluginDefinition(normalizedModels,{preserveEmpty:clearModels});
  let config=readConfig(location.config);
  parseJSONC(config);
  const previous=oldManifest?.plugin;
  let plugin={source:config,entry:null,owned:false,changed:false};
  if (selected.includes('agentic-dev')) plugin=configEntry(config,desired,previous);
  else if (previous?.owned) {
    const removed=removeConfigArrayEntry(config,'plugins',e=>JSON.stringify(e)===JSON.stringify(previous.entry));
    plugin={source:removed.source,entry:null,owned:false,changed:removed.removed.length>0};
  }
  config=plugin.source;
  const links=plannedLinks(scope,location,selected);
  const priorLinks=new Map((oldManifest?.links ?? []).map(item=>[item.path,item]));
  const linkActions=links.map(link=>{
    const existing=currentLink(link.path), prior=priorLinks.get(link.path);
    if (existing===link.target) return {...link,owned:prior?.owned===true,action:'already-installed'};
    if (existing!==undefined) throw new Error(`Install path already exists and is not the expected skill symlink: ${link.path}`);
    return {...link,owned:true,action:'create'};
  });
  const desiredPaths=new Set(linkActions.map(link=>link.path));
  const staleLinks=(oldManifest?.links ?? []).filter(link=>!desiredPaths.has(link.path)).map(link=>{
    const installed=currentLink(link.path);
    if (!link.owned || installed!==link.target) return {...link,action:'preserve'};
    return {...link,action:'remove'};
  });
  const packageHash=selected.includes('agentic-dev') ? digestTree(localPlugin) : undefined;
  const skillHashes=selected.includes('opencode-go') ? Object.fromEntries(skillIDs.map(id=>[id,digestTree(join(repoRoot,'plugins/opencode-go/skills',id))])) : {};
  const manifest={schemaVersion:1,version:packageVersion,scope,repoRoot,component:selected.length===2?'both':selected[0],configPath:location.config,
    plugin:selected.includes('agentic-dev')?{entry:plugin.entry,owned:plugin.owned,sourceHash:packageHash}:undefined,
    links:linkActions.map(({path,target,owned})=>({path,target,owned})),sourceHashes:{...(packageHash?{'agentic-dev':packageHash}:{}),...skillHashes}};
  const operations=[];
  if (plugin.changed) operations.push(`write ${location.config}`);
  for (const link of linkActions) if (link.action==='create') operations.push(`symlink ${link.path} -> ${link.target}`);
  for (const link of staleLinks) if (link.action==='remove') operations.push(`remove ${link.path}`);
  operations.push(`${oldManifest?'update':'write'} ${location.manifest}`);
  const preservedStale=staleLinks.filter(link=>link.action==='preserve');
  manifest.links.push(...preservedStale.map(({path,target,owned})=>({path,target,owned})));
  const sameManifest=oldManifest && JSON.stringify(oldManifest)===JSON.stringify(manifest);
  if (sameManifest && !plugin.changed && !linkActions.some(item=>item.action==='create') && !staleLinks.some(item=>item.action==='remove')) return {changed:false,operations:[],manifest};
  if (dryRun) return {changed:true,operations,manifest};

  const configExisted=existsSync(location.config);
  // Re-read the original bytes because config currently holds the proposed edit.
  const original=readConfig(location.config);
  const created=[];
  const removed=[];
  try {
    for (const item of linkActions) if (item.action==='create') {
      mkdirSync(dirname(item.path),{recursive:true});
      symlinkSync(item.target,item.path,'dir');
      created.push(item.path);
    }
    if (plugin.changed) atomicWrite(location.config,config);
    for (const item of staleLinks) if (item.action==='remove') { rmSync(item.path); removed.push(item); }
    atomicWrite(location.manifest,JSON.stringify(manifest,null,2)+'\n');
  } catch (error) {
    for (const item of removed.reverse()) { mkdirSync(dirname(item.path),{recursive:true}); symlinkSync(item.target,item.path,'dir'); }
    for (const path of created.reverse()) rmSync(path,{force:true});
    if (plugin.changed) {
      if (configExisted) atomicWrite(location.config,original);
      else rmSync(location.config,{force:true});
    }
    throw error;
  }
  return {changed:operations.length>1 || plugin.changed,operations,manifest};
}
export function uninstallLocal({scope='project',cwd=process.cwd(),env=process.env,dryRun=false}={}) {
  const location=configLocation({scope,cwd,env}), manifest=loadManifest(location.manifest,location,scope);
  if (!manifest) return {changed:false,operations:[],message:'No managed installation found'};
  ensureSafeInstallPaths(location);
  if (manifest.scope!==scope) throw new Error('Installation scope does not match the existing manifest');
  let config=readConfig(location.config), changedConfig=false;
  const remaining={...manifest,links:[]}, operations=[];
  if (manifest.plugin?.owned) {
    const result=removeConfigArrayEntry(config,'plugins',entry=>JSON.stringify(entry)===JSON.stringify(manifest.plugin.entry));
    config=result.source; changedConfig=result.removed.length>0;
    if (changedConfig) operations.push(`remove managed agentic-dev entry from ${location.config}`);
    else remaining.plugin=manifest.plugin;
  }
  for (const link of manifest.links ?? []) {
    const installed=currentLink(link.path);
    if (!link.owned) continue;
    if (installed!==undefined && installed!==link.target) { remaining.links.push(link); continue; }
    if (installed===link.target) operations.push(`remove ${link.path}`);
  }
  if (remaining.plugin || remaining.links.length) operations.push(`update ${location.manifest}`);
  else operations.push(`remove ${location.manifest}`);
  if (dryRun) return {changed:operations.length>0,operations};
  if (changedConfig) atomicWrite(location.config,config);
  for (const link of manifest.links ?? []) {
    if (link.owned && currentLink(link.path)===link.target) rmSync(link.path);
  }
  if (remaining.plugin || remaining.links.length) {
    remaining.sourceHashes=Object.fromEntries(Object.entries(manifest.sourceHashes ?? {}).filter(([key])=>key==='agentic-dev' && remaining.plugin || key!=='agentic-dev' && remaining.links.length));
    atomicWrite(location.manifest,JSON.stringify(remaining,null,2)+'\n');
  } else rmSync(location.manifest,{force:true});
  return {changed:operations.length>0,operations};
}
export function doctorLocal({scope='project',cwd=process.cwd(),env=process.env}={}) {
  const location=configLocation({scope,cwd,env}), manifest=loadManifest(location.manifest,location,scope);
  if (!manifest) return {ok:false,scope,issues:['No managed installation found'],paths:location};
  const config=readConfig(location.config), entries=findConfigArrayEntries(config,'plugins');
  const issues=[];
  if (manifest.plugin && !entries.some(e=>JSON.stringify(e)===JSON.stringify(manifest.plugin.entry))) issues.push('agentic-dev config entry is missing or has changed');
  for (const link of manifest.links ?? []) if (currentLink(link.path)!==link.target) issues.push(`Skill link is missing or changed: ${link.path}`);
  const currentPluginHash=manifest.plugin ? digestTree(localPlugin) : undefined;
  if (manifest.plugin?.sourceHash && manifest.plugin.sourceHash!==currentPluginHash) issues.push('agentic-dev source changed; run update');
  for (const [id,hash] of Object.entries(manifest.sourceHashes ?? {})) {
    if (id==='agentic-dev') continue;
    const source=join(repoRoot,'plugins/opencode-go/skills',id);
    if (!existsSync(source) || digestTree(source)!==hash) issues.push(`${id} source changed; run update`);
  }
  return {ok:issues.length===0,version:manifest.version,scope,component:manifest.component,config:location.config,skills:manifest.links?.map(x=>x.path)??[],plugin:manifest.plugin?.entry.package,issues};
}
export function parseModelOption(value, models={}) {
  const sep=value.indexOf('=');
  if (sep<1) throw new Error('--model format is role-or-agent=provider/model[#variant]');
  const role=value.slice(0,sep), target=value.slice(sep+1);
  const next={...models,[role]:[...(models[role]??[]),target]};
  parseOptions({models:next});
  return next;
}
export function installationRoot() { return repoRoot; }
