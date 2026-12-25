import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const temp=()=>mkdtempSync(join(tmpdir(),'opencode-skills-bootstrap-'));
function git(cwd,args) {
  const result=spawnSync('git',args,{cwd,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim();
}
test('install.sh clones a ref to a persistent path and forwards installer arguments',()=>{
  const root=temp();
  try {
    const source=join(root,'source'), checkout=join(root,'data','checkout');
    mkdirSync(join(source,'scripts'),{recursive:true});
    mkdirSync(join(source,'plugins/agentic-dev'),{recursive:true});
    writeFileSync(join(source,'plugins/agentic-dev/package.json'),'{}\n');
    writeFileSync(join(source,'scripts/cli.mjs'),`import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.CAPTURE_FILE, JSON.stringify(process.argv.slice(2)));\n`);
    git(root,['init','-b','main',source]);
    git(source,['config','user.name','Test']);
    git(source,['config','user.email','test@example.invalid']);
    git(source,['config','commit.gpgsign','false']);
    git(source,['add','.']);
    git(source,['commit','-m','initial']);
    const capture=join(root,'args.json');
    const fakeOpenCode=join(root,'opencode');
    writeFileSync(fakeOpenCode,'#!/bin/sh\nprintf "provider/model\\n"\n',{mode:0o755});
    const script=join(process.cwd(),'install.sh');
    const result=spawnSync(script,['--repo',source,'--ref','main','--directory',checkout,'--scope','project','--components','agentic-dev','--model','agentic-auditor=provider/model'],{
      cwd:root,encoding:'utf8',env:{...process.env,CAPTURE_FILE:capture,OPENCODE_BIN:fakeOpenCode},
    });
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(capture,'utf8')),['install','--scope','project','--components','agentic-dev','--model','agentic-auditor=provider/model']);
    assert.equal(git(checkout,['rev-parse','--is-inside-work-tree']),'true');
    assert.equal(git(checkout,['status','--porcelain']),'');
  } finally { rmSync(root,{recursive:true,force:true}); }
});
test('install.sh refuses to overwrite a modified managed clone',()=>{
  const root=temp();
  try {
    const source=join(root,'source'), checkout=join(root,'checkout');
    mkdirSync(join(source,'scripts'),{recursive:true});
    mkdirSync(join(source,'plugins/agentic-dev'),{recursive:true});
    writeFileSync(join(source,'plugins/agentic-dev/package.json'),'{}\n');
    writeFileSync(join(source,'scripts/cli.mjs'),'process.exit(0);\n');
    git(root,['init','-b','main',source]);
    git(source,['config','user.name','Test']);git(source,['config','user.email','test@example.invalid']);git(source,['config','commit.gpgsign','false']);
    git(source,['add','.']);git(source,['commit','-m','initial']);
    const script=join(process.cwd(),'install.sh');
    const fakeOpenCode=join(root,'opencode');writeFileSync(fakeOpenCode,'#!/bin/sh\nprintf "provider/model\\n"\n',{mode:0o755});
    const env={...process.env,OPENCODE_SKILLS_DIR:checkout,OPENCODE_BIN:fakeOpenCode};
    assert.equal(spawnSync(script,['--repo',source,'--ref','main','--components','opencode-go','--dry-run'],{cwd:root,encoding:'utf8',env}).status,0);
    writeFileSync(join(checkout,'local-change.txt'),'keep me');
    const result=spawnSync(script,['--repo',source,'--ref','main','--components','opencode-go','--dry-run'],{cwd:root,encoding:'utf8',env});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/local changes/);
    assert.equal(readFileSync(join(checkout,'local-change.txt'),'utf8'),'keep me');
  } finally { rmSync(root,{recursive:true,force:true}); }
});
test('noninteractive install lists models and requests explicit subagent choices',()=>{
  const root=temp();
  try {
    const fakeOpenCode=join(root,'opencode');
    writeFileSync(fakeOpenCode,'#!/bin/sh\nprintf "provider/model-a\\nnoise\\nprovider/model-b\\n"\n',{mode:0o755});
    const script=join(process.cwd(),'install.sh');
    const checkout=join(root,'checkout');
    const result=spawnSync(script,['--repo','https://example.invalid/lucasmenendez/opencode-skills.git','--directory',checkout],{
      cwd:root,detached:true,timeout:5000,encoding:'utf8',env:{...process.env,OPENCODE_BIN:fakeOpenCode},
    });
    assert.equal(result.status,2);
    assert.match(result.stderr,/No interactive terminal/);
    assert.doesNotMatch(result.stderr,/\/dev\/tty/);
    assert.match(result.stderr,/1\) provider\/model-a/);
    assert.match(result.stderr,/2\) provider\/model-b/);
    assert.match(result.stderr,/--model agentic-auditor=provider\/model/);
    assert.equal(existsSync(checkout),false);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
test('piped install.sh does not infer the caller project as its own origin',()=>{
  const root=temp();
  try {
    git(root,['init','-b','main']);
    git(root,['remote','add','origin','https://example.invalid/unrelated/project.git']);
    const script=join(process.cwd(),'install.sh');
    const result=spawnSync('sh',['-s','--','--dry-run'],{
      cwd:root,encoding:'utf8',input:readFileSync(script,'utf8'),
      env:{...process.env,OPENCODE_SKILLS_REPO:''},
    });
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/A repository URL is required/);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
