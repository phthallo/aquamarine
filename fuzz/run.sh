#!/bin/bash
# run.sh <first seed> <cases each>: four seeds at once. Each difference from
# the start commit is then read again by `fz twin`.
cd "$(dirname "$0")"; S=.; mkdir -p out
for i in 0 1 2 3; do s=$(($1+i)); (./target/release/fz gen $s $2 | node js/check.mjs 9999 > $S/out/$s.diff; ./target/release/fz twin < $S/out/$s.diff | node js/check.mjs > $S/out/$s.left) & done; wait
for i in 0 1 2 3; do s=$(($1+i)); echo "seed $s: $(tail -1 $S/out/$s.diff) left: $(tail -1 $S/out/$s.left)"; done
