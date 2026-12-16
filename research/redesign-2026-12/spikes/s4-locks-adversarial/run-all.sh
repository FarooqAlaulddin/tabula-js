#!/bin/bash
# Headless only (headless:true is hard-coded in lib.mjs). Starts and stops its own server on 127.0.0.1:5304.
cd "$(dirname "$0")"
node server.mjs > out/server.log 2>&1 &
SRV=$!
sleep 1
for e in chromium chrome firefox webkit; do
  for x in exp1 exp2 exp3; do timeout 600 node $x.mjs $e > out/$x-$e.log 2>&1; done
done
for e in chromium chrome; do timeout 600 node exp45.mjs $e > out/exp45-$e.log 2>&1; done
timeout 600 node exp67.mjs chrome > out/exp67-chrome.log 2>&1
kill $SRV
echo ALLDONE > out/ALLDONE
