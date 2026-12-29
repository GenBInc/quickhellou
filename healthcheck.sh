#!/usr/bin/env bash
# Checks that Quick Hellou is up and alerts when it is not.
#
#   ./healthcheck.sh            check now: prints the problems, exit 1 if any
#
# Every 5 minutes from cron:
#   */5 * * * * cd /home/webapps/quickhellou && ./healthcheck.sh >/dev/null 2>&1
#
# Checks: the site and the console answer, every container of the stack
# runs, LiveKit answers (SFU calls), the certificate is valid for 14 more
# days, the disk is under 90 %, and the last backup (backup.sh) is at most
# two days old.
#
# Alerts (prod.env): HEALTH_WEBHOOK_URL gets a JSON POST, {"text": ...,
# "content": ...} (Slack, Discord, Mattermost and most chat webhooks read one
# of the two). It is sent when something breaks, every HEALTH_REPEAT_HOURS
# (default 6) while it stays broken, and once when everything is fine again.
# Without a webhook, cron's MAILTO mails the output of a failed run if the
# output is not thrown away.
#
# Other settings: HEALTH_URLS (space-separated, replaces the default URLs).
set -uo pipefail
source "$(dirname "$0")/scripts/common.sh"
require_env_file

PROBLEMS=()
problem() { PROBLEMS+=("$*"); printf '  \033[31mFAIL\033[0m %s\n' "$*"; }
ok() { printf '  \033[32mOK\033[0m   %s\n' "$*"; }

url_of() { # host[:port] -> https URL, default port dropped
  local host="${1%:443}"
  [ -n "$host" ] && echo "https://$host$2"
}

# --- Web pages ---------------------------------------------------------------
URLS="$(envval HEALTH_URLS)"
if [ -z "$URLS" ]; then
  URLS="$(url_of "$(envval VIDEOCHAT_APP_HOST)" /)"
  if [ "$(envval QH_STACK)" != "videochat" ]; then
    URLS="$URLS $(url_of "$(envval HELPDESK_APP_HOST)" /login/)"
  fi
fi
for url in $URLS; do
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$url" 2>/dev/null)"
  if [ "$code" = "200" ]; then ok "$url"; else problem "$url answers ${code:-nothing}"; fi
done

# --- Containers --------------------------------------------------------------
services="$(server_services 2>/dev/null)"
[ -n "${services// /}" ] || problem "could not list the stack's services (docker compose config fails)"
for service in $services; do
  id="$(compose ps -a -q "$service" 2>/dev/null | head -1)"
  if [ -n "$id" ] && [ "$(docker inspect -f '{{.State.Running}}' "$id" 2>/dev/null)" = "true" ]; then
    ok "service $service"
  else
    problem "service $service is not running"
  fi
done

# --- LiveKit -----------------------------------------------------------------
if [ "$(envval VIDEOCHAT_SFU | tr '[:upper:]' '[:lower:]')" = "true" ]; then
  if [ "$(curl -sS --max-time 5 http://127.0.0.1:7880/ 2>/dev/null)" = "OK" ]; then
    ok "LiveKit"
  else
    problem "LiveKit does not answer on 127.0.0.1:7880"
  fi
fi

# --- Certificate -------------------------------------------------------------
host="$(envval VIDEOCHAT_APP_HOST)"; host="${host%%:*}"
if [ -n "$host" ] && [ "$host" != "localhost" ] && command -v openssl >/dev/null; then
  end="$(echo | openssl s_client -servername "$host" -connect "$host:443" 2>/dev/null \
    | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
  if [ -z "$end" ]; then
    problem "no certificate from $host:443"
  else
    days=$(( ($(date -d "$end" +%s) - $(date +%s)) / 86400 ))
    if [ "$days" -ge 14 ]; then ok "certificate valid $days more days"; else problem "certificate of $host expires in $days days"; fi
  fi
fi

# --- Disk --------------------------------------------------------------------
used="$(df -P . | awk 'NR==2 {gsub("%", "", $5); print $5}')"
if [ "${used:-0}" -lt 90 ]; then ok "disk ${used}% used"; else problem "disk ${used}% full"; fi

# --- Backups -----------------------------------------------------------------
if [ "$(envval QH_STACK)" != "videochat" ]; then
  dir="$(envval BACKUP_DIR)"; dir="${dir:-./backups}"
  latest="$(ls -t "$dir"/console-db-*.sql.gz 2>/dev/null | head -1)"
  if [ -z "$latest" ]; then
    problem "no database backup in $dir (backup.sh, docs/backups.md)"
  elif [ -n "$(find "$latest" -mmin +2880)" ]; then
    problem "last database backup is older than two days: $latest"
  else
    ok "backup $(basename "$latest")"
  fi
fi

# --- Alert -------------------------------------------------------------------
STATE_FILE="${QH_HEALTH_STATE:-./temp/health.state}"
mkdir -p "$(dirname "$STATE_FILE")"
WEBHOOK="$(envval HEALTH_WEBHOOK_URL)"
REPEAT_HOURS="$(envval HEALTH_REPEAT_HOURS)"; REPEAT_HOURS="${REPEAT_HOURS:-6}"
previous="$(cat "$STATE_FILE" 2>/dev/null || echo 'ok 0')"
prev_state="${previous%% *}"; prev_time="${previous##* }"
now="$(date +%s)"
server="$(hostname)"

send() {
  [ -n "$WEBHOOK" ] || return 0
  local text="$1" json
  json="$(python3 -c 'import json,sys; t=sys.argv[1]; print(json.dumps({"text": t, "content": t}))' "$text" 2>/dev/null \
    || printf '{"text": "%s", "content": "%s"}' "${text//\"/\'}" "${text//\"/\'}")"
  curl -sS --max-time 10 -H 'Content-Type: application/json' -d "$json" "$WEBHOOK" >/dev/null \
    || echo "Could not send the alert to the webhook." >&2
}

if [ ${#PROBLEMS[@]} -eq 0 ]; then
  if [ "$prev_state" = "failing" ]; then
    send "Quick Hellou on $server is healthy again."
  fi
  echo "ok $now" > "$STATE_FILE"
  echo "All checks passed."
  exit 0
fi

message="Quick Hellou on $server has problems:"
for p in "${PROBLEMS[@]}"; do message="$message"$'\n'"- $p"; done
if [ "$prev_state" != "failing" ] || [ $((now - prev_time)) -ge $((REPEAT_HOURS * 3600)) ]; then
  send "$message"
  echo "failing $now" > "$STATE_FILE"
fi
echo "${#PROBLEMS[@]} problem(s)."
exit 1
