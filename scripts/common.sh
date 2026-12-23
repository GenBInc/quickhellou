#!/usr/bin/env bash
# Shared helpers for build.sh, deploy.sh and logs.sh. Source it, don't run it.
#
# All scripts read their settings from prod.env (gitignored). Override the
# file with QH_ENV_FILE=/path/to/file, e.g. QH_ENV_FILE=./.env for a dev box.

QH_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$QH_ROOT" || exit 1

ENV_FILE="${QH_ENV_FILE:-./prod.env}"

die() { printf '\033[31mERROR\033[0m %s\n' "$*" >&2; exit 1; }
step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

require_env_file() {
  [ -f "$ENV_FILE" ] || die "$ENV_FILE not found. Create it from .env (cp .env prod.env) and set the production values."
}

# Value of KEY from the env file; accepts both KEY=value and KEY = 'value'.
envval() {
  grep -E "^[[:space:]]*$1[[:space:]]*=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- \
    | tr -d "'\"\r" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'
}

# docker compose v2 plugin, or the legacy docker-compose binary.
if docker compose version >/dev/null 2>&1; then
  DC="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  DC="docker-compose"
else
  DC=""
fi

# Compose files of the stack: QH_STACK=all (videochat + console, default) or videochat.
compose_files() {
  local stack
  stack="$(envval QH_STACK)"
  case "${stack:-all}" in
    all)       echo "-f docker-compose.yml -f videochat/docker-compose.yml -f console/docker-compose.yml" ;;
    videochat) echo "-f docker-compose.yml -f videochat/docker-compose.yml" ;;
    *)         die "QH_STACK must be 'all' or 'videochat', got '$stack'" ;;
  esac
}

# Optional services (compose profiles) switched on in the env file.
compose_profiles() {
  if [ "$(envval QH_SNI_ROUTER)" = "true" ]; then
    # The router sends TLS for this name to TURN: the website's own names
    # would take the site down.
    case "$(envval LIVEKIT_TURN_DOMAIN)" in
      turn.*) ;;
      *) die "QH_SNI_ROUTER=true needs LIVEKIT_TURN_DOMAIN=turn.<domain>, a name used for nothing else (docs/livekit.md)" ;;
    esac
    echo "--profile sni-router"
  fi
}

compose() {
  [ -n "$DC" ] || die "docker compose is not installed"
  local profiles
  profiles="$(compose_profiles)" || exit 1
  # shellcheck disable=SC2046,SC2086
  $DC $(compose_files) $profiles --env-file "$ENV_FILE" "$@"
}

# The *_client containers only build/watch the JS bundles.
client_services() {
  compose config --services | grep '_client$' | tr '\n' ' '
}

# Services that run in production: everything except the *_client
# containers. QH_SERVICES in the env file overrides the list.
server_services() {
  local custom
  custom="$(envval QH_SERVICES)"
  if [ -n "$custom" ]; then
    echo "$custom"
  else
    compose config --services | grep -v '_client$' | tr '\n' ' '
  fi
}
