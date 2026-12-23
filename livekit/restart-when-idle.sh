#!/bin/sh
# Restarts the livekit container after a certificate renewal, but only when
# no call is in progress (LiveKit loads its TURN/TLS certificate only at
# startup, and a restart drops every call).
#
#   restart-when-idle.sh --mark   the certbot deploy hook: note that a
#                                 restart is due, then try once
#   restart-when-idle.sh          cron, every 10 minutes: restart if one is
#                                 due and LiveKit has no rooms
#
# A room stays listed until 20 s after its last participant left
# (departure_timeout in livekit.yaml), so "no rooms" means nobody is in a
# call. If calls never stop, the restart is forced at night (03:00-04:59,
# server time) once it has been due for FORCE_AFTER_DAYS: certificates are
# renewed 30 days before they expire.
#
# Install (docs/livekit.md):
#   sudo install -m 755 livekit/restart-when-idle.sh /usr/local/sbin/quickhellou-livekit-restart
#   echo '*/10 * * * * root /usr/local/sbin/quickhellou-livekit-restart' | sudo tee /etc/cron.d/quickhellou-livekit-restart
set -eu

CONTAINER="${LIVEKIT_CONTAINER:-livekit}"
LIVEKIT_HTTP="${LIVEKIT_HTTP:-http://127.0.0.1:7880}"
STATE_DIR="${STATE_DIR:-/var/lib/quickhellou}"
PENDING="$STATE_DIR/livekit-restart-pending"
FORCE_AFTER_DAYS="${FORCE_AFTER_DAYS:-7}"
DRY_RUN="${DRY_RUN:-}"   # set: print instead of restarting (tests)

log() { echo "livekit-restart: $*"; logger -t livekit-restart "$*" 2>/dev/null || true; }

if [ "${1:-}" = "--mark" ]; then
    mkdir -p "$STATE_DIR"
    [ -f "$PENDING" ] || date +%s > "$PENDING"
    log "restart due (certificate renewed)"
fi

[ -f "$PENDING" ] || exit 0

restart() {
    if [ -n "$DRY_RUN" ]; then
        echo "DRY_RUN: docker restart $CONTAINER ($1)"
    else
        docker restart "$CONTAINER" >/dev/null
    fi
    rm -f "$PENDING"
    log "restarted $CONTAINER: $1"
}

running="$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || true)"
if [ -z "$DRY_RUN" ] && [ "$running" != "true" ]; then
    # Not running: it reads the new certificate when it starts.
    rm -f "$PENDING"
    log "$CONTAINER is not running, nothing to restart"
    exit 0
fi

# "key: secret" from the container (the same LIVEKIT_KEYS prod.env set).
keys="${LIVEKIT_KEYS:-$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$CONTAINER" 2>/dev/null | sed -n 's/^LIVEKIT_KEYS=//p' | head -n 1)}"
api_key="$(printf '%s' "$keys" | sed 's/:.*//; s/[[:space:]]//g')"
api_secret="$(printf '%s' "$keys" | sed 's/^[^:]*:[[:space:]]*//')"

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

# Rooms on the server, with a short-lived token that may only list them.
list_rooms() {
    [ -n "$api_key" ] && [ -n "$api_secret" ] || return 1
    now="$(date +%s)"
    header="$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)"
    claims="$(printf '{"iss":"%s","nbf":%s,"exp":%s,"video":{"roomList":true}}' \
        "$api_key" "$((now - 10))" "$((now + 60))" | b64url)"
    signature="$(printf '%s.%s' "$header" "$claims" \
        | openssl dgst -sha256 -hmac "$api_secret" -binary | b64url)"
    curl -fsS --max-time 10 -X POST \
        -H "Authorization: Bearer $header.$claims.$signature" \
        -H 'Content-Type: application/json' -d '{}' \
        "$LIVEKIT_HTTP/twirp/livekit.RoomService/ListRooms"
}

rooms="$(list_rooms 2>/dev/null || true)"
if printf '%s' "$rooms" | grep -q '"rooms":\[\]'; then
    restart "no calls in progress"
    exit 0
fi
if [ -z "$rooms" ]; then
    log "could not list rooms (keys or server); trying again later"
else
    log "calls in progress; trying again later"
fi

due_since="$(cat "$PENDING" 2>/dev/null || echo 0)"
case "$due_since" in ''|*[!0-9]*) due_since=0 ;; esac
hour="$(date +%H)"
if [ "$(( $(date +%s) - due_since ))" -ge "$((FORCE_AFTER_DAYS * 86400))" ] \
    && { [ "$hour" = "03" ] || [ "$hour" = "04" ]; }; then
    restart "due for more than $FORCE_AFTER_DAYS days, forced at night"
fi
