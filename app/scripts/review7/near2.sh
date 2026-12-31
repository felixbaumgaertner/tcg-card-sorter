#!/bin/sh
# near2.sh <trace file> <physical card> [lines after]: the trace around the `to` of that physical card (every drop of it).
T=$1
grep -o "\"card\":[0-9]*,\"slot\":[0-9]*,\"physical\":$2[,}]" "$T" | sed 's/"card":\([0-9]*\),"slot":\([0-9]*\),.*/\1 \2/' | while read c sl; do
  for a in $(grep -n "^> to $sl $c\$" "$T" | cut -d: -f1); do
    echo "---- card $c slot $sl (line $a)"
    sed -n "$((a-5)),$((a+${3:-40}))p" "$T" | grep -v "drawers:\|cards per slot\|ask_to_ms\|proto 1" | cut -c1-200
  done
done
