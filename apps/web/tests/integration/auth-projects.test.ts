import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
    client,
    countRows,
    ingest,
    newAccount,
    newProject,
    prisma,
    randomEmail,
    remember,
    sendTraces,
    traceEvents,
    useTestAccounts,
    waitFor,
} from './helpers';

useTestAccounts();

describe('sign up, log in and log out', () => {
    test('checks the email and password when signing up', async () => {
        const call = client();
        const bad = await Promise.all([
            call('POST', '/api/auth/signup', { email: 'not-an-email', password: 'long enough' }),
            call('POST', '/api/auth/signup', { email: randomEmail(), password: 'short' }),
            call('POST', '/api/auth/signup', { email: randomEmail(), password: 'x'.repeat(201) }),
            call('POST', '/api/auth/signup', 'not json'),
        ]);
        assert.deepEqual(bad.map((r) => r.status), [400, 400, 400, 400]);
    });

    test('signs up, logs out and logs back in', async () => {
        const call = client();
        const email = randomEmail();
        const signup = await call('POST', '/api/auth/signup', { email: email.toUpperCase(), password: 'a good password' });
        assert.equal(signup.status, 201);
        remember(signup.body.user.id);
        assert.equal(signup.body.user.email, email); // Saved in lower case
        assert.match(signup.setCookie!, /HttpOnly/i);
        assert.match(signup.setCookie!, /SameSite=lax/i);
        assert.equal((await call('GET', '/api/projects')).status, 200);

        // The same email again, in any case
        assert.equal((await client()('POST', '/api/auth/signup', { email, password: 'another password' })).status, 409);

        assert.equal((await call('POST', '/api/auth/logout')).status, 200);
        assert.equal((await call('GET', '/api/projects')).status, 401);

        const wrong = await call('POST', '/api/auth/login', { email, password: 'wrong password' });
        const unknown = await call('POST', '/api/auth/login', { email: randomEmail(), password: 'wrong password' });
        assert.deepEqual([wrong.status, unknown.status], [401, 401]);
        assert.equal(wrong.body.error, unknown.body.error); // Does not tell which emails exist

        assert.equal((await call('POST', '/api/auth/login', { email: ` ${email.toUpperCase()} `, password: 'a good password' })).status, 200);
        assert.equal((await call('GET', '/api/projects')).status, 200);
    });

    test('an old session stops working after logging out', async () => {
        const account = await newAccount();
        const stolen = client();
        // Log in a second time to get a second session for the same user
        await stolen('POST', '/api/auth/login', { email: account.email, password: account.password });
        assert.equal((await stolen('GET', '/api/projects')).status, 200);
        await stolen('POST', '/api/auth/logout');
        assert.equal((await stolen('GET', '/api/projects')).status, 401);
        assert.equal((await account.call('GET', '/api/projects')).status, 200); // The other session is fine
    });

    test('locks out an email after 10 wrong passwords', async () => {
        const account = await newAccount();
        const call = client();
        for (let i = 0; i < 10; i++) {
            assert.equal((await call('POST', '/api/auth/login', { email: account.email, password: `wrong ${i}` })).status, 401);
        }
        const locked = await call('POST', '/api/auth/login', { email: account.email, password: account.password });
        assert.equal(locked.status, 429);
    });

    test('every API needs a login', async () => {
        const call = client();
        const routes: Array<[string, string]> = [
            ['GET', '/api/projects'], ['POST', '/api/projects'], ['PATCH', '/api/projects/x'], ['DELETE', '/api/projects/x'],
            ['POST', '/api/projects/x/keys'], ['DELETE', '/api/keys/x'],
            ['GET', '/api/traces'], ['GET', '/api/traces/x'], ['GET', '/api/overview'],
            ['GET', '/api/prices'], ['PUT', '/api/prices'], ['DELETE', '/api/prices?model=x'],
            ['GET', '/api/prompts'], ['POST', '/api/prompts'], ['DELETE', '/api/prompts/x'], ['POST', '/api/prompts/x/activate'],
            ['GET', '/api/datasets'], ['POST', '/api/datasets'], ['PATCH', '/api/datasets/x'], ['DELETE', '/api/datasets/x'],
            ['PATCH', '/api/datasets/items/x'], ['DELETE', '/api/datasets/items/x'],
            ['GET', '/api/evals'], ['POST', '/api/evals'], ['GET', '/api/evals/compare?datasetId=x'],
            ['GET', '/api/provider-keys'], ['PUT', '/api/provider-keys'], ['DELETE', '/api/provider-keys?provider=openai'],
        ];
        for (const [method, path] of routes) {
            const res = await call(method, path, method === 'GET' || method === 'DELETE' ? undefined : {});
            assert.equal(res.status, 401, `${method} ${path}`);
        }
    });
});

