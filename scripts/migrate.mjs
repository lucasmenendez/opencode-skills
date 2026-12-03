// SPDX-License-Identifier: AGPL-3.0-or-later
export function replaceSection(text, from, to, replacement) {
  const start = text.indexOf(from), end = text.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`Upstream section not found: ${from}`);
  return text.slice(0, start) + replacement.trimEnd() + '\n\n' + text.slice(end);
}
export function migrateGoModern(text) {
  text = replaceSection(text, '## Detected Go version', '## How to use this skill', `## Detected Go version

Before recommending language features, locate the relevant module's \`go.mod\` using read-only OpenCode tools. Read its \`go\` directive; in a multi-module repository choose the module containing the files being changed. For cross-module changes use each module's own version. If no version is known, ask the owner or use conservative syntax. The local Go binary alone does not determine the project's supported language version.`);
  return text.replace('using `AskUserQuestion` with `1.23` / `1.24` / `1.25` / `1.26` as options.', 'by asking the user directly which Go version to target.');
}
const roleSection = `## 2. Roles and models

Run \`agentic_model_inventory\` before dispatch. The tool lists explicitly approved available model targets ordered by preference for auditor, strong, standard and fast. A missing target is a blocker for that role: ask the owner to configure it; never silently upgrade to an unapproved provider. Record actual targets and variants in the ledger (see [references/models.md](references/models.md)).

Use native OpenCode v2 subagents by their registered agent IDs:

| Role | Model role | Agent ID |
|---|---|---|
| Auditor and consultant | auditor | agentic-auditor |
| Plan drafter | strong | agentic-planner |
| Hard fixer | strong | agentic-hard-fixer |
| Implementer | standard | agentic-implementer |
| Mechanical implementer | fast | agentic-worker |
| Code mapper | standard | agentic-mapper |

The controller keeps its own model. Use the same child session for follow-up when the native tool permits it; otherwise pass the previous brief, reports, and diff to a new child. Never claim independence when the auditor uses the controller's model. Subagents must never dispatch further subagents. Read [references/dispatch.md](references/dispatch.md) before dispatch.`;
export function migrateAgentic(path, text) {
  if (path === 'SKILL.md') {
    text = replaceSection(text, '## 2. Roles and models', '## 3. Lifecycle', roleSection);
    const marker = 'Related skills: for Go repos,';
    if (!text.includes(marker)) throw new Error('Missing related skills section');
    text = text.slice(0, text.indexOf(marker)) + 'Related skills: for Go repos, load [[go-code-quality]], [[go-best-practices]] and [[go-modern]] as appropriate. Pass those checklists to delegated agents.\n';
    text = text.replace(/Claude Code prints it as the skill's base\s+directory[^\n]*\n?/g, 'OpenCode resolves it from the registered skill path.\n');
  }
  if (path === 'scripts/init-workspace.sh') {
    text = text.replace('resolve with the model-router agent', 'resolve with agentic_model_inventory');
  }
  if (path === 'references/dispatch.md') {
    text = replaceSection(text, '## Dispatching to a target', '## Implementer prompt contract', `## Dispatching to a target

Use the native OpenCode v2 subagent tool with the role-specific agent ID in SKILL.md. Record the child session ID if exposed. The plugin binds registered agents to the first approved model available at setup. Do not invent a model or variant argument: inspect the native tool schema. Use the same session for follow-ups if supported; otherwise dispatch a new child with the earlier brief, findings and current diff.

## Re-routing a role

If a model becomes unavailable, returns invalid reports twice, or fails repeatedly, stop that dispatch. If still running, use OpenCode's session interruption UI/API. Inspect git for partial changes. Consult agentic_model_inventory for approved fallbacks, and have the owner adjust the ordered config and reload the plugin if necessary. Update the ledger before redispatch. Never use an unapproved fallback. A reroute is not a fix round. If no usable target remains, report the blocker.`);
  }
  text = text.replaceAll('CLAUDE.md', 'AGENTS.md')
    .replaceAll('AskUserQuestion', 'the native question tool (or a direct question)')
    .replaceAll('[[go-code-quality]]', '@go-code-quality')
    .replaceAll('[[go-best-practices]]', '@go-best-practices')
    .replaceAll('[[go-modern]]', '@go-modern')
    .replaceAll('the `model-router` agent is a Claude Code plugin agent, so an npx install resolves the model roles by hand as\n[references/models.md](references/models.md) describes.', 'Resolve model roles with `agentic_model_inventory`; when the plugin is unavailable, follow [references/models.md](references/models.md).')
    .replaceAll('SendMessage', 'a follow-up to the same child session if supported, otherwise a fresh brief')
    .replaceAll('TaskStop', 'OpenCode session interruption')
    .replaceAll('Explore agents', 'agentic-mapper subagents')
    .replaceAll('an alias runs as `general-purpose`', 'use the registered role-specific agent')
    .replaceAll('`general-purpose`', 'the role-specific agent')
    .replaceAll('Save durable preferences and decisions to memory (feedback and project memories)', 'Record durable project decisions in the ledger or AGENTS.md with owner approval');
  return text;
}

export function migrateGoSkill(text) {
  return text.replaceAll('[[go-best-practices]]', '@go-best-practices')
    .replaceAll('[[go-code-quality]]', '@go-code-quality')
    .replaceAll('[[go-modern]]', '@go-modern');
}
export const modelsReference = `# Resolving model roles in OpenCode v2

Configure ordered arrays of approved targets in the agentic-dev plugin options. Targets are provider/model[#variant]. The plugin checks availability and tool support, and rejects variants it cannot verify. No implicit paid-provider fallback is permitted.

Run agentic_model_inventory before work and record the actual selection. The registered agent uses the first available target at plugin setup. Inventory may change afterwards; if it differs, reload the plugin and verify the actual agent model before dispatch. An empty role is a blocker, not permission to use another model. The user can reorder approved targets and reload when a provider fails. Do not use an unavailable model.

Roles: auditor (independent deep reasoning), strong (architecture or critical fixes), standard (normal implementation and code mapping), fast (mechanical tasks). A model may serve multiple roles if explicitly approved; disclose when auditor independence is reduced.

Ledger example (illustrative, not valid model IDs):

    Models: auditor=provider/audit  strong=provider/strong  standard=provider/standard  fast=provider/fast
    Effort: auditor=high  strong=high  standard=inherit  fast=inherit

Effort records the selected variant or inherit; it does not override the provider's actual capabilities. Do not treat the original model catalog as an authorization list. Follow dispatch.md for recovery and routing changes.
`;
