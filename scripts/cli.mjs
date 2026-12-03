#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
import { spawnSync } from 'node:child_process';
import { doctorLocal, installLocal, parseModelOption, uninstallLocal } from './installer.mjs';

const usage=`Usage: node scripts/cli.mjs <install|update|uninstall|doctor> [options]

Options:
  --scope project|user        Installation scope (default: project)
  --components both|opencode-go|agentic-dev
  --model role-or-agent=provider/model[#variant]  Repeat to set model targets
  --clear-models              Explicitly remove the stored model allowlists
  --dry-run                   Print actions without changing files
  --help                      Show this help`;
function fail(message) { console.error(`Error: ${message}\n\n${usage}`); process.exitCode=2; }
function hostVersion() {
  const bin=process.env.OPENCODE_BIN || 'opencode';
  const result=spawnSync(bin,['--version'],{encoding:'utf8'});
  if (result.error || result.status!==0) throw new Error(`Could not run '${bin} --version': ${result.error?.message ?? result.stderr.trim()}`);
  const output=(result.stdout+' '+result.stderr).trim();
  const match=output.match(/(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(?:\s|$)/);
  if (!match) throw new Error(`Could not parse OpenCode version: ${output}`);
  if (Number(match[1])!==2) throw new Error(`OpenCode 2.x is required; found ${match[1]}.${match[2]}.${match[3]}`);
  return `${match[1]}.${match[2]}.${match[3]}`;
}
function show(result) {
  if (result.message) console.log(result.message);
  for (const operation of result.operations ?? []) console.log(`- ${operation}`);
  if (result.changed===false && !result.message) console.log('Already up to date.');
  if (result.issues) for (const issue of result.issues) console.log(`- ${issue}`);
  if (result.ok!==undefined) console.log(result.ok ? 'Installation is healthy.' : 'Installation needs attention.');
}
function main(args) {
  const command=args.shift();
  if (!command || command==='--help' || command==='help') { console.log(usage); return; }
  if (!['install','update','uninstall','doctor'].includes(command)) return fail(`Unknown command '${command}'`);
  const options={scope:'project',selected:['opencode-go','agentic-dev'],models:{},dryRun:false};
  for (let i=0;i<args.length;i++) {
    const arg=args[i];
    if (arg==='--dry-run') options.dryRun=true;
    else if (arg==='--clear-models') options.clearModels=true;
    else if (arg==='--scope') {
      const value=args[++i]; if (!['project','user'].includes(value)) return fail('--scope must be project or user'); options.scope=value;
    } else if (arg==='--components') {
      const value=args[++i]; if (!['both','opencode-go','agentic-dev'].includes(value)) return fail('--components must be both, opencode-go, or agentic-dev');
      options.selected=value==='both'?['opencode-go','agentic-dev']:[value];
    } else if (arg==='--model') {
      const value=args[++i]; if (!value) return fail('--model requires role=provider/model[#variant]');
      try { options.models=parseModelOption(value,options.models); } catch (error) { return fail(error.message); }
    } else return fail(`Unknown option '${arg}'`);
  }
  if (command==='install' || command==='update') {
    let version;
    try { version=hostVersion(); } catch (error) { return fail(error.message); }
    const result=installLocal(options);
    show(result);
    if (options.dryRun) console.log(`OpenCode ${version}; no files changed.`);
    else console.log(`Installed for OpenCode ${version}. Restart OpenCode to load the plugin and skills.`);
  } else if (command==='uninstall') {
    show(uninstallLocal(options));
  } else {
    let version;
    try { version=hostVersion(); } catch (error) { console.error(error.message); }
    const result=doctorLocal(options);
    show(result);
    if (version) console.log(`OpenCode ${version}`);
    if (!result.ok) process.exitCode=1;
  }
}
main(process.argv.slice(2));
