#!/bin/sh
# storm1.sh <seed> ...: single storm seeds, with a trace in scripts/review7/trace/storm-<seed>.txt when one fails.
cd "$(dirname "$0")/../.." || exit 1
T=$PWD/scripts/review7/trace
for s in "$@"; do
  r=$(STORM_TRACE=$T STORM_SEEDS=1 STORM_FIRST=$s nice -n 10 timeout 300 npx vitest run src/lib/run/session.round5.test.ts --maxWorkers=1 --testTimeout=280000 -t "storms of 40" 2>&1 | grep -aE "seed [0-9]+:" | cut -c1-240)
  echo "seed $s: ${r:-clean}"
done
