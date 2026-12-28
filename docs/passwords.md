# Passwords and keys

## Database passwords

Postgres and ClickHouse each need a long random password, different in every environment. Make one with:

```bash
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
```

Hex passwords need no escaping inside `DATABASE_URL`.

When they start, the ingest API, worker and web app check the database passwords they use:

- **In production** (`NODE_ENV=production`, which `next start` and the Docker images set), an app **refuses to start** if the Postgres password in `DATABASE_URL` or `CLICKHOUSE_PASSWORD` is a common default (`postgres`, `clickhouse`, `change-me` and others) or shorter than 12 characters.
- **In development** it prints a warning and keeps going.

### Set them on a new install

Put the passwords in `.env` before the first `docker compose up`: `POSTGRES_PASSWORD`, the same password inside `DATABASE_URL`, and `CLICKHOUSE_PASSWORD`. Postgres and ClickHouse take them when they first start.

### Change them later

Postgres keeps its password in its own data, so changing `.env` alone isn't enough:

1. Stop the ingest API, worker and web app.
2. Change it in Postgres:

   ```bash
   docker exec -it llm-obs-postgres psql -U postgres -c "ALTER USER postgres WITH PASSWORD 'the-new-password';"
   ```

3. In `.env`, set `POSTGRES_PASSWORD`, the password in `DATABASE_URL`, and `CLICKHOUSE_PASSWORD` to the new values.
4. Recreate the two containers, so ClickHouse takes its new password. The data stays on its volumes.

   ```bash
   docker compose up -d postgres clickhouse
   ```

5. Start the apps again.

Inside the Postgres container, local connections are trusted without a password, so check the new password from outside it, for example by starting the apps.

## API keys

An API key that was ever written in code, a chat or a log should be revoked: anyone who has it can send traces to that project and read its prompts.

- Revoke a key on the **API keys** page. It stops working on the next request.
- A project made before login existed has no owner, so its keys don't show on that page. Give such projects to an account first with `npm run projects:claim -- you@example.com`, then revoke their keys there.
- Removing a key from the code isn't enough: it stays in Git history. Revoke it, and make a new one.

Two keys once committed in `packages/sdk/test.js` were revoked in December 2026 and now get `401`.

## ENCRYPTION_KEY

`ENCRYPTION_KEY` encrypts the OpenAI and Gemini keys users save, so the app can read them back to run evals. It is 64 random hex characters:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Each saved key records which `ENCRYPTION_KEY` encrypted it, as the first 8 characters of that key's SHA-256. This names the key without revealing it.

### Change ENCRYPTION_KEY

Change it if it may have leaked, or as routine. Users don't need to do anything:

1. Make a new key with the command above.
2. In `.env`, move the current key to `ENCRYPTION_KEY_OLD`, and put the new one in `ENCRYPTION_KEY`:

   ```
   ENCRYPTION_KEY="<new key>"
   ENCRYPTION_KEY_OLD="<previous key>"
   ```

3. Restart the web app. New keys are saved with the new key, and old ones are still read with the previous key.
4. Re-encrypt every saved key with the new key:

   ```bash
   npm run encryption:rotate
   ```

   It prints how many it re-encrypted. It's safe to run again.
5. When it says every saved key uses the current key, empty `ENCRYPTION_KEY_OLD` and restart the web app. The previous key is no longer needed.

`ENCRYPTION_KEY_OLD` can hold several keys separated by commas, for example if a change was left half done.

If a key was lost and a saved key can't be read, the command lists whose key it was, and leaves it as it is. That user's evals then ask them to save their key again in Settings.

## Other secrets
- `SMTP_URL` holds your email provider's password, and `BACKUP_S3_SECRET_ACCESS_KEY` your storage key. Keep `.env` out of Git; it's ignored already.
