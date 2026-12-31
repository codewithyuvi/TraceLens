# Logs and error tracking

Every TraceLens app logs one JSON object a line, and can send its errors to an error tracker. Each request gets an id that follows it through every app, so one id finds everything that happened to a request, even after Kafka.

## Logs

In production each line looks like this:

```json
{"time":"2026-12-31T10:42:07.118Z","level":"error","service":"ingest-api","msg":"Could not queue events in Kafka","requestId":"0f9c2d1e-7b3a-4c5d-9e8f-1a2b3c4d5e6f","events":4,"err":{"type":"KafkaJSConnectionError","message":"Connection error","stack":"..."}}
```

| Field | What it is |
|---|---|
| `time` | When, in UTC |
| `level` | `debug`, `info`, `warn` or `error` |
| `service` | `ingest-api`, `worker`, `web` or `migrate` |
| `msg` | What happened |
| `requestId` | The request it happened in, if any |
| `requestIds` | For the worker: every request behind a batch of events |
| `err` | The error's type, message and stack |

Lines can be searched with any tool that reads JSON. For example, the ingest API's errors:

```bash
docker compose -f docker-compose.prod.yml logs --no-log-prefix ingest-api | grep '"level":"error"'
```

During development, with `npm run dev`, the lines are plain text, easier to read in a terminal:

```
10:42:07 ERROR [ingest-api] Could not queue events in Kafka requestId=0f9c2d1e-... events=4
```

| Setting | What it does |
|---|---|
| `LOG_LEVEL` | The lowest level written: `debug`, `info` (the default), `warn` or `error` |
| `LOG_FORMAT` | `json` or `text`. Empty: JSON in production, text in development. |

## Request ids

- **Caddy** gives each request an id, and replaces any id the client sent.
- **The ingest API and web app** keep that id while they handle the request. Every log line and error report from it carries the id, and the answer gives it back in the `X-Request-Id` header, so a user can quote it.
- **Kafka:** the ingest API puts the id on every Kafka message, in the `tracelens-request-id` header.
- **The worker** reads events in batches that mix many requests, so its errors list every request id in the batch.
- **Dead letters** keep the id. `dead-letters.js` shows it, and a replay sends it back with the event.

Without Caddy, as in development, each app makes its own id, or keeps the one in `X-Request-Id` if it looks like one.

## Error tracking

Set `SENTRY_DSN` to send errors to a tracker. It works with [Sentry](https://sentry.io), a self-hosted [GlitchTip](https://glitchtip.com), or any tracker that works with the Sentry SDKs. Without it, errors are only logged, and nothing is sent anywhere.

What is reported:

- every error the apps log, with the request id: a failed Kafka write, a failed dashboard query, an email that couldn't be sent;
- errors no route handled, in the ingest API and web app;
- events the worker sent to the dead-letter topic, with why they failed, how many there were, and the requests they came with. The worker handles these failures itself, so a tracker would never see them otherwise;
- a batch the worker couldn't save or dead-letter, with every request id in it;
- errors in the browser, from the web app's pages;
- an app that can't start.

**What is not sent:** request headers, cookies, bodies, search words in addresses, users, or the values of variables. Requests hold API keys and traces can hold personal data. Reports carry the error, its stack, the app, the request id and the details TraceLens adds.

| Setting | What it does |
|---|---|
| `SENTRY_DSN` | Where errors go, from your tracker's project settings. Empty: nothing is sent. |
| `SENTRY_ENVIRONMENT` | The environment reports are filed under: `production` in `docker-compose.prod.yml` |
| `SENTRY_RELEASE` | Optional: the version running, such as `v0.1.0`, so the tracker can tell which release an error started in |

**The browser:** the page asks the web app's server for the DSN when it loads, so the DSN is never built into the page. The same Docker image works with any tracker, and changing `SENTRY_DSN` needs only a restart. A DSN can only send errors, not read them, so it's safe in the browser. The tracker's code is loaded only when a DSN is set.

**In `docker-compose.prod.yml`** the worker sits on the private network, with no way out to the internet. Its reports go to the ingest API, which sends them on (`SENTRY_TUNNEL`). The ingest API passes on only reports for the tracker in `SENTRY_DSN`, so it can't be used to reach anything else, and Caddy doesn't make that address public. The migrations run before the ingest API starts, so their errors are only logged: `docker compose -f docker-compose.prod.yml logs migrate` shows them.

## Check it

`npm run docker:smoke-test` runs a stand-in tracker beside TraceLens. It checks that:

- Caddy gives each request its own id;
- the apps log JSON;
- with ClickHouse stopped, the web app's failed query reaches the tracker with its request id;
- a trace sent meanwhile is dead-lettered by the worker and reaches the tracker through the ingest API, with the id of the request that sent it.
