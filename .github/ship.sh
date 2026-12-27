#!/usr/bin/env bash
# The CLI in the workflow; the flags are those of the first line of src/main.ts.
set -euo pipefail

exec "$RUNNER_TEMP/ship/bun" --no-env-file --config=/dev/null "$RUNNER_TEMP/ship/src/main.ts" "$@"
