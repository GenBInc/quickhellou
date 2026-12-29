#!/usr/bin/env bash
# End-to-end tests in headless Chrome against real servers in Docker.
#
#   tests/e2e/run.sh videochat [spec.js ...]   video chat + LiveKit + Redis
#   tests/e2e/run.sh console   [spec.js ...]   console + PostgreSQL + a shop page
#   tests/e2e/run.sh all
#
# Options (environment):
#   NO_BUILD=1   reuse the last client build (webpack takes a few minutes)
#   RECAPTCHA_SITE_KEY, RECAPTCHA_SECRET_KEY   turn reCAPTCHA on in both apps
#                (unset by default: the specs run without it)
#
# Needs only Docker (and bash: Git Bash on Windows). Screenshots go to
# tests/e2e/out/. A run fails (exit 1) when any check prints FAIL or a spec
# crashes. Containers and networks are removed afterwards.
set -u
export MSYS_NO_PATHCONV=1

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE/../.."
# Docker on Windows wants C:/... paths.
winpath() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
ROOT="$(winpath .)"
E2E="$ROOT/tests/e2e"
WORK="$HERE/.work"
mkdir -p "$HERE/out" "$WORK"
PUPPETEER_IMAGE="ghcr.io/puppeteer/puppeteer:latest"
NODE_IMAGE="node:22"
LIVEKIT_IMAGE="livekit/livekit-server:v1.14.1"

# Two runs of one suite would replace each other's containers.
busy() {
  if [ -n "$(docker ps -q -f "name=^$1\$")" ]; then
    echo "Another $2 run is in progress (container $1); wait for it to finish." >&2
    return 0
  fi
  return 1
}

# Runs specs in the puppeteer image on network $1; prints the output and
# returns 1 when a check failed.
run_specs() {
  local network="$1"; shift
  local log="$WORK/specs.log"
  docker run --rm --init --user root --network "$network" \
    -e PUPPETEER_CACHE_DIR=/home/pptruser/.cache/puppeteer -e NODE_PATH=/home/pptruser/node_modules \
    -v "$E2E:/specs:ro" -v "$E2E/out:/out" -v "$(winpath "$WORK"):/work" -w /home/pptruser \
    "$PUPPETEER_IMAGE" sh -c 'for j in "$@"; do echo "=== $j"; node "/specs/$j" || echo "CRASH $j exited with $?"; done' sh "$@" \
    2>&1 | tee "$log"
  ! grep -qE "^(FAIL|CRASH)" "$log"
}

