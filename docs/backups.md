# Backups and health checks

## Backups

`./backup.sh` saves the console's data:

- the PostgreSQL database (`console-db-<time>.sql.gz`, plain SQL), and
- the uploaded files, `console/pyserver/media` (`console-media-<time>.tar.gz`).

The video chat needs no backup: rooms live in Redis and LiveKit only while a
call lasts.

Backups go to `BACKUP_DIR` (default `./backups`, readable by the owner only)
and are deleted after `BACKUP_KEEP_DAYS` (default 14). A backup on the same
disk does not survive the disk: set `BACKUP_RSYNC_TARGET=user@host:/path` and
every backup is copied there with rsync (over SSH, with a key that needs no
password).

The script checks that the dump is complete and that it contains the
console's tables, and fails otherwise.

Run it daily from cron, as the user that runs the stack:

```
15 3 * * * cd /home/webapps/quickhellou && ./backup.sh >> backups/backup.log 2>&1
```

`./backup.sh --list` lists the backups.

### Restore

Stop the console, load the dump into an empty database, put the files back,
and start it again:

```bash
source scripts/common.sh
compose stop console_pyserver
docker exec -i console_db psql -U "$(envval POSTGRES_USER)" -d postgres \
  -c "DROP DATABASE \"$(envval POSTGRES_NAME)\"" -c "CREATE DATABASE \"$(envval POSTGRES_NAME)\""
gunzip -c backups/console-db-<time>.sql.gz \
  | docker exec -i console_db psql -U "$(envval POSTGRES_USER)" -d "$(envval POSTGRES_NAME)"
tar -xzf backups/console-media-<time>.tar.gz -C console/pyserver
compose start console_pyserver
```

Test a restore now and then, for example on a copy of the stack: a backup
that was never restored is only a hope.

## Health checks

`./healthcheck.sh` checks that:

- the site and the console's login page answer (`HEALTH_URLS` replaces the
  defaults, which come from `VIDEOCHAT_APP_HOST` and `HELPDESK_APP_HOST`);
- every service of the stack runs;
- LiveKit answers, when calls go through it (`VIDEOCHAT_SFU=True`);
- the site's certificate is valid for at least 14 more days;
- the disk is less than 90 % full;
- the last database backup is at most two days old.

It prints each check and exits with 1 when something is wrong. With
`HEALTH_WEBHOOK_URL` in `prod.env` it also posts an alert, as JSON with the
message in both `text` and `content` (Slack, Mattermost and Discord webhooks
each read one of them; ntfy and similar services take the JSON as it is).
An alert goes out when a problem starts, again every `HEALTH_REPEAT_HOURS`
(default 6) while it lasts, and once more when everything is fine again.

Every 5 minutes from cron:

```
*/5 * * * * cd /home/webapps/quickhellou && ./healthcheck.sh >/dev/null 2>&1
```

Without a webhook, drop `>/dev/null 2>&1` and set `MAILTO=` in the crontab:
cron mails the output of every run that prints something, so make the line
`./healthcheck.sh > /tmp/qh-health.log 2>&1 || cat /tmp/qh-health.log` to get
mail only for failures.
