#!/usr/bin/env bash
# Only for this fixture. Share its SDK when comparing the same dependency lock.
set -eo pipefail
if cmp -s ../../pnpm-lock.yaml "$GITHUB_WORKSPACE/pnpm-lock.yaml"; then
  ln -s "$GITHUB_WORKSPACE/node_modules" ../../node_modules
else
  (cd ../.. && pnpm install --ignore-scripts --frozen-lockfile)
fi
