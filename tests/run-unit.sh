#!/usr/bin/env bash
# Django tests of both apps in Docker (no local Python needed).
#
#   tests/run-unit.sh            console (on PostgreSQL 14) and video chat
#   tests/run-unit.sh console    [manage.py test arguments]
#   tests/run-unit.sh videochat  [manage.py test arguments]
set -u
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE/.."
winpath() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
SETTINGS="$(winpath tests/settings)"

console() {
  local net=qh-unit-console
  docker rm -f qh-unit-db >/dev/null 2>&1; docker network rm $net >/dev/null 2>&1
  docker network create $net >/dev/null
  docker run -d --rm --name qh-unit-db --network $net -e POSTGRES_USER=qh -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=qh postgres:14-alpine >/dev/null
  docker build -q -t qh-unit-console console/pyserver >/dev/null || return 1
  for _ in $(seq 1 30); do docker exec qh-unit-db pg_isready -U qh >/dev/null 2>&1 && break; sleep 1; done; sleep 2
  docker run --rm --network $net \
    -e SECRET_KEY=test-only -e DJANGO_DEBUG=False -e 'DJANGO_ALLOWED_HOSTS=*' \
    -e POSTGRES_HOST=qh-unit-db -e POSTGRES_PORT=5432 -e POSTGRES_NAME=qh -e POSTGRES_USER=qh -e POSTGRES_PASSWORD=pw \
    -e EMAIL_HOST=localhost -e EMAIL_PORT=25 -e EMAIL_HOST_USER= -e EMAIL_HOST_PASSWORD= -e EMAIL_USE_SSL=False \
    -e ADMIN_EMAIL=admin@example.com -e HELPDESK_APP_HOST=localhost:8081 -e VIDEOCHAT_APP_HOST=localhost:8080 \
    -e WEB_SERVICE_URL=https://localhost:8080 -e RUN_SCHEDULER=0 \
    -v "$SETTINGS/console_test_settings.py:/pyserver/console_test_settings.py:ro" \
    qh-unit-console python manage.py test --settings=console_test_settings "$@"
  local status=$?
  docker rm -f qh-unit-db >/dev/null 2>&1; docker network rm $net >/dev/null 2>&1
  return $status
}

videochat() {
  docker build -q -t qh-unit-videochat videochat/pyserver >/dev/null || return 1
  docker run --rm -e 'DJANGO_ALLOWED_HOSTS=*' \
    -v "$SETTINGS/videochat_test_settings.py:/pyserver/videochat_test_settings.py:ro" \
    qh-unit-videochat sh -c 'pip install -q --root-user-action=ignore "fakeredis[lua]" && python manage.py test --settings=videochat_test_settings "$@"' sh "${@:-videochat}"
}

target="${1:-all}"; [ $# -gt 0 ] && shift
case "$target" in
  console) console "$@" ;;
  videochat) videochat "$@" ;;
  all) console; c=$?; videochat; v=$?; echo; echo "console: $([ $c -eq 0 ] && echo passed || echo FAILED)  videochat: $([ $v -eq 0 ] && echo passed || echo FAILED)"; [ $c -eq 0 ] && [ $v -eq 0 ] ;;
  *) echo "usage: $0 console|videochat|all [test args]" >&2; exit 2 ;;
esac
