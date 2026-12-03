# opencode-skills

An OpenCode 2.x port of two Vocdoni skill packages: the Go guidance (`opencode-go`)
and the `agentic-dev` delivery workflow. The Go skills are static content. `agentic-dev`
is a local server plugin that registers the workflow skill, approved-model inventory
tool, and role-specific subagents.

Inspired by and adapted from [vocdoni/skills](https://github.com/vocdoni/skills); see [UPSTREAM.md](UPSTREAM.md) for the pinned source revision, attribution, and adaptation details.

## Requirements

- OpenCode 2.x (the source was checked with 2.4.4)
- Node.js 22 or newer for repository checks
- Explicit model targets configured for `agentic-dev`; this plugin does not pick or
  authorize a provider on your behalf

## Install

The recommended path is `install.sh`. It downloads the script from GitHub, clones the
selected repository ref into a persistent local checkout, asks OpenCode for its model
list, lets you assign a model to each subagent, then runs the existing installer.
Run the command from the project where the skills should be available:

```sh
curl -fsSL https://raw.githubusercontent.com/lucasmenendez/opencode-skills/main/install.sh | \
  sh -s -- --repo https://github.com/lucasmenendez/opencode-skills.git \
  --ref main --scope project
```

Before running it, configure at least one provider in OpenCode. The script calls
`opencode models`, prints the available `provider/model` IDs, and prompts separately
for each subagent. Enter a listed number or `0` to leave that subagent without a model.
Subagents without a configured, available model are not registered. For a reproducible
install, replace `main` in both URLs with the same release tag:

```sh
curl -fsSL https://raw.githubusercontent.com/lucasmenendez/opencode-skills/v0.1.0-alpha.0/install.sh | \
  sh -s -- --repo https://github.com/lucasmenendez/opencode-skills.git \
  --ref v0.1.0-alpha.0 --scope project
```

### Options and examples

- **Install for every project:** use `--scope user`; this puts skills and plugin
  configuration in OpenCode's user config directory.
- **Install only Go skills:** add `--components opencode-go`. This skips model lookup
  and prompts.
- **Install only the workflow plugin:** add `--components agentic-dev`.
- **Run without prompts:** pass `--model` once for each subagent. IDs are
  `agentic-auditor`, `agentic-planner`, `agentic-hard-fixer`,
  `agentic-implementer`, `agentic-worker`, and `agentic-mapper`.

```sh
curl -fsSL https://raw.githubusercontent.com/lucasmenendez/opencode-skills/main/install.sh | \
  sh -s -- --repo https://github.com/lucasmenendez/opencode-skills.git \
  --ref main --scope project \
  --model agentic-auditor=provider/model \
  --model agentic-planner=provider/model \
  --model agentic-hard-fixer=provider/model \
  --model agentic-implementer=provider/model \
  --model agentic-worker=provider/model \
  --model agentic-mapper=provider/model
```

An explicit per-subagent model overrides the corresponding role default. The script
also accepts `--dry-run`; it previews OpenCode config and skill-link changes, but the
first invocation still clones the source checkout. If no interactive terminal is
available, it prints the model list and exits with an example of the `--model` syntax.

The checkout is stored at `$XDG_DATA_HOME/opencode-skills/checkout` or, by default,
`~/.local/share/opencode-skills/checkout`. Re-running the same command fetches the
requested ref and updates that checkout before applying the install. It refuses to
replace a checkout with a different origin or local changes. When run as
`./install.sh` from a clone with an `origin` remote, `--repo` can be omitted. The
checkout remains after uninstall because other projects may use it.

The installer preserves comments and unrelated settings in OpenCode's JSONC config,
and removes only managed entries and links that still match its manifest. Model
choices are preserved on update; use `--clear-models` to explicitly clear them.
Other supported options include `--components both|opencode-go|agentic-dev`,
`--directory <path>`, `--ref <tag|branch|commit>`, and the environment variables
`OPENCODE_SKILLS_REPO`, `OPENCODE_SKILLS_REF`, and `OPENCODE_SKILLS_DIR`.

To diagnose or remove an install, run the CLI from the persistent checkout:

```sh
node ~/.local/share/opencode-skills/checkout/scripts/cli.mjs doctor --scope project
node ~/.local/share/opencode-skills/checkout/scripts/cli.mjs uninstall --scope project
```

The script requires `curl`, Git, Node.js 22+, and OpenCode 2.x. Alternatively, if you
already have a checkout, run `node scripts/cli.mjs install` from the target project.

### Manual setup

Add the following to the project `opencode.json` or `opencode.jsonc`, adjusting the
paths if the file is outside this repository. Merge the keys into your existing
configuration instead of replacing it.

```jsonc
{
  "skills": ["/absolute/path/opencode-skills/plugins/opencode-go/skills"],
  "plugins": [
    {
      "package": "/absolute/path/opencode-skills/plugins/agentic-dev",
      "options": {
        "models": {
          "agentic-auditor": ["provider/auditor#high"],
          "agentic-planner": ["provider/planner"],
          "agentic-hard-fixer": ["provider/fixer"],
          "agentic-implementer": ["provider/implementer"],
          "agentic-worker": ["provider/worker"],
          "agentic-mapper": ["provider/mapper"]
        }
      }
    }
  ]
}
```

Replace the example model IDs with IDs available in your OpenCode setup. Restart
OpenCode, confirm the `go-best-practices`, `go-code-quality`, `go-modern`, and
`subagent-driven-development` skills are available, and invoke
`agentic_model_inventory` to see which configured model targets were accepted.
You can also configure role defaults (`auditor`, `strong`, `standard`, `fast`); an
explicit model for a subagent takes precedence over its role default. A subagent with
an unavailable model or a model without tool support is not registered.

For project-local development, relative paths are also supported when the config is
in the repository root:

```jsonc
{
  "skills": ["./plugins/opencode-go/skills"],
  "plugins": [{ "package": "./plugins/agentic-dev" }]
}
```

Agents require model options to dispatch. The skills remain available without model
options. To uninstall, remove only these paths from the `skills` and
`plugins` arrays and restart OpenCode.

## Check the checkout

```sh
npm test
npm run check
(cd plugins/agentic-dev && npm pack --dry-run)
```

The upstream content is included and pinned; `npm run import:upstream` is only for a
fresh checkout where those destination files do not exist. See
[UPSTREAM.md](UPSTREAM.md) for provenance and license details.

## Current status

This is an alpha suitable for GitHub review and local evaluation, not a release that
meets every phase of [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md). Unit tests,
content checks, syntax checks, and package dry-run pass offline. The installer has
project and user scopes, JSONC-preserving edits, version checks, a versioned manifest,
safe link handling, update, uninstall, and doctor commands. Its bootstrap script can
query `opencode models` and configure each subagent independently. `agentic-dev` has
model inventory, a parent-bound structured delivery ledger, and native read-only
permission rules for its auditor, mapper, and planner. Those permissions have unit
coverage but have not yet been verified against a running OpenCode host.

OpenCode 2.4.4 is installed in the authoring environment, but the sandbox blocks its
normal state/log access and server startup; the real `opencode models` invocation also
fails in this sandbox when spawning `ps`. The model-list parser and noninteractive
behavior are covered with a mocked CLI. A real plugin load, child dispatch,
model/variant verification, effective-permission audit, installation failure rollback,
and the full project/user matrix therefore remain unverified. The context hook is a
reminder only; it does not create or recover a delivery. Cross-provider fallback,
worktree-scoped write permissions, cancellation, and automatic session recovery are
not implemented. Do not publish a stable release until the integration and smoke gates
in the plan pass.
