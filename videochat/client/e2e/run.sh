#!/usr/bin/env bash
# Browser tests of the video call client, all in Docker:
#   ./videochat/client/e2e/run.sh      (from anywhere; exit 1 on failure)
#
# 1. SFU client (SfuCall) against livekit/livekit.yaml with a test key and a
#    room limit of 2: headless Chrome tabs with fake cameras go through join,
#    video, chat, screen sharing, adaptive quality, full room and hangup.
# 2. Tile layout (RemoteVideos + VideoGrid) with 1-30 people on desktop and
#    phone sizes; screenshots in e2e/out/*.png.
#
# Builds the client bundles first (like build.sh), which rewrites dist/.
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash on Windows: keep container paths as they are

cd "$(dirname "$0")/../../.."
ROOT="$(pwd -W 2>/dev/null || pwd)"   # Docker Desktop on Windows wants E:/...
NET=qh-e2e
LK=qh-e2e-livekit
KEY=e2ekey
SECRET="e2e-only-$(date +%s)-secret-not-used-anywhere-else"
# Same image as the livekit service in videochat/docker-compose.yml.
LK_IMAGE=livekit/livekit-server:v1.14.1

cleanup() {
  docker rm -f "$LK" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

docker network create --subnet 172.30.9.0/24 "$NET" >/dev/null
docker run -d --rm --name "$LK" --network "$NET" --ip 172.30.9.10 \
  -v "$ROOT/livekit/livekit.yaml:/etc/livekit.yaml:ro" \
  -e "LIVEKIT_KEYS=$KEY: $SECRET" -e NODE_IP=172.30.9.10 \
  -e LIVEKIT_RTC_USE_EXTERNAL_IP=false -e LIVEKIT_TURN_ENABLED=false \
  -e LIVEKIT_ROOM_MAX_PARTICIPANTS=2 \
  "$LK_IMAGE" --config /etc/livekit.yaml --bind 0.0.0.0 >/dev/null

echo "==> Building the client (dist/) and the test pages (e2e/out/)"
docker run --rm -v "$ROOT/videochat/client:/client" -w /client node:17 \
  sh -c "npm install --no-audit --no-fund >/dev/null && npm run production >/dev/null && npx webpack --config e2e/webpack.e2e.js >/dev/null"

# root: the test writes screenshots into the mounted folder
PUPPETEER=(docker run --rm --init --user root
  -e PUPPETEER_CACHE_DIR=/home/pptruser/.cache/puppeteer
  -e NODE_PATH=/home/pptruser/node_modules
  -v "$ROOT/videochat/client/e2e:/e2e"
  -v "$ROOT/videochat/client/dist:/dist:ro")
STATUS=0

echo "==> SFU client"
"${PUPPETEER[@]}" --network "$NET" \
  -e "LIVEKIT_URL=ws://$LK:7880" -e "LIVEKIT_API_KEY=$KEY" -e "LIVEKIT_API_SECRET=$SECRET" \
  ghcr.io/puppeteer/puppeteer:latest node /e2e/sfu-test.js || STATUS=1

echo "==> Tile layout"
"${PUPPETEER[@]}" ghcr.io/puppeteer/puppeteer:latest node /e2e/layout-test.js || STATUS=1

exit $STATUS
