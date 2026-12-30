# Monitoring and alerts

TraceLens's apps record numbers about themselves: how many events wait in Kafka, how many were saved or failed, how many requests the ingest API answered and how, and how long the dashboard's queries take. With the `monitoring` profile on, three more services run next to TraceLens:

- **Prometheus** reads those numbers every 15 seconds, keeps them for 30 days, and checks the alert rules.
- **Alertmanager** sends the alerts that fire by email, Slack or both, and again when they're resolved.
- **Grafana** shows the numbers on a dashboard at `https://TRACELENS_DOMAIN/grafana/`.

## Turn it on

1. In `.env`, set:
   - `GRAFANA_ADMIN_PASSWORD`: the password for Grafana's `admin` account. Grafana won't start without it.
   - `ALERT_EMAIL`: where alert emails go. They're sent through `SMTP_URL`, from `EMAIL_FROM`, the same settings the web app uses for email.
   - `ALERT_SLACK_WEBHOOK_URL`, if you'd like alerts in Slack too: an [incoming webhook](https://api.slack.com/messaging/webhooks) for the channel.

   With neither `ALERT_EMAIL` nor `ALERT_SLACK_WEBHOOK_URL`, alerts still show in Grafana, but nobody is told.

2. Start TraceLens with the profile:

   ```bash
   docker compose -f docker-compose.prod.yml --profile monitoring up -d
   ```

3. Open `https://TRACELENS_DOMAIN/grafana/` and sign in as `admin`. The TraceLens dashboard is the home page.

Without the profile, the three services don't run, and `/grafana/` answers 502.

## The dashboard

| Panel | What it shows |
|---|---|
| Workers running | Worker copies Prometheus can reach. Red at 0: new traces are not being saved. |
| Events waiting in Kafka | Events sent to TraceLens that the worker hasn't saved yet. It should stay near 0. |
| Events saved | Traces and observations saved in ClickHouse, in the last hour and per second |
| Ingest requests failing | The share of ingest requests answered with a 5xx error in the last 5 minutes. Yellow from 1%, red from 5%. |
| Dead-lettered | Events the worker couldn't save, sent to the dead-letter topic in the last day |
| Alerts firing | How many alerts fire now; the table at the bottom names them |
| Insert time, failed inserts | How long ClickHouse inserts take (95% are faster than the line), and the ones that failed |
| Ingest requests by result | Requests a second, accepted (2xx), refused (4xx: bad key, bad data, rate limit) and failed (5xx) |
| Ingest request time | How long each route takes to answer, 95th percentile |
| Dashboard query time | How long the web app's ClickHouse queries take, 95th percentile |

The dashboard comes from `infra/monitoring/grafana/dashboards/tracelens.json`. Changes made in Grafana are not kept: edit the file, or save a copy of the dashboard under a new name.

## The alerts

| Alert | Fires when | What to check |
|---|---|---|
| `TraceLensWorkerDown` | No worker has answered for 1 minute | `docker compose -f docker-compose.prod.yml ps worker`, and its logs |
| `TraceLensWorkerNotReading` | The worker runs but hasn't read from Kafka for 5 minutes | The worker's logs say why; Kafka may be down |
| `TraceLensIngestDown` | The ingest API hasn't answered for 1 minute | Its status and logs. Apps can't send traces meanwhile. |
| `TraceLensWebDown` | The web app hasn't answered for 1 minute | Its status and logs |
| `TraceLensLagGrowing` | Over 1,000 events wait in Kafka, and the number kept growing for 10 minutes | That ClickHouse is healthy, or run more workers ([kafka.md](kafka.md)) |
| `TraceLensInsertsFailing` | More than 5 ClickHouse inserts failed in 10 minutes | That ClickHouse is up and has disk space. A few failures are normal: the worker tries each insert again. |
| `TraceLensEventsDeadLettered` | Any event went to the dead-letter topic in the last 10 minutes | See why with `docker compose -f docker-compose.prod.yml exec worker node dead-letters.js`, and add `replay` once the cause is fixed |
| `TraceLensIngestErrors` | More than 5% of ingest requests failed for 5 minutes | Kafka and Postgres, and the ingest API's logs |
| `TraceLensDashboardQueriesFailing` | More than 5 dashboard queries failed in 10 minutes | That ClickHouse is healthy |

So a stopped worker raises `TraceLensWorkerDown` about 1 to 2 minutes later. With several workers, it fires only when none is left; the lag alert warns when the ones left can't keep up.

The rules are in `infra/monitoring/alerts.yml`. To change one, edit it and its test in `alerts.test.yml`, run `npm run monitoring:check`, then restart Prometheus:

```bash
docker compose -f docker-compose.prod.yml --profile monitoring restart prometheus
```

## The numbers each app records

| App | Address, inside the server | Numbers |
|---|---|---|
| Worker | `http://worker:4001/metrics` | Events saved by table, dead-lettered, failed inserts, insert time, events waiting in Kafka by partition, and whether it's reading |
| Ingest API | `http://ingest-api:4000/metrics` | Requests by route and status, request time, events queued from the SDKs and from OpenTelemetry, and the times Kafka couldn't take them |
| Web app | `http://web:3000/api/metrics` | Time and failures of each dashboard query |

Each also gives its memory, CPU and event-loop delay. They're not reachable from the internet: Caddy passes only `/v1/` to the ingest API, and answers 404 for `/api/metrics`. Locally, while the apps run with `npm run dev`, they're at `http://localhost:4001/metrics`, `http://localhost:4000/metrics` and `http://localhost:3002/api/metrics`.

The request counts use each route's pattern, like `/v1/prompts/:name`, not the address itself, so prompt names and other values never end up in Prometheus.

## Other settings

| Setting | What it does |
|---|---|
| `PROMETHEUS_RETENTION` | How long Prometheus keeps the numbers (`30d`) |

To change Grafana's admin password after the first start, when `GRAFANA_ADMIN_PASSWORD` is no longer read:

```bash
docker compose -f docker-compose.prod.yml --profile monitoring exec grafana grafana cli admin reset-admin-password 'the new password'
```

## Check it

`npm run monitoring:check` tests the alert rules with Prometheus's own tool, on made-up timelines: a stopped worker, piling-up events, failing inserts, a burst of errors. It checks that each alert fires when it should and stays quiet when it shouldn't, for example while a backlog shrinks. It also checks Alertmanager's settings with email, Slack and neither, and that the rules and dashboard read only numbers the apps record. It needs Docker.

`npm run docker:smoke-test` starts everything with the profile on, sends a trace, and checks that Prometheus counted it and Grafana shows it. Then it stops the worker and waits for `TraceLensWorkerDown` to fire and reach Alertmanager. Both run in CI on every pull request.
