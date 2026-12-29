#!/usr/bin/env bash
# Translation files of the Django apps (docs/i18n.md), in Docker: no local
# gettext needed.
#
#   scripts/i18n.sh            update the .po files from the templates and code,
#                              then compile them (.mo)
#   scripts/i18n.sh compile    only compile the .po files
#
# The .po files (locale/<code>/LC_MESSAGES/django.po) are edited by hand or in
# a translation tool; both .po and .mo are committed, so the server needs
# no gettext.
set -eu
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE/.."
winpath() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }

LANGS="pl de es"
MODE="${1:-update}"

run() { # app dir, commands
  local dir="$1"; shift
  docker run --rm -v "$(winpath "$dir"):/app" -w /app python:3.11-slim-bookworm sh -c "
    apt-get update -qq >/dev/null && apt-get install -y -qq gettext >/dev/null &&
    pip install -q --root-user-action=ignore 'Django>=5.2,<5.3' >/dev/null && $*"
}

langs_args=""
for l in $LANGS; do langs_args="$langs_args -l $l"; done

catalogs() { # app dir, label, makemessages ignores
  local dir="$1" label="$2" ignores="$3"
  mkdir -p "$dir/locale"
  if [ "$MODE" = "update" ]; then
    run "$dir" "django-admin makemessages $langs_args --no-obsolete --no-location $ignores &&
      django-admin compilemessages $ignores"
  else
    run "$dir" "django-admin compilemessages $ignores"
  fi
  echo "$label: $(ls "$dir"/locale/*/LC_MESSAGES/django.mo | wc -l) catalogs compiled"
}

# The video chat: templates/ and videochat/ (static/ holds built bundles).
catalogs videochat/pyserver "video chat" "--ignore 'static/*' --ignore 'api/*'"
# The console: templates/ and the apps (static/ and media/ are not code).
catalogs console/pyserver console "--ignore 'static/*' --ignore 'media/*'"