describe('projects and API keys', () => {
    test('shows a new key once and never again', async () => {
        const account = await newAccount();
        assert.equal((await account.call('POST', '/api/projects', { name: '  ' })).status, 400);

        const { id, key } = await newProject(account, '  My app  ');
        assert.match(key, /^tl_[0-9a-f]{32}$/);
        const list = await account.call('GET', '/api/projects');
        const text = JSON.stringify(list.body);
        assert.ok(!text.includes(key), 'the full key is never listed');
        assert.ok(!text.includes('keyHash'), 'key hashes are never sent');
        const [project] = list.body.projects;
        assert.equal(project.id, id);
        assert.equal(project.name, 'My app');
        assert.equal(project.retentionDays, null);
        assert.equal(project.apiKeys.length, 1);
        assert.ok(key.startsWith(project.apiKeys[0].preview.split('...')[0]));
    });

    test('renames a project and sets how long traces are kept', async () => {
        const account = await newAccount();
        const { id } = await newProject(account);
        const patch = (body: unknown) => account.call('PATCH', `/api/projects/${id}`, body);

        assert.equal((await patch({ name: ' Renamed ' })).status, 200);
        for (const bad of [{ name: '' }, {}, { retentionDays: 0 }, { retentionDays: 3651 }, { retentionDays: 1.5 }, { retentionDays: '30' }]) {
            assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
        }
        assert.equal((await patch({ retentionDays: 30 })).status, 200);
        let [project] = (await account.call('GET', '/api/projects')).body.projects;
        assert.deepEqual([project.name, project.retentionDays], ['Renamed', 30]);
        assert.equal((await patch({ retentionDays: null })).status, 200);
        [project] = (await account.call('GET', '/api/projects')).body.projects;
        assert.equal(project.retentionDays, null);
    });

    test('new keys work at once and revoked keys stop at once', async () => {
        const account = await newAccount();
        const { id, key } = await newProject(account);
        const second = await account.call('POST', `/api/projects/${id}/keys`);
        assert.equal(second.status, 201);

        const { events } = traceEvents({ name: 'key-check' });
        for (const k of [key, second.body.key]) {
            assert.equal((await ingest(k, '/v1/traces', { method: 'POST', body: JSON.stringify({ events }) })).status, 202);
        }

        const keys = (await account.call('GET', '/api/projects')).body.projects[0].apiKeys;
        assert.equal(keys.length, 2);
        assert.equal((await account.call('DELETE', `/api/keys/${keys[0].id}`)).status, 200);
        assert.equal((await ingest(key, '/v1/traces', { method: 'POST', body: JSON.stringify({ events }) })).status, 401);
        assert.equal((await ingest(second.body.key, '/v1/traces', { method: 'POST', body: JSON.stringify({ events }) })).status, 202);
        assert.equal((await account.call('DELETE', `/api/keys/${keys[0].id}`)).status, 404);
    });

    test("another account cannot see or change a user's projects", async () => {
        const owner = await newAccount();
        const other = await newAccount();
        const { id, key } = await newProject(owner);
        const keyId = (await owner.call('GET', '/api/projects')).body.projects[0].apiKeys[0].id;

        assert.deepEqual((await other.call('GET', '/api/projects')).body.projects, []);
        assert.equal((await other.call('PATCH', `/api/projects/${id}`, { name: 'Taken' })).status, 404);
        assert.equal((await other.call('PATCH', `/api/projects/${id}`, { retentionDays: 1 })).status, 404);
        assert.equal((await other.call('POST', `/api/projects/${id}/keys`)).status, 404);
        assert.equal((await other.call('DELETE', `/api/keys/${keyId}`)).status, 404);
        assert.equal((await other.call('DELETE', `/api/projects/${id}`)).status, 404);

        const [project] = (await owner.call('GET', '/api/projects')).body.projects;
        assert.deepEqual([project.name, project.retentionDays, project.apiKeys.length], ['Test project', null, 1]);
        assert.equal((await ingest(key, '/v1/traces', { method: 'POST', body: JSON.stringify({ events: traceEvents({ name: 'x' }).events }) })).status, 202);
    });

    test('deleting a project deletes its keys, traces, prompts and datasets', async () => {
        const account = await newAccount();
        const keep = await newProject(account, 'Keep');
        const gone = await newProject(account, 'Delete me');
        await sendTraces(gone.key, traceEvents({ name: 'gone', model: 'gpt-4o-mini', promptTokens: 1, completionTokens: 1 }).events);
        await sendTraces(keep.key, traceEvents({ name: 'kept', model: 'gpt-4o-mini', promptTokens: 1, completionTokens: 1 }).events);
        await waitFor(async () => (await countRows('traces', gone.id)) === 1 && (await countRows('traces', keep.id)) === 1, 'traces');
        await account.call('POST', '/api/prompts', { projectId: gone.id, name: 'p', template: 't' });
        await account.call('POST', '/api/datasets', { projectId: gone.id, name: 'd' });

        assert.equal((await account.call('DELETE', `/api/projects/${gone.id}`)).status, 200);
        assert.equal((await ingest(gone.key, '/v1/traces', { method: 'POST', body: JSON.stringify({ events: traceEvents({ name: 'x' }).events }) })).status, 401);
        assert.deepEqual(
            [await countRows('traces', gone.id), await countRows('observations', gone.id), await countRows('traces', keep.id)],
            [0, 0, 1]
        );
        assert.equal(await prisma.promptVersion.count({ where: { projectId: gone.id } }), 0);
        assert.equal(await prisma.goldenDataset.count({ where: { projectId: gone.id } }), 0);
        assert.deepEqual((await account.call('GET', '/api/projects')).body.projects.map((p: any) => p.name), ['Keep']);
    });
});
