#!/bin/sh
# Certbot deploy hook: runs after a certificate is renewed.
# Install: sudo install -m 755 apache-conf/letsencrypt-deploy-hook.sh \
#            /etc/letsencrypt/renewal-hooks/deploy/quickhellou.sh
#
# Apache and the containers read the cert straight from /etc/letsencrypt/live/
# (mounted read-only into the containers), but every one of them loads it only
# at startup, so each is reloaded or restarted here.
set -eu

LIVE=/etc/letsencrypt/live/qhellou.com

# Certbot sets RENEWED_LINEAGE; ignore other certificates on this host.
if [ -n "${RENEWED_LINEAGE:-}" ] && [ "$RENEWED_LINEAGE" != "$LIVE" ]; then
    exit 0
fi

apachectl configtest && systemctl reload apache2

# Restart only the containers that are running (console may not be).
for c in goserver videochat_pyserver console_pyserver; do
    if [ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null)" = "true" ]; then
        docker restart "$c" >/dev/null && echo "restarted $c"
    fi
done

# LiveKit: a restart drops every call, so it waits until no call is in
# progress (livekit/restart-when-idle.sh, run by cron). Without that script
# installed, restart now as before.
IDLE_RESTART=/usr/local/sbin/quickhellou-livekit-restart
if [ -x "$IDLE_RESTART" ]; then
    "$IDLE_RESTART" --mark
elif [ "$(docker inspect -f '{{.State.Running}}' livekit 2>/dev/null)" = "true" ]; then
    docker restart livekit >/dev/null && echo "restarted livekit"
fi
