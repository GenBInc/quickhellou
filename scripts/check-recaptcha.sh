#!/usr/bin/env bash
# Shows which reCAPTCHA key is used at every step, from prod.env to the live
# page, and asks Google whether it is a v3 key for our domains (docs/recaptcha.md).
# deploy.sh runs it at the end; it changes nothing.
#
# Usage:
#   scripts/check-recaptcha.sh
#
# The site key is public and printed; the secret key never is.
# Exit status: 0 fine or reCAPTCHA off, 1 a problem was found.

set -u
source "$(dirname "$0")/common.sh"
require_env_file

GOOGLE=https://www.google.com/recaptcha
PROBLEMS=0
row() { printf '  %-28s %s\n' "$1" "$2"; }
problem() { printf '  \033[31mPROBLEM\033[0m %s\n' "$*"; PROBLEMS=$((PROBLEMS + 1)); }
count() { grep -cE "^[[:space:]]*$1[[:space:]]*=" "$ENV_FILE"; }

step "reCAPTCHA"
KEY="$(envval RECAPTCHA_SITE_KEY)"
SECRET="$(envval RECAPTCHA_SECRET_KEY)"
row "$ENV_FILE" "${KEY:-(no site key)}"
row "secret key" "$([ -n "$SECRET" ] && echo "set (${#SECRET} characters)" || echo "(not set)")"

for name in RECAPTCHA_SITE_KEY RECAPTCHA_SECRET_KEY; do
  [ "$(count $name)" -le 1 ] || problem "$name is in $ENV_FILE $(count $name) times; keep one line"
  # docker compose prefers the shell's variables to the env file.
  if [ -n "${!name+x}" ] && [ "${!name}" != "$(envval $name)" ]; then
    problem "$name is also set in this shell, to another value, which wins over $ENV_FILE: unset $name"
  fi
done

# What compose passes on, and what the running apps really have.
CONFIG="$(compose config 2>/dev/null)" || problem "docker compose can't read its configuration with $ENV_FILE"
while read -r value; do
  row "docker compose" "${value:-(empty)}"
  [ "$value" = "$KEY" ] || problem "docker compose doesn't use the site key of $ENV_FILE"
done < <(sed -n 's/^ *RECAPTCHA_SITE_KEY: *//p' <<<"$CONFIG" | tr -d "\"'" | sort -u)

for app in videochat_pyserver console_pyserver; do
  docker inspect "$app" >/dev/null 2>&1 || continue
  app_env="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$app")"
  value="$(sed -n 's/^RECAPTCHA_SITE_KEY=//p' <<<"$app_env")"
  row "$app" "${value:-(empty)}"
  if [ "$value" != "$KEY" ] || [ "$(sed -n 's/^RECAPTCHA_SECRET_KEY=//p' <<<"$app_env")" != "$SECRET" ]; then
    problem "$app runs with other keys than $ENV_FILE; recreate it: ./deploy.sh --no-pull --no-client"
  fi
done

SITE="$(envval VIDEOCHAT_SITE_URL)"
SITE="${SITE:-https://$(envval VIDEOCHAT_APP_HOST)}"
# The apps may still be starting after a deploy: Apache answers 503 then.
if page="$(curl -fsS -m 20 --retry 6 --retry-delay 3 "${SITE%/}/" 2>/dev/null)"; then
  value="$(sed -n 's/.*name="recaptcha-site-key" content="\([^"]*\)".*/\1/p' <<<"$page" | head -1)"
  row "${SITE%/}/" "${value:-(no key in the page)}"
  if [ -n "$SECRET" ] && [ "$value" != "$KEY" ]; then
    problem "the page shows another key than $ENV_FILE: is it served by these containers?"
  fi
else
  row "${SITE%/}/" "(could not be opened from here)"
fi

if [ -z "$KEY" ] || [ -z "$SECRET" ]; then
  [ -z "$KEY$SECRET" ] || problem "only one of the two keys is set"
  echo "  reCAPTCHA is off: it needs both keys in $ENV_FILE."
else
  # Google answers 400 for a v2 key. A made-up key gets a 200 here, so then ask
  # for the (invisible) token frame of each site: it holds a token only if the
  # key exists and allows the domain.
  status="$(curl -sS -m 20 -o /dev/null -w '%{http_code}' "$GOOGLE/api.js?render=$KEY" 2>/dev/null)"
  release="$(curl -sS -m 20 "$GOOGLE/api.js?render=explicit" 2>/dev/null | grep -oE 'releases/[^/]+' | head -1 | cut -d/ -f2)"
  if [ "$status" = 400 ]; then
    problem "Google refuses the site key (400): it is not a v3 key. Create a 'Score based (v3)' key"
  elif [ "$status" != 200 ] || [ -z "$release" ]; then
    row "Google, site key" "not checked (status $status)"
  else
    for host in $(printf '%s\n' "${SITE#*://}" "$(envval HELPDESK_APP_HOST)" | sed 's,[:/].*,,' | sort -u); do
      origin="$(printf 'https://%s:443' "$host" | base64 | tr -d '\n' | tr '=' '.')"
      frame="$(curl -fsS -m 20 "$GOOGLE/api2/anchor?ar=1&k=$KEY&co=$origin&hl=en&v=$release&size=invisible&cb=check" 2>/dev/null)"
      case "$frame" in
        *'id="recaptcha-token"'*) row "Google, $host" "accepted" ;;
        '')                       row "Google, $host" "not checked (no answer)" ;;
        *) problem "Google gives no token for $host: unknown site key, or the domain isn't listed for it" ;;
      esac
    done
  fi
  # Google doesn't tell a wrong secret from a wrong token, so it can't be
  # checked from here.
  echo "  The secret key can only be checked by sending a form: ./logs.sh shows 'accepted' or Google's reason."
fi

if [ "$PROBLEMS" -gt 0 ]; then
  printf '  \033[31m%s problem(s)\033[0m: protected forms may refuse everyone (docs/recaptcha.md)\n' "$PROBLEMS"
  exit 1
fi
echo "  No problems found."
