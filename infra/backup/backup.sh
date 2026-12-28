#!/bin/sh
# Backs up Postgres and ClickHouse into one folder on S3-compatible storage, then deletes
# backups older than BACKUP_KEEP_DAYS. See docs/backups.md.

. /usr/local/bin/tracelens-backup/lib.sh

NAME="$(date -u +%Y%m%dT%H%M%SZ)"
log "Starting backup $NAME to $BACKUP_S3_BUCKET/$BACKUP_S3_PREFIX/$NAME"

# Postgres: accounts, projects, keys, prompts, datasets and evals. pg_dump reads one consistent
# snapshot while the apps keep running. Written to a file first, so a failed dump is never
# uploaded as if it were whole.
pg_dump --format=custom --no-owner --dbname="$PG_URL" --file=/tmp/postgres.dump
rclone copyto /tmp/postgres.dump "$STORE/$NAME/postgres.dump"
log "Postgres saved ($(du -h /tmp/postgres.dump | cut -f1))"
rm -f /tmp/postgres.dump

# ClickHouse: traces and steps. ClickHouse writes the backup to the storage itself.
clickhouse "BACKUP DATABASE $CLICKHOUSE_DATABASE TO $(clickhouse_s3 "$NAME")" >/dev/null
log "ClickHouse saved"

# Marks the backup as whole. A restore uses only marked backups.
echo "$NAME" | rclone rcat "$STORE/$NAME/COMPLETE"
log "Backup $NAME is complete"

# Delete backups older than BACKUP_KEEP_DAYS, and unfinished ones older than that. The one just
# made is never old enough to go, so at least one backup always stays.
CUTOFF="$(date -u -d "@$(($(date +%s) - BACKUP_KEEP_DAYS * 86400))" +%Y%m%dT%H%M%SZ)"
rclone lsf --dirs-only "$STORE/" | sed 's#/$##' | grep -E '^[0-9]{8}T[0-9]{6}Z$' | while read -r old; do
    if [ "$old" \< "$CUTOFF" ]; then
        rclone purge "$STORE/$old"
        log "Deleted backup $old, older than $BACKUP_KEEP_DAYS days"
    fi
done

# Lets an outside monitor know a backup worked, so it can warn you when they stop
if [ -n "${BACKUP_HEALTHCHECK_URL:-}" ]; then
    curl --silent --show-error --fail --max-time 10 --retry 3 "$BACKUP_HEALTHCHECK_URL" >/dev/null || log "Could not reach BACKUP_HEALTHCHECK_URL"
fi
