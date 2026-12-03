# Upstream and licensing

Derived from [vocdoni/skills](https://github.com/vocdoni/skills), revision
`dfc0e8f80340376d4b63b781267d29d6833374b0` (upstream package 0.6.0).

The repository includes the original `LICENSE` and the selected Go and
`subagent-driven-development` skill trees from that commit. The upstream
`model-inventory.sh` was not copied because model discovery is implemented by the
OpenCode plugin tool. The following adaptations are applied by
`scripts/import-upstream.mjs`:

- Rename the distribution directory from `vocdoni-go` to `opencode-go`; preserve
  upstream skill IDs and references.
- Replace the shell-based Go version detection directive with instructions to read
  the target module's `go.mod` through OpenCode.
- Replace Claude Code dispatch/model instructions with OpenCode v2 agent and tool
  instructions, and replace source-client skill references with OpenCode skill
  mentions.
- Replace the upstream model reference with `references/models.md` describing the
  explicit target allowlist used by this plugin.

Original skills and methodology are by Vocdoni and contributors. The OpenCode v2
adapter and migration changes are licensed under AGPL-3.0-or-later. Retain the
upstream license and attribution when redistributing. License text:
https://www.gnu.org/licenses/agpl-3.0.html
