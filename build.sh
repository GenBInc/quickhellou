#!/usr/bin/env bash
# Build Quick Hellou: the JS/CSS bundles and the server Docker images.
# Settings come from prod.env (see scripts/common.sh).
#
# Usage:
#   ./build.sh                 bundles + images
#   ./build.sh --no-client     images only (skip the JS/CSS bundles)
#   ./build.sh --no-images     bundles only
#
# The bundles are built inside the project's node containers, so the host
# needs Docker only, no Node.js.

set -euo pipefail
source "$(dirname "$0")/scripts/common.sh"

BUILD_CLIENT=1
BUILD_IMAGES=1
for arg in "$@"; do
  case "$arg" in
    --no-client) BUILD_CLIENT="" ;;
    --no-images) BUILD_IMAGES="" ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) die "unknown option: $arg" ;;
  esac
done

require_env_file
STACK="$(envval QH_STACK)"; STACK="${STACK:-all}"

# Runs `npm install` and an npm script in a client container. The client
# folder is mounted into the container, so dist/ lands on the host.
build_bundle() {
  local service="$1" npm_script="$2"
  step "Building $service bundles (npm run $npm_script)"
  compose build "$service"
  # A leftover container of this service (e.g. an old `npm run watch`) holds
  # its fixed network address, and the build container below would fail with
  # "Address already in use". It only builds bundles: safe to remove.
  compose rm -sf "$service" >/dev/null 2>&1 || true
  # NODE_ENV stays unset: webpack and the loaders are devDependencies.
  compose run --rm --no-deps "$service" \
    sh -c "npm install --no-audit --no-fund && npm run $npm_script"
}

if [ -n "$BUILD_CLIENT" ]; then
  # On-demand chunks (js/chunks/<name>.<hash>.js) get a new name when they
  # change: drop the old ones instead of collecting them.
  rm -rf videochat/client/dist/js/chunks videochat/pyserver/static/js/chunks
  build_bundle videochat_client production
  # The videochat server serves its own copy of the bundles.
  step "Copying videochat bundles to videochat/pyserver/static"
  for dir in js css; do
    [ -d "videochat/client/dist/$dir" ] || die "videochat/client/dist/$dir is missing after the build"
    mkdir -p "videochat/pyserver/static/$dir"
    cp -R "videochat/client/dist/$dir/." "videochat/pyserver/static/$dir/"
  done
  # Background blur runtime (WebAssembly), served from here instead of a CDN.
  MEDIAPIPE_WASM=videochat/client/node_modules/@mediapipe/tasks-vision/wasm
  [ -d "$MEDIAPIPE_WASM" ] || die "$MEDIAPIPE_WASM is missing after the build"
  rm -rf videochat/pyserver/static/mediapipe/wasm
  mkdir -p videochat/pyserver/static/mediapipe/wasm
  cp "$MEDIAPIPE_WASM"/vision_wasm_internal.* "$MEDIAPIPE_WASM"/vision_wasm_nosimd_internal.* \
    videochat/pyserver/static/mediapipe/wasm/

  if [ "$STACK" = "all" ]; then
    # console/client/dist is mounted into console_pyserver, nothing to copy.
    build_bundle console_client build
  fi
fi

if [ -n "$BUILD_IMAGES" ]; then
  # shellcheck disable=SC2046
  step "Building server images: $(server_services)"
  # shellcheck disable=SC2046
  compose build --pull $(server_services)
fi

step "Build finished"
