#!/usr/bin/env bash
# Installs the checkout of ship in `.ship` with the Bun version it was written for, and moves both to $RUNNER_TEMP/ship.
# Out of the workspace, ship never becomes part of the project's build; with its own Bun, it does not depend on the project's.
set -euo pipefail

bun install --cwd .ship --frozen-lockfile --production
cp "$(command -v bun)" .ship/bun
mv .ship "$RUNNER_TEMP/ship"
