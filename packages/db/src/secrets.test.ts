import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSecrets, weakSecrets } from './secrets';

const url = (password: string) => `postgresql://postgres:${encodeURIComponent(password)}@localhost:5433/llm_obs?schema=public`;
const strong = 'k3J9xQ2mV8pL5wR1';

test('default and short passwords are found', () => {
    assert.deepEqual(weakSecrets({ DATABASE_URL: url('postgres'), CLICKHOUSE_PASSWORD: 'clickhouse' }), [
        'The Postgres password in DATABASE_URL is a default password',
        'CLICKHOUSE_PASSWORD is a default password',
    ]);
    assert.deepEqual(weakSecrets({ DATABASE_URL: url('change-me'), CLICKHOUSE_PASSWORD: 'short1' }), [
        'The Postgres password in DATABASE_URL is a default password',
        'CLICKHOUSE_PASSWORD is shorter than 12 characters',
    ]);
    assert.deepEqual(weakSecrets({ DATABASE_URL: 'postgresql://postgres@localhost/llm_obs' }), [
        'The Postgres password in DATABASE_URL is a default password',
    ]);
});

test('long random passwords pass, including ones that need URL encoding', () => {
    assert.deepEqual(weakSecrets({ DATABASE_URL: url(`${strong}@#/`), CLICKHOUSE_PASSWORD: strong }), []);
    // A setting the app does not use is not checked
    assert.deepEqual(weakSecrets({ CLICKHOUSE_PASSWORD: strong }), []);
});

test('production refuses to start with a weak password; development warns', () => {
    const weak = { DATABASE_URL: url('postgres'), CLICKHOUSE_PASSWORD: strong };
    assert.throws(() => checkSecrets('web', { ...weak, NODE_ENV: 'production' }), /\[web\] Refusing to start: The Postgres password in DATABASE_URL is a default password/);

    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => warnings.push(message);
    try {
        checkSecrets('worker', { ...weak, NODE_ENV: 'development' });
    } finally {
        console.warn = warn;
    }
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^\[worker\] Warning: .* In production this stops the app\.$/);

    assert.doesNotThrow(() => checkSecrets('web', { DATABASE_URL: url(strong), CLICKHOUSE_PASSWORD: strong, NODE_ENV: 'production' }));
});
