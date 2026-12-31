# Deploy TraceLens on one server

`docker-compose.prod.yml` runs all of TraceLens on one server: Postgres, ClickHouse, Kafka and Redis, the ingest API, the worker and the web app, with Caddy in front for HTTPS. Each app is built into a small image from its Dockerfile in `apps/`.

## What you need

- A Linux server with Docker and Docker Compose v2 (`docker compose version`).
- At least 4 GB of memory and 2 CPUs. ClickHouse and Kafka use most of it, and building the web app needs about 2 GB.
- At least 10 GB of free disk. Building the images takes about 5 GB, and your data grows from there.
- A domain name, such as `tracelens.example.com`, whose DNS points at the server (an `A` record with the server's IP address).
- Ports 80 and 443 open to the internet. Caddy needs them to get the HTTPS certificate.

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
   | `TRACELENS_DOMAIN` | Your domain, without `https://`: `tracelens.example.com` |
   | `APP_URL` | Leave it empty: it becomes `https://` and your domain. Links in emails point here. |
   | `POSTGRES_PASSWORD` | A long random password: `openssl rand -hex 16` |
   | `CLICKHOUSE_PASSWORD` | Another one: `openssl rand -hex 16` |
   | `ENCRYPTION_KEY` | 64 hex characters: `openssl rand -hex 32` |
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
   4. Caddy gets a certificate for your domain from Let's Encrypt and starts serving `https://` your domain.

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

6. Point your apps at TraceLens: the SDK's `baseUrl` is `https://` and your domain. The ingest API answers there under `/v1/`, beside the web app.

## What is reachable

- **From the internet:** only Caddy, on ports 80 and 443. Plain HTTP is sent to HTTPS, and browsers are told to keep using HTTPS for the domain (HSTS). `/v1/` goes to the ingest API, `/grafana/` to Grafana when monitoring is on, and everything else to the web app. The apps' numbers for Prometheus are not passed on.
- **Nothing else is published.** The databases, Kafka, Redis, the worker and the migrations sit on a private Docker network, with no way in from outside and no way out to the internet. The web app and the ingest API are on it too, and also on a second network Caddy uses. The web app needs that second network to call OpenAI and Gemini and to send email.
- **The sign-in cookie** is `Secure` and `HttpOnly`, so browsers send it only over HTTPS and page scripts can't read it.

The data is kept in Docker volumes, so it survives restarts and updates. Caddy's certificates are kept in the `caddy_data` volume and renewed on their own.

## If the certificate doesn't arrive

Caddy's logs say why:

```bash
docker compose -f docker-compose.prod.yml logs caddy
```

The usual causes are DNS that doesn't point at the server yet (it can take a while to spread), or ports 80 and 443 blocked by a firewall or the cloud provider's security rules. Caddy keeps retrying on its own, so once the cause is fixed, the certificate arrives without a restart.

To try TraceLens on your own computer, set `TRACELENS_DOMAIN=localhost`. Caddy then makes its own certificate, which your browser warns about the first time, because it doesn't know Caddy's certificate authority.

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
| Error tracking | Set `SENTRY_DSN` to your tracker's DSN, then `docker compose -f docker-compose.prod.yml up -d`. See [logs.md](logs.md). |
| Monitoring and alerts | Set `GRAFANA_ADMIN_PASSWORD` and `ALERT_EMAIL` or `ALERT_SLACK_WEBHOOK_URL`, then `docker compose -f docker-compose.prod.yml --profile monitoring up -d`. See [monitoring.md](monitoring.md). |
| List events the worker couldn't save | `docker compose -f docker-compose.prod.yml exec worker node dead-letters.js`, and with `replay` to send them back once the cause is fixed |

## Check the setup

`npm run docker:smoke-test` builds the images and starts everything on throwaway containers with new random passwords, as on a fresh server, with monitoring on. Caddy serves HTTPS for `localhost` with its own certificate, and the test trusts only that certificate, so it checks it as a browser would. The test then checks:

- plain HTTP is sent to HTTPS;
- only Caddy is reachable from outside, and the databases are on the private network;
- the sign-in cookie is `Secure`;
- the invite command makes the first account;
- a trace sent over HTTPS shows up in the web app;
- Prometheus counted the trace, and Grafana, at `/grafana/`, asks for a login and shows the dashboard;
- each request gets an id from Caddy, and the apps log JSON;
- with ClickHouse stopped, the web app's error and the worker's dead-lettered trace reach a stand-in error tracker, each with its request id;
- with the worker stopped, the `TraceLensWorkerDown` alert fires and reaches Alertmanager.

At the end it removes the containers and their data. It needs Node.js and the packages installed (`npm install`), and it runs in CI on every pull request.
