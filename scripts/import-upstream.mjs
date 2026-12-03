// SPDX-License-Identifier: AGPL-3.0-or-later
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateGoModern, migrateGoSkill, migrateAgentic, modelsReference } from './migrate.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const revision = 'dfc0e8f80340376d4b63b781267d29d6833374b0';
const goPrefix = 'plugins/vocdoni-go/skills/';
const agentPrefix = 'plugins/agentic-dev/skills/subagent-driven-development/';
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--source')) throw new Error('Usage: npm run import:upstream -- [--source /path/to/vocdoni-skills]');
let temp;
try {
  const source = args.length ? resolve(args[1]) : (temp = mkdtempSync(join(tmpdir(), 'opencode-skills-')));
  if (temp) execFileSync('git', ['clone', '--no-checkout', 'https://github.com/vocdoni/skills.git', source], {stdio:'inherit'});
  const git = (...argv) => execFileSync('git', ['-C', source, ...argv], {maxBuffer: 8 * 1024 * 1024});
  git('cat-file', '-e', `${revision}^{commit}`);
  const entries = git('ls-tree', '-r', '-z', revision, '--', goPrefix, agentPrefix, 'LICENSE').toString().split('\0').filter(Boolean);
  const staged = [];
  for (const entry of entries) {
    const match = /^(100644|100755) blob [0-9a-f]+\t(.+)$/.exec(entry);
    if (!match) throw new Error(`Unsupported upstream tree entry: ${entry}`);
    const [,mode,upstreamBlob,path] = match;
    if (path === agentPrefix+'scripts/model-inventory.sh') continue;
    let dest, bytes = git('show', `${revision}:${path}`);
    if (path === 'LICENSE') dest = 'LICENSE';
    else if (path.startsWith(goPrefix)) {
      const relative = path.slice(goPrefix.length);
      dest = 'plugins/opencode-go/skills/'+relative;
      if (relative === 'go-modern/SKILL.md') bytes = Buffer.from(migrateGoModern(bytes.toString()));
      else if (relative.endsWith('.md')) bytes = Buffer.from(migrateGoSkill(bytes.toString()));
    } else if (path.startsWith(agentPrefix)) {
      const relative = path.slice(agentPrefix.length);
      dest = 'plugins/agentic-dev/skills/subagent-driven-development/'+relative;
      if (relative === 'references/models.md') bytes = Buffer.from(modelsReference);
      else if (relative.endsWith('.md') || relative.endsWith('.sh')) bytes = Buffer.from(migrateAgentic(relative, bytes.toString()));
    } else throw new Error(`Unexpected upstream path: ${path}`);
    staged.push({source:path,dest,bytes,mode,upstreamBlob});
  }
  const required = ['LICENSE', ...['go-best-practices','go-code-quality','go-modern'].map(id=>`plugins/opencode-go/skills/${id}/SKILL.md`), 'plugins/agentic-dev/skills/subagent-driven-development/SKILL.md'];
  for (const path of required) if (!staged.some(e=>e.dest===path)) throw new Error(`Missing upstream file ${path}`);
  const license = staged.find(e=>e.dest==='LICENSE');
  if (!license) throw new Error('Missing upstream LICENSE');
  staged.push({...license,dest:'plugins/agentic-dev/LICENSE'});
  const manifestPath = join(root,'UPSTREAM_MANIFEST.json');
  const manifest = JSON.stringify({
    schemaVersion: 1,
    repository: 'https://github.com/vocdoni/skills',
    revision,
    files: staged.map(({source,dest,bytes,upstreamBlob}) => ({
      source, destination: dest, upstreamBlob,
      outputSha256: createHash('sha256').update(bytes).digest('hex'),
    })),
  }, null, 2) + '\n';
  // Refuse to overwrite local changes and roll back if any write fails.
  for (const {dest} of staged) if (existsSync(join(root,dest))) throw new Error(`Refusing to overwrite ${dest}; import into a fresh checkout`);
  if (existsSync(manifestPath)) throw new Error('Refusing to overwrite UPSTREAM_MANIFEST.json; import into a fresh checkout');
  const written = [];
  try {
    for (const {dest,bytes,mode} of staged) {
      const target = join(root,dest); mkdirSync(dirname(target),{recursive:true});
      writeFileSync(target,bytes,{flag:'wx',mode:parseInt(mode.slice(-3),8)});
      written.push(target);
    }
    writeFileSync(manifestPath,manifest,{flag:'wx',mode:0o644});
    written.push(manifestPath);
  } catch (error) {
    for (const target of written.reverse()) rmSync(target,{force:true});
    throw error;
  }
  console.log(`Imported ${staged.length} files from ${revision} and wrote UPSTREAM_MANIFEST.json. Run npm run check.`);
} finally { if (temp) rmSync(temp,{recursive:true,force:true}); }
