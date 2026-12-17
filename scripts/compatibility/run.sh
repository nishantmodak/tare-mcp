#!/usr/bin/env bash
# Exercise the same package boundary as a new ESM project outside the checkout.
set -euo pipefail
root=$(pwd -P)
scratch=$(mktemp -d "${TMPDIR:-/tmp}/tare-consumer.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT
npm pack --ignore-scripts --silent --pack-destination "$scratch"
cp scripts/compatibility/{*.json,*.mts} "$scratch/"
cd "$scratch"
echo '{"private":true}' > package.json
npm install --prefer-offline --no-save --no-audit --no-fund --ignore-scripts ./tare-mcp-*.tgz
"$root/node_modules/.bin/tsc" --strict --target es2022 --module nodenext \
  --typeRoots "$root/node_modules/@types" --types node consumer.mts
node consumer.mjs
