#!/usr/bin/env bash
# Links this repo's command and Claude skill into place. Run once after cloning (see README.md).
set -euo pipefail
repo=$(cd "$(dirname "$0")" && pwd -P)

link() {
  local source=$1 target=$2
  if [ -e "$target" ] && [ ! -L "$target" ]; then
    echo "skipped $target: a real file or folder is there; move it aside and re-run" >&2
    return
  fi
  mkdir -p "$(dirname "$target")"
  ln -sfn "$source" "$target"
  echo "linked $target"
}

link "$repo/bin/git-pretty-diff" "$HOME/.local/bin/git-pretty-diff"
link "$repo/skills/pretty-diff" "$HOME/.claude/skills/pretty-diff"

for tool in jq gh zed herdr-app hc claude; do
  command -v "$tool" >/dev/null || echo "missing on PATH: $tool" >&2
done
