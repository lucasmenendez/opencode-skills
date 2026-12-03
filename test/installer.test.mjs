import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addConfigArrayEntry, findConfigArrayEntries, parseJSONC, removeConfigArrayEntry } from '../scripts/jsonc.mjs';
import { doctorLocal, installLocal, parseModelOption, uninstallLocal } from '../scripts/installer.mjs';

const temp=()=>mkdtempSync(join(tmpdir(),'opencode-skills-installer-'));
test('JSONC edits retain comments, existing entries, and trailing commas',()=>{
  const input=`{
  // Keep this setting and comment.
  "model": "p/m",
  "plugins": ["existing",],
}`;
  const entry={package:'/repo/plugins/agentic-dev',options:{models:{standard:['p/m']}}};
  const withPlugin=addConfigArrayEntry(input,'plugins',entry);
  assert.match(withPlugin,/Keep this setting and comment/);
  assert.deepEqual(findConfigArrayEntries(withPlugin,'plugins'),['existing',entry]);
  const again=addConfigArrayEntry(withPlugin,'plugins',entry);
  assert.equal(again,withPlugin);
  const removed=removeConfigArrayEntry(withPlugin,'plugins',x=>JSON.stringify(x)===JSON.stringify(entry));
  assert.deepEqual(findConfigArrayEntries(removed.source,'plugins'),['existing']);
  assert.equal(parseJSONC(removed.source).value.model,'p/m');
});
test('model CLI options accept a model target for each named subagent',()=>{
  assert.deepEqual(parseModelOption('agentic-mapper=provider/model#high'),{
    'agentic-mapper':['provider/model#high'],
  });
});
test('installer adds both components, is idempotent, diagnoses, and uninstalls only managed files',()=>{
  const cwd=temp();
  try {
    const models={auditor:['provider/a#high'],strong:['provider/s'],standard:['provider/m'],fast:['provider/f']};
    const result=installLocal({cwd,models});
    assert.equal(result.changed,true);
    assert.equal(lstatSync(join(cwd,'.opencode/skills/go-modern')).isSymbolicLink(),true);
    let config=JSON.parse(readFileSync(join(cwd,'opencode.json'),'utf8'));
    assert.equal(config.plugins[0].package,join(process.cwd(),'plugins/agentic-dev'));
    assert.deepEqual(config.plugins[0].options.models,models);
    assert.equal(doctorLocal({cwd}).ok,true);
    assert.equal(installLocal({cwd,models}).changed,false);
    assert.equal(uninstallLocal({cwd}).changed,true);
    assert.equal(exists(join(cwd,'.opencode/skills/go-modern')),false);
    config=JSON.parse(readFileSync(join(cwd,'opencode.json'),'utf8'));
    assert.deepEqual(config.plugins,[]);
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
test('update preserves configured models and removes only its stale skill links',()=>{
  const cwd=temp();
  try {
    const models={standard:['provider/model']};
    installLocal({cwd,models});
    const updated=installLocal({cwd,selected:['agentic-dev']});
    assert.equal(updated.changed,true);
    assert.equal(exists(join(cwd,'.opencode/skills/go-modern')),false);
    const config=JSON.parse(readFileSync(join(cwd,'opencode.json'),'utf8'));
    assert.deepEqual(config.plugins[0].options.models,models);
    assert.deepEqual(updated.manifest.links,[]);
    assert.equal(doctorLocal({cwd}).ok,true);
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
test('clear-models is explicit and changed skill paths are preserved on component changes',()=>{
  const cwd=temp();
  try {
    installLocal({cwd,models:{fast:['provider/model']}});
    const modified=join(cwd,'.opencode/skills/go-modern');
    rmSync(modified);
    mkdirSync(modified,{recursive:true});
    writeFileSync(join(modified,'custom.txt'),'user data');
    const result=installLocal({cwd,selected:['agentic-dev'],clearModels:true});
    assert.equal(exists(join(modified,'custom.txt')),true);
    assert.deepEqual(result.manifest.plugin.entry.options.models,{});
    assert.deepEqual(JSON.parse(readFileSync(join(cwd,'opencode.json'),'utf8')).plugins[0].options.models,{});
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
test('installer rejects a modified manifest before touching an arbitrary path',()=>{
  const cwd=temp(), outside=temp();
  try {
    installLocal({cwd,selected:['opencode-go']});
    const manifestPath=join(cwd,'.opencode-skills-manifest.json');
    const manifest=JSON.parse(readFileSync(manifestPath,'utf8'));
    manifest.links[0].path=join(outside,'important');
    manifest.links[0].target=join(process.cwd(),'plugins/opencode-go/skills/go-modern');
    writeFileSync(manifestPath,JSON.stringify(manifest));
    assert.throws(()=>uninstallLocal({cwd}),/unmanaged link/);
    assert.equal(lstatSync(join(cwd,'.opencode/skills/go-modern')).isSymbolicLink(),true);
  } finally { rmSync(cwd,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true}); }
});
test('installer refuses to replace an existing nonsymlink skill and leaves config untouched',()=>{
  const cwd=temp();
  try {
    const skill=join(cwd,'.opencode/skills/go-modern');
    mkdirSync(skill,{recursive:true});
    writeFileSync(join(skill,'SKILL.md'),'owner file');
    writeFileSync(join(cwd,'opencode.jsonc'),'{\n  // User config\n  "model": "p/m"\n}\n');
    assert.throws(()=>installLocal({cwd}),/already exists/);
    assert.match(readFileSync(join(cwd,'opencode.jsonc'),'utf8'),/User config/);
    assert.equal(readFileSync(join(skill,'SKILL.md'),'utf8'),'owner file');
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
test('uninstall preserves a config entry the owner changed after installation',()=>{
  const cwd=temp();
  try {
    installLocal({cwd,models:{standard:['provider/model']}});
    const path=join(cwd,'opencode.json');
    const config=JSON.parse(readFileSync(path,'utf8'));
    config.plugins[0].options.models.standard=['provider/changed'];
    writeFileSync(path,JSON.stringify(config,null,2));
    uninstallLocal({cwd});
    const after=JSON.parse(readFileSync(path,'utf8'));
    assert.equal(after.plugins[0].options.models.standard[0],'provider/changed');
    assert.equal(doctorLocal({cwd}).ok,false);
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
function exists(path) { try { lstatSync(path); return true; } catch { return false; } }
test('user scope installs native skills into the configured XDG OpenCode directory',()=>{
  const base=temp();
  try {
    const env={XDG_CONFIG_HOME:join(base,'xdg')};
    const result=installLocal({scope:'user',env,cwd:base,selected:['opencode-go']});
    assert.equal(result.manifest.scope,'user');
    assert.equal(lstatSync(join(base,'xdg/opencode/skills/go-modern')).isSymbolicLink(),true);
    assert.equal(doctorLocal({scope:'user',env,cwd:base}).ok,true);
    uninstallLocal({scope:'user',env,cwd:base});
  } finally { rmSync(base,{recursive:true,force:true}); }
});
test('CLI rejects OpenCode v1 before it writes anything',async()=>{
  const {spawnSync}=await import('node:child_process');
  const cwd=temp();
  try {
    const fake=join(cwd,'opencode');
    writeFileSync(fake,'#!/bin/sh\necho "opencode v1.9.9"\n',{mode:0o755});
    const cli=join(process.cwd(),'scripts/cli.mjs');
    const result=spawnSync(process.execPath,[cli,'install','--components','opencode-go'],{cwd,encoding:'utf8',env:{...process.env,OPENCODE_BIN:fake}});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/OpenCode 2.x is required/);
    assert.equal(exists(join(cwd,'opencode.json')),false);
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
test('CLI accepts OpenCode v2 and dry-run leaves the destination untouched',async()=>{
  const {spawnSync}=await import('node:child_process');
  const cwd=temp();
  try {
    const fake=join(cwd,'opencode');
    writeFileSync(fake,'#!/bin/sh\necho "opencode v2.4.4"\n',{mode:0o755});
    const cli=join(process.cwd(),'scripts/cli.mjs');
    const result=spawnSync(process.execPath,[cli,'install','--components','opencode-go','--dry-run'],{cwd,encoding:'utf8',env:{...process.env,OPENCODE_BIN:fake}});
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/OpenCode 2.4.4; no files changed/);
    assert.equal(exists(join(cwd,'opencode.json')),false);
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
