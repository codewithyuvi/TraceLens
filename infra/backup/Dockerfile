# Backs up and restores TraceLens's Postgres and ClickHouse to S3-compatible storage.
# The Postgres image brings pg_dump and pg_restore of the server's version; rclone talks to the
# storage and curl to ClickHouse, which writes its own backup straight to the storage.
FROM postgres:16-alpine

# rclone takes its settings from the environment; an empty file stops it asking for one
RUN apk add --no-cache rclone curl \
    && mkdir -p /root/.config/rclone && touch /root/.config/rclone/rclone.conf

COPY backup.sh restore.sh entrypoint.sh lib.sh /usr/local/bin/tracelens-backup/
# Files checked out on Windows can have CRLF line endings, which sh cannot run
RUN sed -i 's/\r$//' /usr/local/bin/tracelens-backup/*.sh && chmod +x /usr/local/bin/tracelens-backup/*.sh

ENTRYPOINT ["/usr/local/bin/tracelens-backup/entrypoint.sh"]
CMD ["schedule"]
