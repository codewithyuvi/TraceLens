# TraceLens

[![npm](https://img.shields.io/npm/v/@yuvrajbansal30/tracelens?label=npm)](https://www.npmjs.com/package/@yuvrajbansal30/tracelens)
[![PyPI](https://img.shields.io/pypi/v/yuvrajbansal30-tracelens?label=PyPI)](https://pypi.org/project/yuvrajbansal30-tracelens/)
[![Tests](https://github.com/codewithyuvi/TraceLens/actions/workflows/tests.yml/badge.svg)](https://github.com/codewithyuvi/TraceLens/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

TraceLens records what your AI app does, so you can see every model call, what it cost, and where it went wrong. You can also keep your prompts in it and test them against a set of questions before you ship them.

It works like [Langfuse](https://langfuse.com): you add a small SDK to your app, and the traces show up in a dashboard.

## SDKs

| Language | Install | Package |
|---|---|---|
| JavaScript and TypeScript | `npm install @yuvrajbansal30/tracelens` | [@yuvrajbansal30/tracelens on npm](https://www.npmjs.com/package/@yuvrajbansal30/tracelens) |
| Python | `pip install yuvrajbansal30-tracelens` | [yuvrajbansal30-tracelens on PyPI](https://pypi.org/project/yuvrajbansal30-tracelens/) |
| Any other language | Any OpenTelemetry exporter | [OpenTelemetry setup](docs/opentelemetry.md) |

## What it does

- **Traces:** each request your app handles, with every step inside it: model calls, tool calls and searches, shown as a tree with their inputs, outputs, tokens, time and errors.
- **Automatic tracing:** wrap your OpenAI client once, and every chat call is recorded, streams included.
- **Finding traces:** search, and filter by project, status, user, session, tag and time.
- **Costs and overview:** the cost of every call and trace, with totals, average time and day-by-day charts of requests, cost and failures. You can set your own prices for any model.
- **Prompts:** save versions of a prompt, choose the live one, and have your app fetch it without a new deploy.
- **Evals:** run a prompt version against a dataset of questions and expected answers. An AI judge scores each answer, using your own OpenAI or Gemini key. Compare versions side by side, and add a rule for how each answer should be judged.
- **Data retention:** choose how long each project keeps its traces.
- **Any language:** SDKs for JavaScript and Python, and an OpenTelemetry endpoint for everything else.
- **Accounts:** email and password login, with a password reset by email and an email check after sign-up. In production only invited people can sign up, or people at email domains you allow. Each account sees only its own projects, and API keys are stored as hashes and can be revoked.

## How it works

```
your app + SDK ──> ingest API ──> Kafka ──> worker ──> ClickHouse ──> dashboard
                   (port 4000)                         (traces)      (port 3002)
                                                       Postgres
                                                       (accounts, projects, prompts, evals)
```

1. The SDK collects events in your app and sends them in batches to the **ingest API**. If the API can't be reached, it keeps them and tries again.
2. The ingest API checks the project's API key, its rate limits, and each event, removes secrets and personal data, and puts the events on **Kafka**. A request with a bad event gets a 400 naming the event and field, and none of its events are stored. It answers at once, so your app never waits for the database. Rate-limit counts are kept in **Redis**, so several ingest servers share one limit; if Redis is down, each server counts on its own and logs a warning.
3. The **worker** reads the events from Kafka and saves them in **ClickHouse**. An event it can't read or save goes to a dead-letter topic, and the rest are still saved. It also deletes traces older than each project's retention time, once an hour.
4. The **dashboard**, a Next.js app, reads traces from ClickHouse, and accounts, projects, prompts and evals from **Postgres**.

## Run it locally

You need Node.js 22 or later, and Docker.

1. Install the packages:

   ```bash
   npm install
   ```

2. Create your settings file, then open `.env` and fill it in:

   ```bash
   cp .env.example .env
   ```

   - Choose your own long random passwords. The one in `DATABASE_URL` must match `POSTGRES_PASSWORD`. In production the apps refuse to start with a default or short password; see [docs/passwords.md](docs/passwords.md), which also explains how to change them later.
   - Set `ENCRYPTION_KEY` to 64 random hex characters. Make one with:

     ```bash
     node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
     ```

3. Start Postgres, ClickHouse, Kafka, Redis and Mailpit, and create the database tables:

   ```bash
   npm run infra:up
   npm run db:generate
   npm run db:migrate
   ```

   `db:migrate` creates the tables, and later brings them up to date after you update TraceLens, keeping your data. See [docs/migrations.md](docs/migrations.md).

4. Start the three apps, each in its own terminal:

   ```bash
   npm run dev -w apps/ingest-api
   npm run dev -w apps/worker
   npm run dev -w apps/web
   ```

5. Open http://localhost:3002, sign up, and create a project on the **API keys** page. Copy the key: it is shown only once.

   Emails the app sends, such as the email check after sign-up and password resets, go to Mailpit on your computer, not to real inboxes. Read them at http://localhost:8025.

In development anyone can sign up. In production only invited people can, unless you change that: see [docs/accounts.md](docs/accounts.md), which also shows how to make the first account.

## Deploy

To run TraceLens on a server, one command builds the three apps and starts them in Docker with Postgres, ClickHouse, Kafka and Redis, behind Caddy for HTTPS:

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

Set your domain (`TRACELENS_DOMAIN`), the passwords and `ENCRYPTION_KEY` in `.env` first. Caddy gets the HTTPS certificate on its own, and only it can be reached from outside. [docs/deploy.md](docs/deploy.md) walks through it, including the first account and updates.

## Send your first trace

### JavaScript

```bash
npm install @yuvrajbansal30/tracelens
```

The SDK is [on npm](https://www.npmjs.com/package/@yuvrajbansal30/tracelens). Its code is in `packages/sdk`, and [its README](packages/sdk/README.md) lists every option. To use it inside this repository, build it once with `npm run build -w packages/sdk`.

Automatic tracing of OpenAI calls:

```js
import OpenAI from 'openai';
import { init, observeOpenAI } from '@yuvrajbansal30/tracelens';

const tracelens = init({ apiKey: process.env.TRACELENS_API_KEY, endpoint: 'http://localhost:4000' });
const ai = observeOpenAI(new OpenAI(), tracelens, { traceName: 'support-bot', userId: 'u1' });

const answer = await ai.chat.completions.create({
  model: 'gpt-4o-mini',
  messages: [{ role: 'user', content: 'What is Kafka?' }],
});

await tracelens.shutdown(); // In scripts: sends what is left before exiting
```

Your own traces and steps:

```js
const trace = tracelens.trace({ name: 'rag-chat', userId: 'u1', input: 'What is Kafka?' });

const search = trace.span({ name: 'vector-search', type: 'retrieval', input: 'Kafka' });
search.end({ output: ['doc1', 'doc2'] });

const gen = trace.generation({ name: 'answer', model: 'gpt-4o-mini', input: 'Summarize' });
gen.end({ output: 'Kafka is an event log.', usage: { promptTokens: 12, completionTokens: 8 } });

trace.end({ output: 'Kafka is an event log.' });
```

The live version of a saved prompt:

```js
const prompt = await tracelens.getPrompt('support-bot');
// prompt.template, prompt.model, prompt.version
```

`packages/sdk/test.js` and `packages/sdk/test-openai.js` are small working examples.

### Python

The Python SDK is [on PyPI](https://pypi.org/project/yuvrajbansal30-tracelens/), and needs no other packages. Its code is in `packages/sdk-python`, and [its README](packages/sdk-python/README.md) lists every option.

```bash
pip install yuvrajbansal30-tracelens
```

```python
from openai import OpenAI
from tracelens import TraceLens, observe_openai

tracelens = TraceLens(api_key="tl_...", endpoint="http://localhost:4000")
ai = observe_openai(OpenAI(), tracelens)
```

### Any other language: OpenTelemetry

Point an OpenTelemetry exporter at `http://localhost:4000/v1/otel` with your API key. Traces from OpenInference, OpenLLMetry, the Vercel AI SDK and the standard `gen_ai` attributes are understood. See [docs/opentelemetry.md](docs/opentelemetry.md).

## Evals in CI

`scripts/ci-eval.mjs` runs an eval and fails if the average score is below `MIN_SCORE` (0.7 by default). `.github/workflows/llm-eval.yml` runs it on pull requests. It needs a TraceLens server that GitHub can reach, and these repository secrets: `TRACELENS_URL`, `TRACELENS_API_KEY`, `PROJECT_ID`, `DATASET_ID` and `PROMPT_VERSION_ID`.

## Tests

```bash
npm test -w apps/ingest-api                # ingest API
npm test -w apps/worker                    # worker
npm test -w apps/web                       # web app, fast tests
npm run test:integration -w apps/web       # web app, against the running app
cd packages/sdk-python && python -m unittest discover tests
```

The integration tests need the whole app running, and make and then delete throwaway accounts. See [apps/web/tests/README.md](apps/web/tests/README.md).

`.github/workflows/tests.yml` runs all of them on every pull request.

## Project layout

| Folder | What it is |
|---|---|
| `apps/ingest-api` | Receives events from the SDKs and OpenTelemetry, and puts them on Kafka |
| `apps/worker` | Saves events from Kafka in ClickHouse, and deletes old traces |
| `apps/web` | The dashboard and its API |
| `packages/sdk` | The JavaScript SDK |
| `packages/sdk-python` | The Python SDK |
| `packages/db` | The Postgres schema (Prisma) |
| `infra/clickhouse` | The ClickHouse tables, created the first time ClickHouse starts |
| `scripts` | The CI eval gate and one-time upgrade scripts |
| `docs` | Setup guides |

## Other commands

| Command | What it does |
|---|---|
| `npm run infra:down` | Stops Postgres, ClickHouse, Kafka, Redis and Mailpit. Data is kept. |
| `npm run db:migrate` | Brings the Postgres and ClickHouse tables up to date. Safe to run any time: it applies only what is missing. |
| `npm run db:studio` | Opens a browser view of the Postgres data |
| `npm run projects:claim -- you@example.com` | Gives projects made before login existed to one account |
| `npm run accounts:invite -- you@example.com` | Invites someone to make an account, for example the first one on a new server. Prints the link and emails it. |
| `npm run encryption:rotate` | Re-encrypts saved OpenAI and Gemini keys after `ENCRYPTION_KEY` changes ([how](docs/passwords.md#change-encryption_key)) |
| `npm run db:hash-keys` | Replaces API keys stored before hashing with their hashes. Safe to run more than once. |
| `npm run dead-letters -w apps/worker` | Lists the events the worker could not read or save, and why |
| `npm run dead-letters -w apps/worker -- replay` | Sends them back to be saved, once the cause is fixed. Each is replayed once; any that fail again come back. |
| `npm run docker:smoke-test` | Checks that `docker-compose.prod.yml` gives a working TraceLens, on throwaway containers ([more](docs/deploy.md#check-the-setup)) |
| `docker compose run --rm backup backup` | Backs up Postgres and ClickHouse now. See [docs/backups.md](docs/backups.md) for scheduled backups and restores. |
| `npm run monitoring:check` | Tests the alert rules and checks the monitoring settings, with Docker. See [docs/monitoring.md](docs/monitoring.md). |

## Settings

All settings are in `.env`. `.env.example` lists them with notes.

| Setting | What it does |
|---|---|
| `ALLOW_SIGNUP` | Who can make an account: `"true"` anyone, `"false"` only invited people. Empty: anyone in development, only invited people in production. See [docs/accounts.md](docs/accounts.md). |
| `SIGNUP_DOMAINS` | Email domains whose people can sign up without an invite, after confirming their email, for example `"acme.com"` |
| `INGEST_RATE_LIMIT` | Requests a minute the ingest API takes from one project (1200) |
| `INGEST_IP_RATE_LIMIT` | Requests a minute from one IP address (2400) |
| `TRUST_PROXY` | How many proxies are in front of the ingest API, so the IP limit counts each client's own address. Empty when clients reach it directly; the production Compose file sets 1 for Caddy. |
| `APP_URL` | The address people open the web app at. Links in emails point here. |
| `TRACELENS_DOMAIN` | Only for `docker-compose.prod.yml`: the domain TraceLens is served at over HTTPS. See [docs/deploy.md](docs/deploy.md). |
| `SMTP_URL`, `EMAIL_FROM` | How the web app sends email, from any email provider: `smtp://user:password@host:port`. Locally, Mailpit. |
| `REDIS_URL` | Where the rate-limit counts are kept, shared by every ingest server. Empty: each server counts on its own. |
| `REDACT_TRACES` | `"false"` keeps secrets and personal data in traces |
| `ENCRYPTION_KEY` | Encrypts the OpenAI and Gemini keys users save. To change it, see [docs/passwords.md](docs/passwords.md#change-encryption_key). |
| `ENCRYPTION_KEY_OLD` | Only while changing `ENCRYPTION_KEY`: the previous key, so saved keys can still be read. |
| `KAFKA_REPLICATION_FACTOR` | Copies of each event Kafka keeps, on different brokers (1). Use 3 in production: see [docs/kafka.md](docs/kafka.md). |
| `KAFKA_PARTITIONS` | Partitions of the traces topic (6): the most workers that can share the work. See [docs/kafka.md](docs/kafka.md). |
| `KAFKA_MIN_INSYNC_REPLICAS` | Copies that must be saved before Kafka confirms an event (1, or 2 with 3 copies) |
| `WORKER_HEALTH_PORT` | Where the worker answers health checks (4001) |
| `KAFKA_CONSUMER_GROUP` | Workers in the same group share the events (`llm-obs-worker-group`). Give each separate TraceLens setup on one Kafka its own. |
| `BACKUP_S3_*`, `BACKUP_SCHEDULE`, `BACKUP_KEEP_DAYS` | Where and when Postgres and ClickHouse are backed up, and for how long. See [docs/backups.md](docs/backups.md). |
| `GRAFANA_ADMIN_PASSWORD` | With monitoring on: the password of Grafana's `admin` account. See [docs/monitoring.md](docs/monitoring.md). |
| `ALERT_EMAIL`, `ALERT_SLACK_WEBHOOK_URL` | With monitoring on: where alerts are sent, by email through `SMTP_URL` and to a Slack channel |
| `PROMETHEUS_RETENTION` | With monitoring on: how long the numbers are kept (`30d`) |
| `SENTRY_DSN` | Sends errors, with their request ids, to Sentry, GlitchTip or any tracker that works with the Sentry SDKs. Empty: errors are only logged. See [docs/logs.md](docs/logs.md). |
| `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` | The environment and version errors are filed under |
| `LOG_LEVEL`, `LOG_FORMAT` | The lowest level logged (`info`), and `json` or `text` (JSON in production, text in development) |

## Health checks

For Docker, load balancers and monitoring. Each answers `200` when everything it needs responds, and `503` when something doesn't, naming what:

| App | Address | Checks |
|---|---|---|
| Ingest API | `http://localhost:4000/health` | Postgres (API keys) and Kafka. Redis is reported, but ingest keeps working without it. |
| Worker | `http://localhost:4001/health` | That it's reading from Kafka, and ClickHouse |
| Web app | `http://localhost:3002/api/health` | Postgres and ClickHouse |

```json
{ "status": "down", "service": "web", "postgres": "unreachable", "clickhouse": "ok" }
```

Each check gives up after 2 seconds, so a stuck database can't make the health check hang. They pass again on their own once the database is back. While the worker starts, or reconnects after Kafka went away, `kafka` is `starting` or `restarting`.

## Logs and errors

Each app logs one JSON line per event, with the time, level, app and request id. Caddy gives each request an id, and it follows the request into Kafka and the worker. Set `SENTRY_DSN` to send errors to Sentry, GlitchTip or any tracker that works with the Sentry SDKs, each with its request id. See [docs/logs.md](docs/logs.md).

## Monitoring and alerts

Each app also records numbers for Prometheus: events waiting in Kafka, events saved and failed, ingest requests by status, and query times. In production, the `monitoring` profile adds Prometheus, Alertmanager and Grafana: a dashboard at `/grafana/`, and alerts by email or Slack when the worker stops, events pile up, inserts fail or errors jump. See [docs/monitoring.md](docs/monitoring.md).

| App | Numbers, locally |
|---|---|
| Ingest API | `http://localhost:4000/metrics` |
| Worker | `http://localhost:4001/metrics` |
| Web app | `http://localhost:3002/api/metrics` |

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), then pick an issue labelled [`good first issue`](https://github.com/codewithyuvi/TraceLens/labels/good%20first%20issue) or [`help wanted`](https://github.com/codewithyuvi/TraceLens/labels/help%20wanted). Questions and ideas go in [Discussions](https://github.com/codewithyuvi/TraceLens/discussions).
