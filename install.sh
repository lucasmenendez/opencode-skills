#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
set -eu

usage() {
  cat <<'EOF'
Usage: install.sh --repo <git-url> [--ref <tag|branch|commit>] [--directory <path>] [installer options]

Clone a pinned opencode-skills checkout into a persistent local directory and run
its installer for the current project. Installer options are forwarded, for example:
  --scope project|user
  --components both|opencode-go|agentic-dev
  --model role-or-agent=provider/model[#variant] (repeatable)
  --clear-models
  --dry-run

For agentic-dev, interactive runs query 'opencode models' and prompt for each
subagent unless --model or --clear-models is supplied. opencode-go-only installs
do not query the model catalog.

Environment:
  OPENCODE_SKILLS_REPO   Default repository URL
  OPENCODE_SKILLS_REF    Default ref (default: main)
  OPENCODE_SKILLS_DIR    Persistent checkout path
EOF
}

repo=${OPENCODE_SKILLS_REPO:-}
ref=${OPENCODE_SKILLS_REF:-main}
checkout=${OPENCODE_SKILLS_DIR:-${XDG_DATA_HOME:-${HOME:?HOME is not set}/.local/share}/opencode-skills/checkout}
if [ -z "$repo" ]; then
  case "$0" in
    install.sh|*/install.sh)
      script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
      if git -C "$script_dir" rev-parse --show-toplevel >/dev/null 2>&1; then
        repo=$(git -C "$script_dir" remote get-url origin 2>/dev/null || true)
      fi
      ;;
  esac
fi
while [ "$#" -gt 0 ]; do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --repo) [ "$#" -ge 2 ] || { echo 'Missing value for --repo' >&2; exit 2; }; repo=$2; shift 2 ;;
    --ref) [ "$#" -ge 2 ] || { echo 'Missing value for --ref' >&2; exit 2; }; ref=$2; shift 2 ;;
    --directory) [ "$#" -ge 2 ] || { echo 'Missing value for --directory' >&2; exit 2; }; checkout=$2; shift 2 ;;
    *) break ;;
  esac
done

if [ -z "$repo" ]; then
  echo 'A repository URL is required. Pass --repo or set OPENCODE_SKILLS_REPO.' >&2
  exit 2
fi
case "$ref" in -*|*..*|*[!A-Za-z0-9._/-]*) echo "Invalid Git ref: $ref" >&2; exit 2 ;; esac

configure_agents=1
explicit_models=0
expect_components=0
for arg do
  if [ "$expect_components" -eq 1 ]; then
    if [ "$arg" = opencode-go ]; then configure_agents=0; else configure_agents=1; fi
    expect_components=0
    continue
  fi
  case "$arg" in
    --components) expect_components=1 ;;
    --model|--clear-models) explicit_models=1 ;;
  esac
done

if [ "$configure_agents" -eq 1 ] && [ "$explicit_models" -eq 0 ]; then
  opencode_bin=${OPENCODE_BIN:-opencode}
  if ! models_output=$("$opencode_bin" models 2>&1); then
    echo "Could not list models with '$opencode_bin models'. Configure OpenCode providers first, pass --model options, or install only opencode-go." >&2
    echo "$models_output" >&2
    exit 1
  fi
  models_file=$(mktemp "${TMPDIR:-/tmp}/opencode-skills-models.XXXXXX")
  trap 'rm -f "$models_file"' 0 HUP INT TERM
  printf '%s\n' "$models_output" | awk '
    { gsub(/\r/, ""); sub(/^[[:space:]]+/, ""); sub(/[[:space:]]+$/, "") }
    /^[A-Za-z0-9._:-]+\/[^[:space:]#]+$/ && !seen[$0]++ { print }
  ' > "$models_file"
  model_count=$(awk 'END { print NR+0 }' "$models_file")
  if [ "$model_count" -eq 0 ]; then
    echo "'$opencode_bin models' returned no model IDs in provider/model format." >&2
    exit 1
  fi
  # CI may grant access to the device node without a controlling terminal.
  # Probe in a subshell so a failed redirection cannot exit the installer.
  if ! ( : <> /dev/tty ) 2>/dev/null; then
    echo "Available models from '$opencode_bin models':" >&2
    awk '{ printf "  %3d) %s\n", NR, $0 }' "$models_file" >&2
    echo 'No interactive terminal. Rerun with --model agentic-auditor=provider/model (and one option for each subagent).' >&2
    exit 2
  fi
  echo 'Choose a model for each subagent (0 skips that agent):' > /dev/tty
  awk '{ printf "  %3d) %s\n", NR, $0 }' "$models_file" > /dev/tty
  for agent in agentic-auditor agentic-planner agentic-hard-fixer agentic-implementer agentic-worker agentic-mapper; do
    printf '  %s [number, 0 to skip]: ' "$agent" > /dev/tty
    IFS= read -r choice < /dev/tty || { echo 'Could not read model selection from terminal.' >&2; exit 1; }
    [ -n "$choice" ] || choice=0
    case "$choice" in *[!0-9]*) echo "Invalid selection for $agent: $choice" >&2; exit 2 ;; esac
    if [ "$choice" -eq 0 ]; then continue; fi
    if [ "$choice" -gt "$model_count" ]; then echo "Selection out of range for $agent: $choice" >&2; exit 2; fi
    selected_model=$(sed -n "${choice}p" "$models_file")
    set -- "$@" --model "$agent=$selected_model"
  done
fi

case "$checkout" in
  '~') checkout=${HOME:?HOME is not set} ;;
  '~/'*) checkout=${HOME:?HOME is not set}/${checkout#\~/} ;;
  /*) ;;
  *) checkout=$PWD/$checkout ;;
esac

if [ -L "$checkout" ]; then
  echo "Refusing to use a symlink as the managed checkout: $checkout" >&2
  exit 1
fi

if [ -d "$checkout/.git" ]; then
  origin=$(git -C "$checkout" remote get-url origin 2>/dev/null || true)
  if [ "$origin" != "$repo" ]; then
    echo "Existing checkout has a different origin ($origin): $checkout" >&2
    exit 1
  fi
  if [ -n "$(git -C "$checkout" status --porcelain)" ]; then
    echo "Existing checkout has local changes; refusing to replace them: $checkout" >&2
    exit 1
  fi
  git -C "$checkout" fetch --tags origin
else
  if [ -e "$checkout" ]; then
    echo "Checkout destination exists but is not a Git clone: $checkout" >&2
    exit 1
  fi
  mkdir -p "$(dirname "$checkout")"
  git clone --no-checkout -- "$repo" "$checkout"
fi

if git -C "$checkout" show-ref --verify --quiet "refs/tags/$ref"; then
  target="refs/tags/$ref"
elif git -C "$checkout" show-ref --verify --quiet "refs/remotes/origin/$ref"; then
  target="refs/remotes/origin/$ref"
elif git -C "$checkout" rev-parse --verify --quiet "${ref}^{commit}" >/dev/null; then
  target=$ref
else
  echo "Git ref not found in $repo: $ref" >&2
  exit 1
fi
git -C "$checkout" checkout --detach "$target"

if [ ! -f "$checkout/scripts/cli.mjs" ] || [ ! -f "$checkout/plugins/agentic-dev/package.json" ]; then
  echo "The selected ref is not an opencode-skills checkout: $checkout" >&2
  exit 1
fi

node "$checkout/scripts/cli.mjs" install "$@"
