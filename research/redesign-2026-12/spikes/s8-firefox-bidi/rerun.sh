#!/bin/sh
# Full rerun, both configs: default (remote agent's recommended prefs, popup blocker OFF) and blocker-on (user.js forces dom.disable_open_during_load=true).
cd "$(dirname "$0")" && export S8_TMP="${S8_TMP:-${TMPDIR:-/tmp}}"
node run.mjs && S8_BLOCKER=1 node run.mjs && node digest.mjs
