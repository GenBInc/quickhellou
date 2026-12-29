#!/usr/bin/env bash
# Backs up the console: its PostgreSQL database and the uploaded files
# (console/pyserver/media). The video chat keeps nothing that needs a backup
# (rooms live in Redis and LiveKit for the length of a call).
#
#   ./backup.sh                 one backup now
#   ./backup.sh --list          the backups there are
#
# Daily from cron (as the user that runs the stack):
#   15 3 * * * cd /home/webapps/quickhellou && ./backup.sh >> backups/backup.log 2>&1
#
# Settings in prod.env (all optional):
#   BACKUP_DIR           where to write, default ./backups (gitignored)
#   BACKUP_KEEP_DAYS     older backups are deleted, default 14
#   BACKUP_RSYNC_TARGET  user@host:/path - copied there after each backup,
#                        so a lost disk does not take the backups with it
#
# Restore: docs/backups.md.
set -euo pipefail
source "$(dirname "$0")/scripts/common.sh"
require_env_file

DIR="$(envval BACKUP_DIR || true)"; DIR="${DIR:-./backups}"
KEEP="$(envval BACKUP_KEEP_DAYS || true)"; KEEP="${KEEP:-14}"
TARGET="$(envval BACKUP_RSYNC_TARGET || true)"
DB_USER="$(envval POSTGRES_USER || true)"
DB_NAME="$(envval POSTGRES_NAME || true)"
STAMP="$(date -u +%Y%m%d-%H%M%S)"

mkdir -p "$DIR"
chmod 700 "$DIR"
# A failed run leaves no half-written file.
trap 'rm -f "$DIR"/*.part' EXIT

if [ "${1:-}" = "--list" ]; then
  ls -lh "$DIR" | grep -E 'console-(db|media)-' || echo "No backups in $DIR yet."
  exit 0
fi

[ -n "$DB_USER" ] && [ -n "$DB_NAME" ] || die "POSTGRES_USER and POSTGRES_NAME must be set in $ENV_FILE"
docker inspect -f '{{.State.Running}}' console_db 2>/dev/null | grep -q true || die "console_db is not running"

step "Database $DB_NAME"
DB_FILE="$DIR/console-db-$STAMP.sql.gz"
# Plain SQL, no owners: restores into any database and PostgreSQL version >= 14.
docker exec console_db pg_dump -U "$DB_USER" -d "$DB_NAME" --no-owner --no-privileges \
  | gzip -9 > "$DB_FILE.part"
gzip -t "$DB_FILE.part" || die "the database dump is damaged"
# A dump without the console's tables means pg_dump read the wrong database.
zcat "$DB_FILE.part" | grep -q "CREATE TABLE public.accounts_user" \
  || die "the dump has no console tables: is POSTGRES_NAME ($DB_NAME) right?"
mv "$DB_FILE.part" "$DB_FILE"
chmod 600 "$DB_FILE"
echo "  $DB_FILE ($(du -h "$DB_FILE" | cut -f1))"

step "Uploaded files"
MEDIA_FILE="$DIR/console-media-$STAMP.tar.gz"
if [ -d console/pyserver/media ]; then
  tar -cz -C console/pyserver media > "$MEDIA_FILE.part"
  mv "$MEDIA_FILE.part" "$MEDIA_FILE"
  chmod 600 "$MEDIA_FILE"
  echo "  $MEDIA_FILE ($(du -h "$MEDIA_FILE" | cut -f1))"
else
  echo "  none (console/pyserver/media does not exist)"
fi

step "Older than $KEEP days"
find "$DIR" -maxdepth 1 -type f \( -name 'console-db-*.sql.gz' -o -name 'console-media-*.tar.gz' \) \
  -mtime +"$KEEP" -print -delete | sed 's/^/  deleted /'

if [ -n "$TARGET" ]; then
  step "Copy to $TARGET"
  rsync -a --delete --include 'console-*' --exclude '*' "$DIR"/ "$TARGET"/
fi

echo "Backup done: $STAMP"
