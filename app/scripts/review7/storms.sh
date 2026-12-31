#!/bin/sh
# storms.sh <first seed> <batches of 40>: runs the storm test on new seeds, one line per batch, violations below it.
cd "$(dirname "$0")/../.." || exit 1
first=$1; n=$2; T=$PWD/scripts/review7/trace
i=0
while [ $i -lt $n ]; do
  f=$((first + i * 40))
  STORM_TRACE=$T STORM_SEEDS=40 STORM_FIRST=$f REPORT=1 nice -n 10 timeout 900 npx vitest run src/lib/run/session.round5.test.ts --maxWorkers=1 --testTimeout=800000 -t "storms of 40" --silent=false 2>&1 | grep -aE "^storms|seed [0-9]+:" | cut -c1-260 | sed "s/^storms:/from $f:/"
  i=$((i + 1))
done