videochat() {
  local specs=("$@")
  [ ${#specs[@]} -eq 0 ] && specs=(pages.js features.js chat.js share.js rejoin.js interruptions.js connection.js host.js language.js scheduler.js blur.js)
  specs=("${specs[@]/#/videochat/}")
  busy qh-e2e-vc-app "video chat" && return 1
  local net=qh-e2e-vc key=e2ekey secret="e2e-only-secret-$RANDOM$RANDOM-not-used-anywhere"
  cleanup() { docker rm -f qh-e2e-vc-app qh-e2e-vc-redis qh-e2e-vc-lk qh-e2e-vc-lkp >/dev/null 2>&1; docker network rm $net >/dev/null 2>&1; }
  cleanup

  if [ "${NO_BUILD:-}" != "1" ] || [ ! -d videochat/client/dist/js ]; then
    echo "Building the video chat client..."
    docker run --rm -v "$ROOT/videochat/client:/client" -w /client $NODE_IMAGE \
      sh -c "npm install --no-audit --no-fund >/dev/null && npx webpack --mode production" > "$WORK/build.log" 2>&1 \
      || { echo "FAIL the video chat build failed:"; grep -A8 "ERROR" "$WORK/build.log" | head -40; return 1; }
  fi
  # The served static files: the build plus the committed vendor files.
  local static="$WORK/vc-static"
  rm -rf "$static" && mkdir -p "$static/mediapipe/wasm"
  cp -R videochat/client/dist/js videochat/client/dist/css "$static/"
  cp videochat/pyserver/static/js/adapter-latest.js "$static/js/"
  cp -R videochat/pyserver/static/css/ext "$static/css/"
  cp videochat/pyserver/static/mediapipe/selfie_segmenter.tflite "$static/mediapipe/"
  cp videochat/client/node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_* "$static/mediapipe/wasm/"
  static="$(winpath "$static")"

  docker network create --subnet 172.31.19.0/24 $net >/dev/null
  docker run -d --rm --name qh-e2e-vc-lk --network $net --ip 172.31.19.10 \
    -v "$ROOT/livekit/livekit.yaml:/etc/livekit.yaml:ro" \
    -e "LIVEKIT_KEYS=$key: $secret" -e NODE_IP=172.31.19.10 \
    -e LIVEKIT_RTC_USE_EXTERNAL_IP=false -e LIVEKIT_TURN_ENABLED=false \
    $LIVEKIT_IMAGE --config /etc/livekit.yaml --bind 0.0.0.0 >/dev/null
  # TLS in front of LiveKit, as Apache does in production.
  docker run -d --rm --name qh-e2e-vc-lkp --network $net --network-alias livekit.test caddy:2-alpine \
    caddy reverse-proxy --from https://livekit.test:7443 --to 172.31.19.10:7880 --internal-certs >/dev/null
  docker run -d --rm --name qh-e2e-vc-redis --network $net redis:7-alpine redis-server --requirepass e2e-redis >/dev/null
  docker build -q -t qh-e2e-vc-app videochat/pyserver >/dev/null || { cleanup; return 1; }
  docker run -d --rm --name qh-e2e-vc-app --network $net --network-alias video.test \
    -e DJANGO_DEBUG=False -e "SECRET_KEY=e2e-$RANDOM$RANDOM$RANDOM-secret-key-for-tests-only" -e 'DJANGO_ALLOWED_HOSTS=*' \
    -e REDIS_HOST=qh-e2e-vc-redis -e REDIS_PORT=6379 -e REDIS_PASSWORD=e2e-redis \
    -e VIDEOCHAT_APP_HOST=video.test:8080 -e HELPDESK_APP_HOST=console.test:8081 \
    -e "RECAPTCHA_SITE_KEY=${RECAPTCHA_SITE_KEY:-}" -e "RECAPTCHA_SECRET_KEY=${RECAPTCHA_SECRET_KEY:-}" \
    -e COLLIDER_TLS=false -e WSTLS=false -e VIDEOCHAT_MAX_PARTICIPANTS=30 \
    -e VIDEOCHAT_SFU=True -e LIVEKIT_API_KEY=$key -e LIVEKIT_API_SECRET=$secret -e LIVEKIT_URL=wss://livekit.test:7443 \
    -e LIVEKIT_API_URL=http://172.31.19.10:7880 \
    -e EMAIL_HOST=localhost -e EMAIL_PORT=25 -e EMAIL_HOST_USER= -e EMAIL_HOST_PASSWORD= -e EMAIL_USE_SSL=False \
    -v "$static/js:/pyserver/static/js" -v "$static/css:/pyserver/static/css" -v "$static/mediapipe:/pyserver/static/mediapipe" \
    qh-e2e-vc-app sh -c "python manage.py collectstatic --noinput -v 0 && gunicorn --certfile ssl/localhost.crt --keyfile ssl/localhost.key --workers 2 --threads 4 qhv2.wsgi --bind 0.0.0.0:8080" >/dev/null
  for _ in $(seq 1 60); do docker logs qh-e2e-vc-app 2>&1 | grep -q "Listening at" && break; sleep 1; done; sleep 2

  run_specs $net "${specs[@]}"; local status=$?
  if [ $status -ne 0 ]; then
    echo "--- video chat log"; docker logs qh-e2e-vc-app 2>&1 | grep -iE "error|traceback|warn" | tail -30 | cut -c1-240
  fi
  cleanup
  return $status
}

console() {
  local specs=("$@")
  [ ${#specs[@]} -eq 0 ] && specs=(live-calls.js security-headers.js accounts-language.js)
  specs=("${specs[@]/#/console/}")
  busy qh-e2e-console console && return 1
  local net=qh-e2e-console
  cleanup() { docker rm -f qh-e2e-db qh-e2e-console qh-e2e-shop >/dev/null 2>&1; docker network rm $net >/dev/null 2>&1; }
  cleanup

  if [ "${NO_BUILD:-}" != "1" ] || [ ! -d console/client/dist ]; then
    echo "Building the console client..."
    docker run --rm -v "$ROOT/console/client:/client" -w /client $NODE_IMAGE \
      sh -c "npm install --no-audit --no-fund >/dev/null && npx webpack --mode production" > "$WORK/build.log" 2>&1 \
      || { echo "FAIL the console build failed:"; grep -A8 "ERROR" "$WORK/build.log" | head -40; return 1; }
  fi

  docker network create $net >/dev/null
  docker run -d --rm --name qh-e2e-db --network $net -e POSTGRES_USER=qh -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=qh postgres:14-alpine >/dev/null
  docker build -q -t qh-e2e-console console/pyserver >/dev/null || { cleanup; return 1; }
  for _ in $(seq 1 30); do docker exec qh-e2e-db pg_isready -U qh >/dev/null 2>&1 && break; sleep 1; done; sleep 2
  local env=(-e "SECRET_KEY=e2e-$RANDOM$RANDOM$RANDOM-secret-key-for-tests-only" -e DJANGO_DEBUG=False -e 'DJANGO_ALLOWED_HOSTS=*'
    -e POSTGRES_HOST=qh-e2e-db -e POSTGRES_PORT=5432 -e POSTGRES_NAME=qh -e POSTGRES_USER=qh -e POSTGRES_PASSWORD=pw
    -e EMAIL_HOST=localhost -e EMAIL_PORT=25 -e EMAIL_HOST_USER= -e EMAIL_HOST_PASSWORD= -e EMAIL_USE_SSL=False
    -e ADMIN_EMAIL=admin@example.com -e HELPDESK_APP_HOST=console.test:8081 -e VIDEOCHAT_APP_HOST=video.test:8080
    -e WEB_SERVICE_URL=https://video.test:8080 -e RUN_SCHEDULER=0 -e DJANGO_SETTINGS_MODULE=console.settings
    -e "RECAPTCHA_SITE_KEY=${RECAPTCHA_SITE_KEY:-}" -e "RECAPTCHA_SECRET_KEY=${RECAPTCHA_SECRET_KEY:-}")
  local vol=(-v "$ROOT/console/client/dist:/pyserver/bundles:ro" -v "$E2E/console:/specs:ro" -v "$(winpath "$WORK"):/work")
  docker run --rm --network $net "${env[@]}" "${vol[@]}" qh-e2e-console \
    sh -c "python manage.py migrate -v 0 && python manage.py shell < /specs/setup.py" || { cleanup; return 1; }
  docker run -d --rm --name qh-e2e-console --network $net --network-alias console.test "${env[@]}" "${vol[@]}" qh-e2e-console \
    sh -c "python manage.py collectstatic --noinput -v 0 && gunicorn --certfile ssl/localhost.crt --keyfile ssl/localhost.key --workers 2 --threads 4 console.wsgi --bind 0.0.0.0:8081" >/dev/null
  # A customer's site with the widget installed.
  mkdir -p "$WORK/shop"
  sed "s/UUID/$(cat "$WORK/uuid.txt")/" tests/e2e/console/shop.html.tpl > "$WORK/shop/index.html"
  docker run -d --rm --name qh-e2e-shop --network $net --network-alias shop.test -v "$(winpath "$WORK/shop"):/site:ro" -w /site \
    python:3.12-slim python -m http.server 80 >/dev/null
  for _ in $(seq 1 60); do docker logs qh-e2e-console 2>&1 | grep -q "Listening at" && break; sleep 1; done; sleep 2

  run_specs $net "${specs[@]}"; local status=$?
  if [ $status -ne 0 ]; then
    echo "--- console log"; docker logs qh-e2e-console 2>&1 | grep -iE "error|traceback|warn" | tail -30 | cut -c1-240
  fi
  cleanup
  return $status
}

target="${1:-all}"; [ $# -gt 0 ] && shift
case "$target" in
  videochat) videochat "$@" ;;
  console) console "$@" ;;
  all) console; c=$?; videochat; v=$?; echo; echo "console: $([ $c -eq 0 ] && echo passed || echo FAILED)  videochat: $([ $v -eq 0 ] && echo passed || echo FAILED)"; [ $c -eq 0 ] && [ $v -eq 0 ] ;;
  *) echo "usage: $0 videochat|console|all [spec.js ...]" >&2; exit 2 ;;
esac
