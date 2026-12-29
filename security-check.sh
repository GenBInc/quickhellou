#!/usr/bin/env bash
# Read-only security audit of the Quick Hellou production host.
# Changes nothing. Run as root from the repo root:  sudo ./security-check.sh
# See docs/server-hardening.md for how to fix each finding.

set -u
cd "$(dirname "$0")"

ENV_FILE="./prod.env"
TURN_CONF="/etc/turnserver.conf"
FAILS=0; WARNS=0

pass() { printf '  \033[32mPASS\033[0m %s\n' "$*"; }
warn() { printf '  \033[33mWARN\033[0m %s\n' "$*"; WARNS=$((WARNS+1)); }
fail() { printf '  \033[31mFAIL\033[0m %s\n' "$*"; FAILS=$((FAILS+1)); }
info() { printf '       %s\n' "$*"; }
section() { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }
# Value of KEY from the env file; accepts both KEY=value and KEY = 'value'.
envval() { grep -E "^[[:space:]]*$1[[:space:]]*=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d "'\"\r" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'; }
# git as root in a repo owned by another user fails with "dubious ownership"; allow it read-only here.
gitq() { git -c safe.directory="$PWD" "$@"; }
# Containers of other projects on this host, as an extended regex, e.g.
#   KNOWN_CONTAINERS='verimedica-.*|self-hosted.*' sudo -E ./security-check.sh
KNOWN_CONTAINERS="${KNOWN_CONTAINERS:-}"

[ "$(id -u)" -eq 0 ] || echo "Note: not running as root - some checks will be incomplete."

# ---------------------------------------------------------------------------
section "Unexpected activity"
OUT=$(ss -tnp 2>/dev/null | awk 'NR>1' | grep -E ':(6379|16379|2375)\b' | grep -v -E '127\.0\.0\.1|192\.170\.|192\.180\.|172\.(1[6-9]|2[0-9]|3[01])\.' )
[ -z "$OUT" ] && pass "no outbound connections to Redis/Docker API ports" || { fail "unexpected outbound Redis/Docker API connections:"; echo "$OUT" | head -10 | sed 's/^/       /'; }

TOP=$(ps -eo pid,user,%cpu,comm --sort=-%cpu | awk 'NR>1 && $3>80' | head -5)
[ -z "$TOP" ] && pass "no process above 80% CPU" || { warn "high CPU processes (miner?):"; echo "$TOP" | sed 's/^/       /'; }

EXE=$(find /tmp /var/tmp /dev/shm -xdev -type f -perm -u+x 2>/dev/null | head -10)
[ -z "$EXE" ] && pass "no executables in /tmp, /var/tmp, /dev/shm" || { fail "executables in temp dirs:"; echo "$EXE" | sed 's/^/       /'; }

CRON=$(find /etc/cron* /var/spool/cron -type f -mtime -30 2>/dev/null)
[ -z "$CRON" ] && pass "no cron files changed in the last 30 days" || { warn "cron files changed in the last 30 days (verify each):"; echo "$CRON" | sed 's/^/       /'; }

