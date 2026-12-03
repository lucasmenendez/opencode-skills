// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readSkill } from '../plugins/agentic-dev/skills.mjs';
const root = fileURLToPath(new URL('../',import.meta.url));
if (!existsSync(join(root,'LICENSE'))) throw new Error('Upstream not imported. Run npm run import:upstream first.');
const goIds = ['go-best-practices','go-code-quality','go-modern'];
for (const id of goIds) readSkill(join(root,'plugins/opencode-go/skills'),id);
const agent = readSkill(join(root,'plugins/agentic-dev/skills'),'subagent-driven-development');
if (!agent.content.includes('agentic_model_inventory')) throw new Error('Missing native model routing');
const modern = readFileSync(join(root,'plugins/opencode-go/skills/go-modern/SKILL.md'),'utf8');
if (/^!`/m.test(modern)) throw new Error('Legacy shell directive');
if (/AskUserQuestion|Claude Code|model-router agent/.test(modern+agent.content)) throw new Error('Found a source-client-only instruction');
function markdownFiles(directory) {
  return readdirSync(directory,{withFileTypes:true}).flatMap(entry => {
    const path=join(directory,entry.name);
    return entry.isDirectory() ? markdownFiles(path) : entry.isFile() && entry.name.endsWith('.md') ? [path] : [];
  });
}
for (const directory of [join(root,'plugins/opencode-go/skills'),join(root,'plugins/agentic-dev/skills')]) {
  for (const file of markdownFiles(directory)) {
    const text=readFileSync(file,'utf8');
    for (const [, raw] of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const target=raw.replace(/^<|>$/g,'').split('#',1)[0];
      if (!target || !target.endsWith('.md') || /^(?:https?:|mailto:)/.test(target)) continue;
      if (!existsSync(join(dirname(file),target))) throw new Error(`Broken skill reference in ${file}: ${target}`);
    }
  }
}
if (existsSync(join(root,'plugins/opencode-go/index.mjs')) || existsSync(join(root,'plugins/opencode-go/package.json')))
  throw new Error('opencode-go must remain static skill content without a server plugin');
if (!existsSync(join(root,'plugins/agentic-dev/skills.mjs')))
  throw new Error('agentic-dev must bundle its own skill loader');
const manifestPath = join(root,'UPSTREAM_MANIFEST.json');
if (!existsSync(manifestPath)) throw new Error('Missing UPSTREAM_MANIFEST.json');
const manifest = JSON.parse(readFileSync(manifestPath,'utf8'));
if (manifest.schemaVersion !== 1 || manifest.revision !== 'dfc0e8f80340376d4b63b781267d29d6833374b0')
  throw new Error('Unexpected upstream manifest revision');
for (const entry of manifest.files ?? []) {
  const output = readFileSync(join(root,entry.destination));
  const digest = createHash('sha256').update(output).digest('hex');
  if (digest !== entry.outputSha256) throw new Error(`Imported file changed without updating provenance: ${entry.destination}`);
}
console.log('Pinned upstream skills, local references, license and package boundaries are valid.');
