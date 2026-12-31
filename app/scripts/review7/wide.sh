#!/bin/sh
# [STORM_LEVEL=n] wide.sh <first seed> <batches of 40>: the widened storm (level 1 by default; see session.round5.test.ts).
cd "$(dirname "$0")/../.." || exit 1
: "${STORM_LEVEL:=1}"; export STORM_LEVEL
first=$1; n=$2; T=$PWD/scripts/review7/trace/wide; [ "$STORM_LEVEL" != 1 ] && T=$PWD/scripts/review7/trace/l$STORM_LEVEL; mkdir -p $T
i=0
while [ $i -lt $n ]; do
  f=$((first + i * 40))
  STORM_TRACE=$T STORM_SEEDS=40 STORM_FIRST=$f REPORT=1 nice -n 10 timeout 900 npx vitest run src/lib/run/session.round5.test.ts --maxWorkers=1 --testTimeout=800000 -t "storms of 40" --silent=false 2>&1 | grep -aE "^storms|seed [0-9]+:" | cut -c1-230 | sed "s/^storms:/level $STORM_LEVEL from $f:/"
  i=$((i + 1))
done
