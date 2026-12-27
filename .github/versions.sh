#!/usr/bin/env bash
# Prints the versions a project's package.json asks for, as step outputs: Bun from `packageManager`, otherwise the one ship uses, and Node from `engines`.
set -euo pipefail

own="$(dirname "$0")/../package.json"
project="$1/package.json"

bun_version() {
  jq -r '.packageManager // "" | select(startswith("bun@")) | ltrimstr("bun@") | split("+")[0]' "$1"
}

bun=
node=
if [ -f "$project" ]; then
  bun=$(bun_version "$project")
  node=$(jq -r '.engines.node // ""' "$project")
fi
echo "bun=${bun:-$(bun_version "$own")}"
echo "node=$node"
