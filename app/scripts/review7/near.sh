#!/bin/sh
# near.sh <seed> <physical card> [lines after]: the trace around the board's card numbers of that physical card.
T="$(dirname "$0")/trace/${W:+wide/}storm-$1.txt"
grep -o "\"card\":[0-9]*,\"slot\":[0-9]*,\"physical\":$2," "$T"
for c in $(grep -o "\"card\":[0-9]*,\"slot\":[0-9]*,\"physical\":$2," "$T" | sed 's/"card":\([0-9]*\),.*/\1/'); do
  a=$(grep -n "card ready $c\$" "$T" | head -1 | cut -d: -f1)
  echo "---- card $c (line $a)"
  sed -n "$((a-4)),$((a+${3:-45}))p" "$T" | grep -v "drawers:\|cards per slot\|ask_to_ms\|proto 1" | cut -c1-190
done
