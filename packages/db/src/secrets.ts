// Every app checks its database passwords when it starts. Production refuses to run with a
// default or short one; development only warns, so a quick local setup still works.

// Passwords people leave in place, including the placeholder in .env.example
const DEFAULTS = new Set(['', 'postgres', 'clickhouse', 'password', 'change-me', 'changeme', 'admin', 'root', 'default', 'secret', 'pass', '123456']);
const MIN_LENGTH = 12;

function problemWith(name: string, value: string | undefined) {
    if (value === undefined) return null; // This app does not use it
    if (DEFAULTS.has(value.toLowerCase())) return `${name} is a default password`;
    if (value.length < MIN_LENGTH) return `${name} is shorter than ${MIN_LENGTH} characters`;
    return null;
}

function postgresPassword(url: string | undefined) {
    if (!url) return undefined;
    try {
        return decodeURIComponent(new URL(url).password);
    } catch {
        return undefined;
    }
}

// What is wrong with the database passwords in these settings
export function weakSecrets(env: Record<string, string | undefined> = process.env) {
    return [
        problemWith('The Postgres password in DATABASE_URL', postgresPassword(env.DATABASE_URL)),
        problemWith('CLICKHOUSE_PASSWORD', env.CLICKHOUSE_PASSWORD),
    ].filter((p): p is string => p !== null);
}

// Stops the app in production when a password is weak; warns otherwise
export function checkSecrets(app: string, env: Record<string, string | undefined> = process.env) {
    const problems = weakSecrets(env);
    if (problems.length === 0) return;
    const advice = 'Set a long random password in .env, and change it in the database too (see docs/passwords.md).';
    if (env.NODE_ENV === 'production') {
        throw new Error(`[${app}] Refusing to start: ${problems.join('; ')}. ${advice}`);
    }
    console.warn(`[${app}] Warning: ${problems.join('; ')}. ${advice} In production this stops the app.`);
}
