#!/bin/sh
# schedule         run a backup on BACKUP_SCHEDULE (cron format; default every day at 03:00 UTC)
# backup           run one backup now
# restore <name>   restore a backup ("latest" or a name from "list"); needs --yes
# list             list complete backups
set -eu

DIR=/usr/local/bin/tracelens-backup

case "${1:-schedule}" in
schedule)
    SCHEDULE="${BACKUP_SCHEDULE:-0 3 * * *}"
    # Check the settings now rather than at the first run
    sh -c ". $DIR/lib.sh"
    # Cron jobs start with an empty environment, so keep this one for them
    export -p >/run/backup-env
    chmod 600 /run/backup-env
    echo "$SCHEDULE . /run/backup-env && $DIR/backup.sh >/proc/1/fd/1 2>/proc/1/fd/2" >/etc/crontabs/root
    echo "[backup] Backing up on schedule \"$SCHEDULE\" (UTC), keeping ${BACKUP_KEEP_DAYS:-14} days"
    exec crond -f -l 8
    ;;
backup)
    exec "$DIR/backup.sh"
    ;;
restore)
    shift
    exec "$DIR/restore.sh" "$@"
    ;;
list)
    . "$DIR/lib.sh"
    complete_backups
    ;;
*)
    # Any other command, such as rclone, runs with the storage settings loaded
    . "$DIR/lib.sh"
    exec "$@"
    ;;
esac
