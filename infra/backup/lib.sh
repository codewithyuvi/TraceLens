#!/bin/sh
# Settings and helpers shared by backup.sh and restore.sh

set -eu

need() {
    eval "value=\${$1:-}"
    if [ -z "$value" ]; then
        echo "[backup] $1 is not set" >&2
        exit 1
    fi
}

need DATABASE_URL
need CLICKHOUSE_URL
need CLICKHOUSE_PASSWORD
need BACKUP_S3_ENDPOINT
need BACKUP_S3_BUCKET
need BACKUP_S3_ACCESS_KEY_ID
need BACKUP_S3_SECRET_ACCESS_KEY

CLICKHOUSE_USER="${CLICKHOUSE_USER:-default}"
CLICKHOUSE_DATABASE="${CLICKHOUSE_DATABASE:-llm_obs}"
BACKUP_S3_PREFIX="${BACKUP_S3_PREFIX:-tracelens}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
BACKUP_S3_ENDPOINT="${BACKUP_S3_ENDPOINT%/}"

# pg_dump does not understand Prisma's "?schema=public"
PG_URL="${DATABASE_URL%%\?*}"

# rclone reads its storage settings from these, as the remote "store"
export RCLONE_CONFIG_STORE_TYPE=s3
export RCLONE_CONFIG_STORE_PROVIDER=Other
export RCLONE_CONFIG_STORE_ENDPOINT="$BACKUP_S3_ENDPOINT"
export RCLONE_CONFIG_STORE_REGION="${BACKUP_S3_REGION:-us-east-1}"
export RCLONE_CONFIG_STORE_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID"
export RCLONE_CONFIG_STORE_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY"
export RCLONE_CONFIG_STORE_FORCE_PATH_STYLE=true
export RCLONE_CONFIG_STORE_NO_CHECK_BUCKET=true

# Where the backups live, for rclone
STORE="store:$BACKUP_S3_BUCKET/$BACKUP_S3_PREFIX"

# The S3 address ClickHouse writes a backup to, or reads it from
clickhouse_s3() {
    echo "S3('$BACKUP_S3_ENDPOINT/$BACKUP_S3_BUCKET/$BACKUP_S3_PREFIX/$1/clickhouse/', '$BACKUP_S3_ACCESS_KEY_ID', '$BACKUP_S3_SECRET_ACCESS_KEY')"
}

# Runs a ClickHouse query and prints the answer; stops the script if ClickHouse refuses it
clickhouse() {
    curl --silent --show-error --fail-with-body \
        --user "$CLICKHOUSE_USER:$CLICKHOUSE_PASSWORD" \
        --data-binary "$1" "${CLICKHOUSE_URL%/}/"
}

# Backups are folders named by the time they started, such as 20261228T030000Z, so sorting
# the names sorts them by age. Only folders with a COMPLETE file hold a whole backup.
complete_backups() {
    rclone lsf --dirs-only "$STORE/" 2>/dev/null | sed 's#/$##' | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort |
        while read -r name; do
            if [ -n "$(rclone lsf "$STORE/$name/COMPLETE" 2>/dev/null || true)" ]; then
                echo "$name"
            fi
        done
}

log() {
    echo "[backup] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"
}
