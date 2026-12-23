# Web app tests

## Fast tests

Costs, model names, eval providers, passwords, login limits and display helpers. They need nothing running and take a few seconds.

```bash
npm test -w apps/web
```

## Integration tests

They call the real APIs, the way the dashboard does, and check the results in Postgres and ClickHouse. They cover:

- sign up, log in and log out
- projects and API keys
- traces, filters, costs, pages, the overview and custom prices
- prompts and datasets
- evals and provider keys
- that no account can see or change another account's data

Evals run in the test process against a stand-in AI provider, so no real AI calls are made.

1. Start the app: `npm run infra:up`, then the ingest API, the worker and the web app.
2. Run:

   ```bash
   npm run test:integration -w apps/web
   ```

- The tests make throwaway accounts named `test-...@example.test` and delete them, with their traces, when they finish. Accounts left by a crashed run are deleted by a later run, once they are over an hour old.
- Other accounts are never touched.
- The first run is slow, because the dev server compiles each route the first time it is called. For a faster run, use a production build (`npm run build -w apps/web`, then `npm run start -w apps/web`).
- To test other addresses, set `TEST_WEB_URL` and `TEST_INGEST_URL`.
