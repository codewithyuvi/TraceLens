# Deploy TraceLens on one server

`docker-compose.prod.yml` runs all of TraceLens on one server: Postgres, ClickHouse, Kafka and Redis, the ingest API, the worker and the web app. Each app is built into a small image from its Dockerfile in `apps/`.

## What you need

- A Linux server with Docker and Docker Compose v2 (`docker compose version`).
- At least 4 GB of memory and 2 CPUs. ClickHouse and Kafka use most of it, and building the web app needs about 2 GB.
- At least 10 GB of free disk. Building the images takes about 5 GB, and your data grows from there.
- Ports 3000 (web app) and 4000 (ingest API) open, or HTTPS in front of them (see [HTTPS](#https)).

## Start it

1. Get the code:

   ```bash
   git clone https://github.com/codewithyuvi/TraceLens.git
   cd TraceLens
   ```

2. Create `.env` and set these:

   ```bash
   cp .env.example .env
   ```

   | Setting | What to put |
   |---|---|
   | `POSTGRES_PASSWORD` | A long random password: `openssl rand -hex 16` |
   | `CLICKHOUSE_PASSWORD` | Another one: `openssl rand -hex 16` |
   | `ENCRYPTION_KEY` | 64 hex characters: `openssl rand -hex 32` |
   | `APP_URL` | The address people open TraceLens at, for example `https://tracelens.example.com`. Links in emails point here. |
   | `SMTP_URL`, `EMAIL_FROM` | Your email provider, so TraceLens can send invites and password resets. Without them, invite links are only printed. |

   Use letters and numbers in the passwords: they go inside a database address, where characters such as `@` and `/` break it. The apps refuse to start with a default or short password. The Compose file builds `DATABASE_URL` itself, so you can leave that line as it is.

3. Build and start everything:

   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   ```

   The first build takes a few minutes. Then the services start in order:

   1. Postgres, ClickHouse, Kafka and Redis.
   2. `migrate` creates the tables, then stops.
   3. The worker creates the Kafka topics, then the ingest API and the web app start.

4. Check that everything is healthy:

   ```bash
   docker compose -f docker-compose.prod.yml ps
   ```

   Every service shows `healthy`, except `migrate`, which shows `Exited (0)` because it has finished its job. If one isn't healthy, its logs say why:

   ```bash
   docker compose -f docker-compose.prod.yml logs worker
   ```

5. Make the first account. Sign-up is by invite only in production, so invite yourself:

   ```bash
   docker compose -f docker-compose.prod.yml exec web node apps/web/scripts/invite.js you@example.com
   ```

   Open the link it prints, choose a password, then create a project on the **API keys** page. To let people sign up without an invite, see [accounts.md](accounts.md).

6. Point your apps at the ingest API, for example `http://your-server:4000` (or its HTTPS address) as the SDK's `baseUrl`.

The databases, Kafka and Redis are reachable only from the other containers, not from outside the server. Their data is kept in Docker volumes, so it survives restarts and updates.

## HTTPS

In production, the web app marks its sign-in cookie as `Secure`, so browsers keep it only over HTTPS. Over a plain `http://your-server:3000` address you can't stay signed in. Put a reverse proxy with HTTPS, such as Caddy or nginx, in front of ports 3000 and 4000, and set `APP_URL` to the HTTPS address.

To try TraceLens before HTTPS is set up, open it through an SSH tunnel. Browsers treat `localhost` as secure:

```bash
ssh -L 3000:localhost:3000 you@your-server
```

Then open http://localhost:3000 on your own computer.

## Update TraceLens

```bash
git pull
docker compose -f docker-compose.prod.yml up -d --build
```

`migrate` runs again before the new apps start, and brings the tables up to date without losing data. See [migrations.md](migrations.md).

Each build leaves the old images and some build files behind. Once the new version runs, remove them to free disk space:

```bash
docker image prune -f
docker builder prune -f
```

## Other tasks

| Task | Command |
|---|---|
| Follow an app's logs | `docker compose -f docker-compose.prod.yml logs -f web` |
| Stop everything (data is kept) | `docker compose -f docker-compose.prod.yml down` |
| Invite someone | `docker compose -f docker-compose.prod.yml exec web node apps/web/scripts/invite.js them@example.com` |
| Re-encrypt saved keys after changing `ENCRYPTION_KEY` | `docker compose -f docker-compose.prod.yml exec web node apps/web/scripts/rotate-encryption-key.js` ([when](passwords.md#change-encryption_key)) |
| Scheduled backups | Set the `BACKUP_` settings, then `docker compose -f docker-compose.prod.yml --profile backup up -d`. See [backups.md](backups.md). |
| Use other ports | Set `TRACELENS_WEB_PORT` and `TRACELENS_INGEST_PORT` in `.env` |

## Check the setup

`npm run docker:smoke-test` builds the images and starts everything on throwaway containers with new random passwords, as on a fresh server. It then makes the first account with the invite command, sends a trace to the ingest API, and waits for the web app to show it. At the end it removes the containers and their data. It needs Node.js and the packages installed (`npm install`).