for f in /root/.ssh/authorized_keys /home/*/.ssh/authorized_keys; do
  [ -f "$f" ] || continue
  n=$(grep -c -E '^(ssh-|ecdsa-|sk-)' "$f")
  info "$f: $n key(s) - verify each one is yours:"
  have ssh-keygen && ssh-keygen -lf "$f" 2>/dev/null | sed 's/^/         /'
done

# ---------------------------------------------------------------------------
section "Ports reachable from the internet"
PUB=$(ss -Htulnp 2>/dev/null | awk '{print $1, $5, $7}' | grep -v -E ' (127\.0\.0\.1|\[::1\]|::1):' )
info "listening on non-loopback addresses:"
echo "$PUB" | sed 's/^/         /'
REDIS_PORT=$(envval REDIS_PORT); PG_PORT=$(envval POSTGRES_PORT)
# The Django apps are served through Apache; their own ports stay on loopback.
VC_PORT=$(envval VIDEOCHAT_APP_PORT); HD_PORT=$(envval HELPDESK_APP_PORT)
# 7880: LiveKit signalling, reached through Apache (/rtc) only.
for p in ${REDIS_PORT:-6380} 6379 ${PG_PORT:-5435} 5432 5050 2375 ${VC_PORT:-8080} ${HD_PORT:-8081} 7880; do
  if echo "$PUB" | grep -qE ":$p\b"; then fail "port $p is reachable from outside (must be 127.0.0.1)"; fi
done
echo "$PUB" | grep -qE ":(${REDIS_PORT:-6380}|6379|${PG_PORT:-5435}|5432|5050|2375|${VC_PORT:-8080}|${HD_PORT:-8081}|7880)\b" || pass "Redis, Postgres, pgAdmin, Docker API, app and LiveKit signalling ports not exposed"

if have docker; then
  DPUB=$(docker ps --format '{{.Names}} {{.Ports}}' | tr ',' '\n' | grep -E '0\.0\.0\.0|:::' )
  info "Docker ports published on all interfaces:"
  echo "${DPUB:-none}" | sed 's/^/         /'
fi

# ---------------------------------------------------------------------------
section "Firewall"
if have ufw; then
  ufw status 2>/dev/null | grep -q "Status: active" && pass "ufw active" || fail "ufw not active"
else
  warn "ufw not installed (check iptables/nftables manually)"
fi
if have iptables; then
  iptables -S DOCKER-USER 2>/dev/null | grep -qE 'dports .*6379' && pass "DOCKER-USER blocks outbound Redis from containers" || warn "no DOCKER-USER egress rules (docs/server-hardening.md section 3)"
fi

# ---------------------------------------------------------------------------
section "SSH"
if have sshd; then
  SSHD=$(sshd -T 2>/dev/null)
  echo "$SSHD" | grep -qi '^passwordauthentication no' && pass "password login disabled" || fail "PasswordAuthentication is not 'no'"
  echo "$SSHD" | grep -qiE '^permitrootlogin (no|prohibit-password|without-password)' && pass "root password login disabled" || fail "PermitRootLogin allows passwords"
fi
systemctl is-active --quiet fail2ban 2>/dev/null && pass "fail2ban running" || warn "fail2ban not running"

# ---------------------------------------------------------------------------
section "Updates"
if [ -f /etc/apt/apt.conf.d/20auto-upgrades ] && grep -q 'Unattended-Upgrade "1"' /etc/apt/apt.conf.d/20auto-upgrades; then
  pass "unattended-upgrades enabled"
else
  warn "unattended-upgrades not enabled"
fi
[ -f /var/run/reboot-required ] && warn "reboot required (kernel/library updates pending)"

# ---------------------------------------------------------------------------
section "coturn ($TURN_CONF)"
if [ -f "$TURN_CONF" ]; then
  grep -qE '^\s*no-tcp-relay' "$TURN_CONF" && pass "no-tcp-relay" || fail "TCP relay enabled (TURN usable as TCP proxy)"
  grep -qE '^\s*denied-peer-ip=127\.0\.0\.0' "$TURN_CONF" && pass "loopback peers denied" || fail "TURN can relay to 127.0.0.1 (Redis/Postgres/pgAdmin)"
  grep -qE '^\s*denied-peer-ip=192\.170\.0\.0' "$TURN_CONF" && pass "Docker networks denied" || fail "TURN can relay into Docker networks 192.170/192.180"
  grep -qE '^\s*denied-peer-ip=::ffff:' "$TURN_CONF" && pass "IPv4-mapped IPv6 denied" || warn "IPv4-mapped IPv6 peers not denied"
  grep -qE '^\s*no-cli' "$TURN_CONF" && pass "no-cli" || warn "coturn CLI enabled"
else
  warn "$TURN_CONF not found (coturn not on this host?)"
fi

# ---------------------------------------------------------------------------
section "Application secrets ($ENV_FILE)"
if [ -f "$ENV_FILE" ]; then
  PERM=$(stat -c '%a' "$ENV_FILE")
  [ "${PERM: -1}" = "0" ] && pass "$ENV_FILE not world-readable ($PERM)" || warn "$ENV_FILE is world-readable ($PERM): chmod 600 $ENV_FILE"
  gitq check-ignore -q "$ENV_FILE" 2>/dev/null; rc=$?
  case $rc in
    0) pass "$ENV_FILE is git-ignored" ;;
    1) if grep -qx 'prod.env' .gitignore 2>/dev/null; then fail "$ENV_FILE is NOT git-ignored"
       else fail "$ENV_FILE is NOT git-ignored (.gitignore has no prod.env entry - git pull?)"; fi ;;
    *) warn "could not ask git whether $ENV_FILE is ignored (git error $rc)" ;;
  esac
  gitq ls-files --error-unmatch "$ENV_FILE" >/dev/null 2>&1 && fail "$ENV_FILE is tracked by git!"
  v=$(envval SECRET_KEY);      [ ${#v} -ge 40 ] && pass "SECRET_KEY length ${#v}" || fail "SECRET_KEY too short (${#v} chars)"
  v=$(envval REDIS_PASSWORD);  [ ${#v} -ge 20 ] && pass "REDIS_PASSWORD set" || fail "REDIS_PASSWORD missing/short"
  v=$(envval COLLIDER_SECRET); [ ${#v} -ge 32 ] && pass "COLLIDER_SECRET set" || warn "COLLIDER_SECRET missing/short (collider does not check client tokens)"
  v=$(envval LIVEKIT_API_SECRET)
  if echo "$v" | grep -q 'local-dev-only'; then fail "LIVEKIT_API_SECRET is the dev value from .env (docker run --rm livekit/livekit-server generate-keys)"
  elif [ ${#v} -ge 32 ]; then pass "LIVEKIT_API_SECRET length ${#v}"
  else fail "LIVEKIT_API_SECRET missing/short (${#v} chars, needs 32+)"; fi
  if [ "$(envval VIDEOCHAT_SFU | tr 'A-Z' 'a-z')" = "true" ]; then
    case "$(envval LIVEKIT_URL)" in wss://*) pass "LIVEKIT_URL uses wss://" ;; *) fail "LIVEKIT_URL must be wss://<domain> (got '$(envval LIVEKIT_URL)')" ;; esac
    [ "$(envval LIVEKIT_TURN_ENABLED | tr 'A-Z' 'a-z')" = "false" ] && warn "LIVEKIT_TURN_ENABLED=false: callers behind strict firewalls cannot connect"
    [ "$(envval LIVEKIT_USE_EXTERNAL_IP | tr 'A-Z' 'a-z')" = "false" ] && warn "LIVEKIT_USE_EXTERNAL_IP=false: browsers get LIVEKIT_NODE_IP=$(envval LIVEKIT_NODE_IP)"
  fi
  v=$(envval DJANGO_DEBUG | tr 'A-Z' 'a-z'); [ "$v" = "true" ] || [ "$v" = "1" ] && fail "DJANGO_DEBUG is on" || pass "DJANGO_DEBUG off"
  v=$(envval VIDEOCHAT_ALLOWED_HOSTS); [ -n "$v" ] && [ "$v" != "*" ] && pass "VIDEOCHAT_ALLOWED_HOSTS=$v" || warn "VIDEOCHAT_ALLOWED_HOSTS not set (accepts any Host header)"
  v=$(envval HELPDESK_ALLOWED_HOSTS);  [ -n "$v" ] && [ "$v" != "*" ] && pass "HELPDESK_ALLOWED_HOSTS=$v" || warn "HELPDESK_ALLOWED_HOSTS not set (accepts any Host header)"
  if [ -n "$(envval RECAPTCHA_SITE_KEY)" ] && [ -n "$(envval RECAPTCHA_SECRET_KEY)" ]; then pass "reCAPTCHA keys set (docs/recaptcha.md)"
  else warn "RECAPTCHA_SITE_KEY / RECAPTCHA_SECRET_KEY not both set: public forms have no bot check (docs/recaptcha.md)"; fi
else
  warn "$ENV_FILE not found - run from the repo root"
fi

# ---------------------------------------------------------------------------
section "Redis"
if have docker && docker ps --format '{{.Names}}' | grep -qx redis; then
  RP=$(envval REDIS_PORT)
  R=$(docker exec redis redis-cli -p "${RP:-6379}" ping 2>&1)
  echo "$R" | grep -q NOAUTH && pass "Redis requires a password" || fail "Redis answered without password: $R"
  R=$(docker exec redis redis-cli -p "${RP:-6379}" -a "$(envval REDIS_PASSWORD)" --no-auth-warning CONFIG GET dir 2>&1)
  echo "$R" | grep -qi "unknown command" && pass "CONFIG command disabled" || fail "CONFIG command available"
else
  warn "redis container not running"
fi

# ---------------------------------------------------------------------------
section "LiveKit"
if have docker && docker ps --format '{{.Names}}' | grep -qx livekit; then
  pass "livekit running"
  [ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' livekit)" = "host" ] && pass "livekit uses the host network" || warn "livekit not on the host network (UDP media through Docker NAT)"
  # The Apache proxy (/rtc) is the only way to the signalling port.
  ss -Htln 2>/dev/null | awk '{print $4}' | grep -qE '^(127\.0\.0\.1|\[::1\]):7880$' && pass "signalling on 127.0.0.1:7880" || warn "LiveKit signalling not on 127.0.0.1:7880"
  have ufw && for r in 7881/tcp 7882/udp 443/udp; do
    ufw status 2>/dev/null | grep -qE "^$r\b" || warn "ufw has no rule for $r (LiveKit media/TURN, docs/livekit.md)"
  done
  # Certificate renewals restart LiveKit only when no call is in progress.
  if [ -x /usr/local/sbin/quickhellou-livekit-restart ] && [ -f /etc/cron.d/quickhellou-livekit-restart ]; then
    pass "LiveKit restarts after certificate renewals wait for idle time"
  else
    warn "livekit/restart-when-idle.sh not installed: a certificate renewal restarts LiveKit during calls (docs/livekit.md)"
  fi
  [ -f /var/lib/quickhellou/livekit-restart-pending ] && info "LiveKit restart pending (renewed certificate, waiting for no calls)"
  # Browsers are never sent to the TURN/TLS listener; only the SNI router uses it.
  have ufw && ufw status 2>/dev/null | grep -qE '^5349/tcp\b' && warn "ufw allows 5349/tcp: not needed (docs/livekit.md), ufw delete allow 5349/tcp"
  if [ "$(envval QH_SNI_ROUTER)" = "true" ]; then
    docker ps --format '{{.Names}}' | grep -qx sni_router && pass "SNI router running (TURN over TLS on 443/tcp)" || fail "QH_SNI_ROUTER=true but sni_router is not running: HTTPS on 443 may be down"
    ss -Htln 2>/dev/null | awk '{print $4}' | grep -qE '^127\.0\.0\.1:8443$' && pass "Apache on 127.0.0.1:8443 behind the router" || warn "Apache not on 127.0.0.1:8443 (apache-conf/sni-router.conf)"
  fi
else
  info "livekit container not running (needed once VIDEOCHAT_SFU=True)"
fi

# ---------------------------------------------------------------------------
section "Containers"
if have docker; then
  for c in $(docker ps --format '{{.Names}}'); do
    u=$(docker inspect -f '{{.Config.User}}' "$c"); [ -z "$u" ] && u=root
    info "$c runs as: $u"
  done
  KNOWN='goserver|videochat_pyserver|redis|videochat_client|livekit|sni_router|console_pyserver|console_db|pgadmin4_qh|quickhellou[-_].*'
  [ -n "$KNOWN_CONTAINERS" ] && KNOWN="$KNOWN|$KNOWN_CONTAINERS"
  UNKNOWN=$(docker ps -a --format '{{.Names}}' | grep -v -E "^($KNOWN)$")
  [ -z "$UNKNOWN" ] && pass "no unknown containers" || { warn "containers not part of this project (verify, or list them in KNOWN_CONTAINERS):"; echo "$UNKNOWN" | sed 's/^/       /'; }
fi

printf '\n\033[1m%d failure(s), %d warning(s)\033[0m\n' "$FAILS" "$WARNS"
[ "$FAILS" -eq 0 ]
