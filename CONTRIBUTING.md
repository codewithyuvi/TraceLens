# Contributing to TraceLens

Thanks for helping. Bug reports, fixes, features, docs and questions are all welcome.

## Where to start

- **New here?** Pick an issue labelled [`good first issue`](https://github.com/codewithyuvi/TraceLens/labels/good%20first%20issue). They are small and don't need the whole system in your head.
- **Want something bigger?** Issues labelled [`help wanted`](https://github.com/codewithyuvi/TraceLens/labels/help%20wanted) are ready to be picked up.
- **Have a question or an idea?** Ask in [Discussions](https://github.com/codewithyuvi/TraceLens/discussions) before opening an issue.

Comment on an issue before starting, so two people don't work on the same thing. For a large change, describe your plan in the issue first.

## How TraceLens fits together

```
your app + SDK ──> ingest API ──> Kafka ──> worker ──> ClickHouse ──> dashboard
```

| Folder | What it is |
|---|---|
| `apps/ingest-api` | Receives events from the SDKs and OpenTelemetry, checks them, and puts them on Kafka |
| `apps/worker` | Saves events from Kafka in ClickHouse, keeps failed ones in a dead-letter topic, deletes old traces |
| `apps/web` | The Next.js dashboard and its API |
| `packages/sdk` | The JavaScript SDK, published on npm |
| `packages/sdk-python` | The Python SDK, published on PyPI |
| `packages/db` | The Postgres schema (Prisma) |

The [README](README.md) explains each part in more detail.

## Run it locally

You need Node.js 22 or later, Docker, and Python 3.9 or later for the Python SDK.

```bash
npm install
cp .env.example .env          # then fill in the passwords and ENCRYPTION_KEY
npm run infra:up              # Postgres, ClickHouse, Kafka, Redis and Mailpit
npm run db:generate
npm run db:migrate
```

Then start the three apps, each in its own terminal:

```bash
npm run dev -w apps/ingest-api   # http://localhost:4000
npm run dev -w apps/worker
npm run dev -w apps/web          # http://localhost:3002
```

The [README](README.md#run-it-locally) has the details, such as how to make an `ENCRYPTION_KEY`.

## Run the tests

```bash
npm test -w apps/ingest-api
npm test -w apps/worker
npm test -w apps/web
npm run build -w packages/sdk && npm test -w packages/sdk
cd packages/sdk-python && python -m unittest discover tests
```

The integration tests need the whole app running. They create throwaway accounts and delete them afterwards:

```bash
npm run test:integration -w apps/web
```

Type checks:

```bash
npx tsc --noEmit -p apps/ingest-api
npx tsc --noEmit -p apps/worker
npx tsc --noEmit -p apps/web
```

GitHub runs all of these on every pull request.

## Making a change

1. Fork the repository and create a branch from `main`.
2. Keep the change focused on one thing. Small pull requests are reviewed faster.
3. Add or update tests for what you change.
4. Run the tests and type checks above.
5. Update the README or docs if you change how something is used.
6. Open a pull request and fill in the template.

### Commit messages

Start with a type and a short summary, in the present tense:

```
feat(worker): send failed events to a dead-letter topic
fix(web): show the right cost for cached tokens
docs: explain the replay command
test: cover duplicate traces
```

Common types: `feat`, `fix`, `docs`, `test`, `refactor`, `build`, `chore`. Add the area in brackets when it helps.

### Code style

- TypeScript in strict mode. Match the style of the code around your change.
- Write comments that explain why, in plain words.
- Never commit secrets. `.env` is ignored by Git; put new settings in `.env.example` with a note.

### Packages

- CI fails if `npm audit` finds a high or critical vulnerability. Run `npm audit --audit-level=high` before you push.
- `overrides` in the root `package.json` replaces packages that Prisma 6 and Next.js 15 pin to versions with known vulnerabilities: `effect` and `deepmerge-ts` (used by Prisma's config loader) and `postcss` (used by Next.js). Remove them after upgrading to Prisma 7 and Next.js 16, which no longer need them.
- If npm doesn't apply a changed override, rebuild the lock file: delete `node_modules` and `package-lock.json`, then run `npm install`.

## Reporting a bug

Open an issue with the bug template. Say what you did, what you expected and what happened, plus your versions.

**Security problems:** please don't open a public issue. Report it privately through [GitHub's security advisories](https://github.com/codewithyuvi/TraceLens/security/advisories/new).

## Reviews

I aim to reply to issues and pull requests within a few days. If a review asks for changes, push them to the same branch.

By contributing, you agree that your work is released under the project's [MIT license](LICENSE), and to follow the [code of conduct](CODE_OF_CONDUCT.md).
