# Backups

TraceLens keeps two kinds of data:

- **Postgres:** accounts, projects, API keys, prompts, datasets and eval results.
- **ClickHouse:** traces and their steps.

The backup tool in `infra/backup` saves both to S3-compatible storage on a schedule, deletes old backups, and restores them. Keep the storage on a different provider or account from your server, so a lost server doesn't take its backups with it.

## Set it up

1. Make a bucket on any S3-compatible storage: AWS S3, Cloudflare R2, Backblaze B2, Wasabi, or a self-hosted one. Make an access key that can read, write, list and delete in that bucket.
2. Add these to `.env`:

   ```bash
   BACKUP_S3_ENDPOINT="https://s3.eu-west-1.amazonaws.com"   # Your storage's S3 address
   BACKUP_S3_REGION="eu-west-1"
   BACKUP_S3_BUCKET="my-tracelens-backups"
   BACKUP_S3_ACCESS_KEY_ID="..."
   BACKUP_S3_SECRET_ACCESS_KEY="..."
   ```

   Optional:

   | Setting | Default | What it does |
   |---|---|---|
   | `BACKUP_S3_PREFIX` | `tracelens` | Folder in the bucket |
   | `BACKUP_SCHEDULE` | `0 3 * * *` | When to back up, in cron format and UTC. The default is every day at 03:00. |
   | `BACKUP_KEEP_DAYS` | `14` | Backups older than this are deleted after each new backup |
   | `BACKUP_HEALTHCHECK_URL` | | A URL called after each backup, for a service such as healthchecks.io that warns you when the calls stop |

3. Start the backup service, and run one backup now to check the settings:

   ```bash
   docker compose --profile backup up -d
   docker compose run --rm backup backup
   ```

## What a backup holds

Each backup is a folder named by when it started, such as `tracelens/20261228T030000Z/`:

- `postgres.dump`: a `pg_dump` of the whole database. It reads one consistent snapshot while TraceLens keeps running.
- `clickhouse/`: a ClickHouse `BACKUP` of the `llm_obs` database, written by ClickHouse straight to the storage.
- `COMPLETE`: written last. A folder without it is an unfinished backup, and restores never use it.

After each backup, folders older than `BACKUP_KEEP_DAYS` are deleted. The newest backup is never old enough to go, so if backups stop working, the last good one stays.

Events still queued in Kafka are not in the backup. They are saved to ClickHouse within seconds, and Kafka keeps its own copies (see [kafka.md](kafka.md)).

## List and restore

```bash
docker compose run --rm backup list
```

A restore **replaces everything** in Postgres and ClickHouse, so stop the apps first:

```bash
# Stop the ingest API, worker and web app first
docker compose run --rm backup restore latest --yes
# Or a given backup:
docker compose run --rm backup restore 20261228T030000Z --yes
```

To restore onto a new server: set up TraceLens as usual, put the same `BACKUP_` settings in `.env`, start Postgres and ClickHouse with `docker compose up -d postgres clickhouse`, run the restore, then start the apps. `ENCRYPTION_KEY` must be the one the old server used, or the saved OpenAI and Gemini keys can't be read.

## Check it yourself

```bash
npm run backup:restore-test
```

The test starts its own Postgres and ClickHouse, plus SeaweedFS standing in for S3. It:

1. Fills the databases with sample accounts, prompts, 5,000 traces and 20,000 steps.
2. Backs them up, and checks that a backup older than 14 days is deleted.
3. Deletes the databases' disks and starts them empty, as on a new server.
4. Checks that a restore without `--yes` is refused, then restores.
5. Compares a count and a hash of every row of every table before and after.

It ends with:

```
PASSED: a backup restored into a fresh setup holds every row it held before.
```

It doesn't touch your normal databases, and removes everything it started when it ends.

## Good to know

- The S3 key and secret are passed to ClickHouse in the `BACKUP` query. ClickHouse hides them in its query log.
- The backup tool connects to Postgres as the `postgres` user and to ClickHouse as `CLICKHOUSE_USER` (`default`).
- Backups aren't encrypted by the tool. Use a private bucket, and turn on your storage's encryption at rest.
