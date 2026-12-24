import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, test } from 'node:test';
import { countRows, INGEST, newAccount, newProject, useTestAccounts, waitFor } from './helpers';

useTestAccounts();

// A stand-in for an OpenAI client, so no real AI call is made
const fakeOpenAI = {
    chat: {
        completions: {
            create: async (params: { model: string }) => ({
                model: params.model,
                choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
            }),
        },
    },
};

// The ingest API checks every event, so these make sure what the SDKs really send passes
describe('events sent by the SDKs are accepted', () => {
    test('JavaScript SDK (packages/sdk, built)', async () => {
        const { id, key } = await newProject(await newAccount());
        const { init, observeOpenAI } = await import('@yuvrajbansal30/tracelens');
        const tracelens = init({ apiKey: key, endpoint: INGEST });

        const trace = tracelens.trace({ name: 'js-own', userId: 'u1', sessionId: 's1', tags: ['a'], input: 'Hi', metadata: { v: 1 } });
        trace.span({ name: 'search', type: 'retrieval', input: 'Hi' }).end({ output: ['doc'] });
        trace.generation({ name: 'answer', model: 'gpt-4o-mini', input: 'Hi' }).end({ output: 'Hello', usage: { promptTokens: 4, completionTokens: 2 } });
        trace.end({ output: 'Hello' });
        const ai = observeOpenAI(fakeOpenAI, tracelens, { traceName: 'js-openai' });
        await ai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'Hi' }] } as any);
        await tracelens.shutdown();

        await waitFor(async () => (await countRows('traces', id)) === 2 && (await countRows('observations', id)) === 3, '2 traces and 3 steps');
    });

    test('Python SDK (packages/sdk-python)', async () => {
        const { id, key } = await newProject(await newAccount());
        const script = `
import os, types
import tracelens
from tracelens import observe_openai

client = tracelens.init(api_key=os.environ["TL_KEY"], endpoint=os.environ["TL_ENDPOINT"])
with client.trace("py-own", input="Hi", user_id="u1", tags=["a"], metadata={"v": 1}) as trace:
    with trace.span("search", type="retrieval", input="Hi") as span:
        span.end(output=["doc"])
    gen = trace.generation("answer", model="gpt-4o-mini", input="Hi")
    gen.end(output="Hello", usage={"prompt_tokens": 4, "completion_tokens": 2})
    trace.end(output="Hello")

NS = types.SimpleNamespace
class Completions:
    def create(self, **params):
        return NS(model=params["model"], choices=[NS(index=0, finish_reason="stop", message=NS(role="assistant", content="Hello", tool_calls=None))],
                  usage=NS(prompt_tokens=7, completion_tokens=3, total_tokens=10))
fake = NS(chat=NS(completions=Completions()))
observe_openai(fake, client, trace_name="py-openai").chat.completions.create(model="gpt-4o-mini", messages=[{"role": "user", "content": "Hi"}])
client.shutdown()
`;
        const root = path.resolve(process.cwd(), '../..');
        const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', script], {
            env: { ...process.env, PYTHONPATH: path.join(root, 'packages/sdk-python'), TL_KEY: key, TL_ENDPOINT: INGEST },
            encoding: 'utf8',
        });
        assert.equal(run.status, 0, run.stderr);
        // The SDK logs it when the server refuses a batch
        assert.doesNotMatch(run.stderr, /rejected/i);

        await waitFor(async () => (await countRows('traces', id)) === 2 && (await countRows('observations', id)) === 3, '2 traces and 3 steps');
    });
});
