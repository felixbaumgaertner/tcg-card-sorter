#!/bin/sh
# usage: e2e-chunk.sh <out dir> <parts>   (one browser run of scripts/e2e/run-e2e.cjs into its own folder)
out=$1; parts=$2; mkdir -p "$out"
cd "$(dirname "$0")/../.." || exit 1
PW=${PW:-/home/dev/.npm/_npx/8ef14e20fba81900/node_modules/playwright-core} ONLY=$parts E2E_OUT=$out nice -n 10 timeout 570 node scripts/e2e/run-e2e.cjs > "$out/out-$(echo $parts | tr ',' '-').txt" 2>&1
echo "exit $? for $parts" >> "$out/exits.txt"
