#!/usr/bin/env bash
# Runs tests/api/smoke.mjs: Firebase emulators in Docker (Java 21) + `next dev`
# on this machine pointed at them, with a throwaway service-account key for the
# `demo-denz` project. Never touches the real denz-pos project.
#   bash tests/api/run.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
TMP="$(mktemp -d)"
PORT=3011
cleanup() { [[ -n "${DEV_PID:-}" ]] && kill "$DEV_PID" 2>/dev/null || true; docker rm -f denz-emulators >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

# Throwaway service account (fresh RSA key; only the emulators ever see it)
SA_JSON="$(node -e '
const { generateKeyPairSync } = require("crypto");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
process.stdout.write(JSON.stringify({ type: "service_account", project_id: "demo-denz", private_key_id: "x", private_key: privateKey, client_email: "test@demo-denz.iam.gserviceaccount.com", client_id: "1", token_uri: "https://oauth2.googleapis.com/token" }));')"

docker rm -f denz-emulators >/dev/null 2>&1 || true
docker run -d --name denz-emulators -p 8080:8080 -p 9099:9099 -v "$PWD":/repo:ro node:22-trixie bash -lc \
  'mkdir -p /w && cp /repo/firestore.rules /repo/tests/api/firebase.emulators.json /w/ && cd /w && \
   apt-get update -qq && apt-get install -y -qq openjdk-21-jre-headless >/dev/null && \
   npx -y firebase-tools@15 emulators:start --only firestore,auth --project demo-denz --config firebase.emulators.json' >/dev/null
echo "waiting for emulators…"
until curl -s -o /dev/null http://127.0.0.1:9099/ && curl -s -o /dev/null http://127.0.0.1:8080/; do
  docker inspect -f "{{.State.Running}}" denz-emulators 2>/dev/null | grep -q true || { docker logs denz-emulators | tail -20; exit 1; }
  sleep 2
done

export FIREBASE_SERVICE_ACCOUNT_JSON="$SA_JSON"
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
export FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
export GCLOUD_PROJECT=demo-denz
export BASE_URL="http://localhost:$PORT"

npx next dev -p "$PORT" > "$TMP/next.log" 2>&1 &
DEV_PID=$!
echo "waiting for next dev…"
until curl -s -o /dev/null "$BASE_URL/api/pages/home"; do sleep 2; done

node --test --test-concurrency=1 tests/api/smoke.mjs
