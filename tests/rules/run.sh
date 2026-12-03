#!/usr/bin/env bash
# Firestore rules tests in the emulator (Docker; needs Java 21). Never touches denz-pos.
#   bash tests/rules/run.sh                         # current firestore.rules
#   RULES_FILE=/repo/tests/rules/.old.rules bash tests/rules/run.sh   # any other rules file (path inside container)
set -euo pipefail
cd "$(dirname "$0")/../.."
docker run --rm ${RULES_FILE:+-e RULES_FILE="$RULES_FILE"} -v "$PWD":/repo -w /repo node:22-trixie bash -lc \
  'apt-get update -qq && apt-get install -y -qq openjdk-21-jre-headless >/dev/null && \
   npm install --silent --prefix tests/rules && npx -y firebase-tools@15 emulators:exec \
   --only firestore --project demo-denz-rules "npm --prefix tests/rules test"'
