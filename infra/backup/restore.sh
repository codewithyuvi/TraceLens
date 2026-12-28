#!/bin/sh
# Restores a backup into Postgres and ClickHouse, replacing what they hold.
#   restore.sh latest --yes
#   restore.sh 20261228T030000Z --yes
# See docs/backups.md.

. /usr/local/bin/tracelens-backup/lib.sh

NAME="${1:-}"
CONFIRM="${2:-}"

if [ -z "$NAME" ]; then
    echo "Which backup? Use \"latest\" or one of these:" >&2
    complete_backups >&2
    exit 1
fi
if [ "$CONFIRM" != "--yes" ]; then
    echo "Restoring replaces everything in Postgres and ClickHouse. Add --yes to go ahead." >&2
    exit 1
fi

if [ "$NAME" = "latest" ]; then
    NAME="$(complete_backups | tail -n 1)"
    if [ -z "$NAME" ]; then
        echo "There is no complete backup in $BACKUP_S3_BUCKET/$BACKUP_S3_PREFIX" >&2
        exit 1
    fi
fi
if [ -z "$(rclone lsf "$STORE/$NAME/COMPLETE" 2>/dev/null || true)" ]; then
    echo "Backup $NAME is missing or unfinished" >&2
    exit 1
fi

log "Restoring backup $NAME"

# Postgres: drop each table the backup has and create it again from the backup
rclone copyto "$STORE/$NAME/postgres.dump" /tmp/postgres.dump
pg_restore --clean --if-exists --no-owner --exit-on-error --single-transaction --dbname="$PG_URL" /tmp/postgres.dump
rm -f /tmp/postgres.dump
log "Postgres restored"

# ClickHouse: the database is replaced as a whole, since a fresh install already made empty tables
clickhouse "DROP DATABASE IF EXISTS $CLICKHOUSE_DATABASE SYNC" >/dev/null
clickhouse "RESTORE DATABASE $CLICKHOUSE_DATABASE FROM $(clickhouse_s3 "$NAME")" >/dev/null
log "ClickHouse restored"

log "Backup $NAME restored. Start the ingest API, worker and web app again."
