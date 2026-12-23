#!/usr/bin/env bash
# Browser tests of the video call client, all in Docker:
#   ./videochat/client/e2e/run.sh      (from anywhere; exit 1 on failure)
#
# 1. SFU client (SfuCall) against livekit/livekit.yaml with a test key and a
#    room limit of 2: headless Chrome tabs with fake cameras go through join,
#    video, chat, screen sharing, adaptive quality, full room and hangup.
# 2. Tile layout (RemoteVideos + VideoGrid) with 1-30 people on desktop and
#    phone sizes; screenshots in e2e/out/*.png.
# 3. TURN over TLS on 443/tcp through the SNI router, next to Apache.
# 4. Mesh calls (VIDEOCHAT_SFU=False): ICE restart after a network outage and
#    reconnect of the collider websocket.
#
# Builds the client bundles first (like build.sh), which rewrites dist/.
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash on Windows: keep container paths as they are

cd "$(dirname "$0")/../../.."
ROOT="$(pwd -W 2>/dev/null || pwd)"   # Docker Desktop on Windows wants E:/...
NET=qh-e2e
NET_PUB=qh-e2e-pub
LK=qh-e2e-livekit
KEY=e2ekey
SECRET="e2e-only-$(date +%s)-secret-not-used-anywhere-else"
# Same image as the livekit service in videochat/docker-compose.yml.
LK_IMAGE=livekit/livekit-server:v1.14.1

cleanup() {
  docker rm -f "$LK-router" "$LK-apache" "$LK" qh-e2e-collider >/dev/null 2>&1 || true
  docker network rm "$NET" "$NET_PUB" >/dev/null 2>&1 || true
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

echo "==> TURN over TLS on 443 through the SNI router"
# LiveKit with TURN/TLS, the router (livekit/sni-router.cfg) and Apache with
# the real vhost (apache-conf/sni-router.conf + quickhellou-ssl.conf) share
# one network namespace, like the host network on the server. Its network
# uses public-range addresses: LiveKit's TURN does not relay to private ones,
# and on the server the SFU's address is public.
docker rm -f "$LK" >/dev/null
docker network create --subnet 11.30.9.0/24 "$NET_PUB" >/dev/null
CERTS="$ROOT/videochat/client/e2e/out/certs"
docker run --rm -v "$CERTS:/c" alpine:3 sh -c "apk add -q openssl >/dev/null && mkdir -p /c/live/qhellou.com && cd /c/live/qhellou.com && \
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=qhellou.com -keyout privkey.pem -out fullchain.pem \
    -addext subjectAltName=DNS:qhellou.com,DNS:turn.qhellou.com 2>/dev/null && chmod 644 *.pem"
docker run -d --rm --name "$LK" --network "$NET_PUB" --ip 11.30.9.10 \
  -v "$ROOT/livekit/livekit.yaml:/etc/livekit.yaml:ro" -v "$CERTS:/etc/letsencrypt:ro" \
  -e "LIVEKIT_KEYS=$KEY: $SECRET" -e NODE_IP=11.30.9.10 -e LIVEKIT_RTC_USE_EXTERNAL_IP=false \
  -e LIVEKIT_TURN_ENABLED=true -e LIVEKIT_TURN_DOMAIN=turn.qhellou.com -e LIVEKIT_TURN_UDP_PORT=0 \
  -e LIVEKIT_TURN_CERT_FILE=/etc/letsencrypt/live/qhellou.com/fullchain.pem \
  -e LIVEKIT_TURN_KEY_FILE=/etc/letsencrypt/live/qhellou.com/privkey.pem \
  "$LK_IMAGE" --config /etc/livekit.yaml --bind 0.0.0.0 >/dev/null
docker run -d --rm --name "$LK-apache" --network "container:$LK" \
  -v "$ROOT/apache-conf:/conf:ro" -v "$CERTS:/etc/letsencrypt:ro" \
  -v "$ROOT/videochat/client/e2e/sni/httpd.conf:/usr/local/apache2/conf/httpd.conf:ro" \
  httpd:2.4 >/dev/null
docker run -d --rm --name "$LK-router" --network "container:$LK" --user root \
  -e TURN_DOMAIN=turn.qhellou.com -v "$ROOT/livekit/sni-router.cfg:/usr/local/etc/haproxy/haproxy.cfg:ro" \
  haproxy:3.2-alpine >/dev/null
sleep 3
"${PUPPETEER[@]}" --network "$NET_PUB" --ip 11.30.9.20 \
  --add-host qhellou.com:11.30.9.10 --add-host turn.qhellou.com:11.30.9.10 \
  -e "LIVEKIT_URL=ws://$LK:7880" -e "LIVEKIT_API_KEY=$KEY" -e "LIVEKIT_API_SECRET=$SECRET" \
  ghcr.io/puppeteer/puppeteer:latest node /e2e/turn-tls-test.js || STATUS=1
# Apache logged the browser's address, not the router's 127.0.0.1.
if docker exec "$LK-apache" cat /tmp/quickhellou-ssl-access.log 2>/dev/null | grep -q '^11\.30\.9\.20 qhellou.com "GET /rtc/validate'; then
  echo "PASS Apache sees the client address through the router (PROXY protocol)"
else
  echo "FAIL Apache sees the client address through the router (PROXY protocol)"
  docker exec "$LK-apache" cat /tmp/quickhellou-ssl-access.log 2>/dev/null || true
  docker logs "$LK-apache" 2>&1 | tail -5
  STATUS=1
fi

echo "==> Mesh calls: ICE restart and signalling reconnect"
# The real collider (goserver/Dockerfile) with client tokens on; the browser
# container may change its own firewall (NET_ADMIN) to cut the network.
COLLIDER=qh-e2e-collider
COLLIDER_SECRET="e2e-only-$(date +%s)-collider-secret"
docker build -q -t qh-e2e-collider "$ROOT/goserver" >/dev/null
docker run -d --rm --name "$COLLIDER" --network "$NET" \
  -e COLLIDER_TLS=false -e COLLIDER_SERVER_PORT=8099 -e "COLLIDER_SECRET=$COLLIDER_SECRET" \
  qh-e2e-collider >/dev/null
"${PUPPETEER[@]}" --network "$NET" --cap-add NET_ADMIN \
  -e "COLLIDER_WS=ws://$COLLIDER:8099/ws" -e "COLLIDER_SECRET=$COLLIDER_SECRET" \
  ghcr.io/puppeteer/puppeteer:latest sh -c \
  "apt-get update -qq >/dev/null && apt-get install -y -qq iptables >/dev/null 2>&1 && node /e2e/mesh-test.js" || STATUS=1

exit $STATUS
