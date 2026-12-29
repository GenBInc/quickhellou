#!/usr/bin/env bash
# Deploy the most recent sources: fetch from git, build, restart the services.
# Settings come from prod.env (see scripts/common.sh):
#
#   GIT_REPO_URL   repository to fetch from (default: the origin remote)
#   GIT_BRANCH     branch to deploy (default: main)
#   GIT_USERNAME   git user, with
#   GIT_TOKEN      a read-only access token; leave both empty for a public repo
#
# Usage:
#   ./deploy.sh                fetch + build + restart
#   ./deploy.sh --no-pull      build + restart the current checkout
#   ./deploy.sh --no-client    skip the JS/CSS bundles (passed to build.sh)
#
# The token is handed to git through a one-off credential helper, so it is
# never written to .git/config, the remote URL or the process list.
#
# prod.env is never replaced: it is backed up before the pull and restored
# afterwards, and a commit that tracks prod.env is refused. After the pull
# all tracked *.sh scripts are made executable.

set -euo pipefail
source "$(dirname "$0")/scripts/common.sh"

PULL=1
BUILD_ARGS=()
for arg in "$@"; do
  case "$arg" in
    --no-pull) PULL="" ;;
    --no-client) BUILD_ARGS+=("$arg") ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) die "unknown option: $arg" ;;
  esac
done

require_env_file

# One deploy at a time.
mkdir -p temp
exec 9>temp/deploy.lock
if command -v flock >/dev/null 2>&1; then
  flock -n 9 || die "another deploy is running"
fi

# Files the build regenerates. Those still tracked by git are reset before
# pulling (the bundles are no longer tracked, see .gitignore).
BUILD_OUTPUTS=(videochat/client/dist videochat/pyserver/static/js videochat/pyserver/static/css console/client/dist)

PREVIOUS="$(git rev-parse --short HEAD)"

# chmod +x below must not count as a local change, or the next deploy would
# refuse to pull (and git would refuse to update those files).
git config core.fileMode false

ENV_PATH="${ENV_FILE#./}"
ENV_BACKUP="temp/$(basename "$ENV_PATH").before-deploy"

# Puts prod.env back if git changed or removed it.
restore_env_file() {
  if [ -f "$ENV_BACKUP" ] && ! cmp -s "$ENV_BACKUP" "$ENV_PATH" 2>/dev/null; then
    cp -p "$ENV_BACKUP" "$ENV_PATH"
    echo "restored $ENV_PATH from $ENV_BACKUP"
  fi
}

make_scripts_executable() {
  git ls-files -z -- '*.sh' | xargs -0 -r chmod +x
}

if [ -n "$PULL" ]; then
  REPO_URL="$(envval GIT_REPO_URL)"
  REPO_URL="${REPO_URL:-$(git remote get-url origin)}"
  BRANCH="$(envval GIT_BRANCH)"
  BRANCH="${BRANCH:-main}"
  export QH_GIT_USERNAME QH_GIT_TOKEN
  QH_GIT_USERNAME="$(envval GIT_USERNAME)"
  QH_GIT_TOKEN="$(envval GIT_TOKEN)"

  step "Fetching $BRANCH from ${REPO_URL}"
  cp -p "$ENV_PATH" "$ENV_BACKUP"
  chmod 600 "$ENV_BACKUP"
  trap restore_env_file EXIT
  git ls-files -z -- "${BUILD_OUTPUTS[@]}" | xargs -0 -r git checkout -q -- 2>/dev/null || true
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    git status --short --untracked-files=no
    die "the checkout has local changes (above); commit or discard them first"
  fi

  if [ -n "$QH_GIT_TOKEN" ]; then
    # shellcheck disable=SC2016
    git -c credential.helper= \
        -c credential.helper='!f() { test "$1" = get || exit 0; echo "username=${QH_GIT_USERNAME:-x-access-token}"; echo "password=${QH_GIT_TOKEN}"; }; f' \
        fetch --quiet "$REPO_URL" "$BRANCH"
  else
    git fetch --quiet "$REPO_URL" "$BRANCH"
  fi
  unset QH_GIT_TOKEN

  if git cat-file -e "FETCH_HEAD:$ENV_PATH" 2>/dev/null; then
    die "the fetched commit tracks $ENV_PATH; remove it from git (it holds the production secrets) and deploy again"
  fi

  if [ "$(git rev-parse --abbrev-ref HEAD)" != "$BRANCH" ]; then
    git checkout -q "$BRANCH" 2>/dev/null || git checkout -q -b "$BRANCH" FETCH_HEAD
  fi
  git merge --ff-only --quiet FETCH_HEAD \
    || die "$BRANCH can't be fast-forwarded to the fetched commit (local commits on the server?)"
  restore_env_file
fi

make_scripts_executable

CURRENT="$(git rev-parse --short HEAD)"
step "Deploying $CURRENT (was $PREVIOUS)"
git log --oneline "$PREVIOUS..$CURRENT" | head -20 || true

# The Django apps' sources are bind-mounted: a gunicorn worker that restarts
# runs the pulled code, but the database is migrated only when a container
# starts. Migrate the running apps now, so a build that fails below doesn't
# leave new code on the old database schema.
for app in $(compose ps --services --status running 2>/dev/null | grep '_pyserver$' || true); do
  step "Migrating $app"
  compose exec -T "$app" python manage.py migrate --noinput \
    || echo "WARNING: migrating $app failed; it migrates again when it restarts" >&2
done

./build.sh ${BUILD_ARGS[@]+"${BUILD_ARGS[@]}"}

SERVICES="$(server_services)"
step "Restarting services: $SERVICES"
# shellcheck disable=SC2086
compose up -d $SERVICES
# The Django apps run from bind-mounted sources and hash their static files
# (collectstatic) when they start, but `compose up` recreates a container only
# when its image or settings changed: restart them, so a deploy that changed
# only templates, code or the JS/CSS bundles is served too.
APPS="$(compose config --services | grep '_pyserver$' | tr '\n' ' ')"
if [ -n "$APPS" ]; then
  # shellcheck disable=SC2086
  compose restart $APPS
fi
# Bundles are built by build.sh; a leftover `npm run watch` isn't needed.
# shellcheck disable=SC2046
compose stop $(client_services) >/dev/null 2>&1 || true

step "Status"
./logs.sh status

# A wrong key locks people out of the forms: say so, but the deploy is done.
bash scripts/check-recaptcha.sh || true

cat <<EOF

Deployed $CURRENT.
  Logs:      ./logs.sh -f            (or ./logs.sh errors)
  Rollback:  git checkout $PREVIOUS && ./deploy.sh --no-pull
EOF
