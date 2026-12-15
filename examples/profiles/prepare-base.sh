#!/usr/bin/env bash
# Only for this fixture. Share its SDK when comparing the same dependency lock.
set -eo pipefail
cmp ../../pnpm-lock.yaml "$GITHUB_WORKSPACE/pnpm-lock.yaml"
ln -s "$GITHUB_WORKSPACE/node_modules" ../../node_modules
