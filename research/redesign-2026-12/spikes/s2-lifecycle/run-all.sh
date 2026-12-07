#!/bin/sh
# Reruns every experiment. Usage: ./run-all.sh
cd "$(dirname "$0")"
PW=../../../../node_modules/.bin/playwright
for pr in chromium firefox webkit chrome-real; do $PW test --project=$pr > results/$pr-headless.log 2>&1; done
for pr in chromium chrome-real firefox webkit; do HEADED=1 $PW test --project=$pr > results/$pr-headed.log 2>&1; done
echo done > results/ALLDONE
