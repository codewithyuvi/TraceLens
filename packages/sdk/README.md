# TraceLens SDK for JavaScript

Send traces of your AI app to [TraceLens](https://github.com/codewithyuvi/TraceLens): every model call with its input, output, tokens, cost, time and errors.

- Automatic tracing for the OpenAI library, streams included
- Your own traces, with steps for model calls, tools and searches
- Fetch the live version of a prompt saved in TraceLens
- No dependencies. Sends in the background, and keeps traces when the server can't be reached.

Works with Node.js 18 and later.

## Install

```bash
npm install @yuvrajbansal30/tracelens
```

You need a TraceLens server and a project API key. Create the key on the **API keys** page of the dashboard. It starts with `tl_`.

## Automatic tracing for OpenAI

```js
import OpenAI from 'openai';
import { init, observeOpenAI } from '@yuvrajbansal30/tracelens';

const tracelens = init({
  apiKey: process.env.TRACELENS_API_KEY,
  endpoint: 'http://localhost:4000', // Your TraceLens ingest API
});

const ai = observeOpenAI(new OpenAI(), tracelens);

const answer = await ai.chat.completions.create({
  model: 'gpt-4o-mini',
  messages: [{ role: 'user', content: 'What is Kafka?' }],
});
```

Every chat call is recorded with its messages, answer, model, tokens, time and errors. Your code gets exactly the same answer as without the wrapper.

- Works with OpenAI-style APIs too, such as Gemini's, when you set the OpenAI client's `baseURL`.
- Streamed answers are recorded as you read them. Pass `stream_options: { include_usage: true }` to get their token counts.
- Options, all optional: `traceName`, `userId`, `sessionId`, `tags`, `metadata` and `generationName`.
- Pass `parent: trace` to record calls as steps of your own trace, instead of one trace each.

## Your own traces

```js
const trace = tracelens.trace({ name: 'rag-chat', userId: 'u1', input: question });

const search = trace.span({ name: 'vector-search', type: 'retrieval', input: question });
const docs = await findDocs(question);
search.end({ output: docs });

const gen = trace.generation({ name: 'answer', model: 'gpt-4o-mini', input: docs });
gen.end({ output: reply, usage: { promptTokens: 120, completionTokens: 40 } });

trace.end({ output: reply });
```

- `trace()` takes `name` and `input`, and optionally `userId`, `sessionId`, `tags` and `metadata`.
- `span()` is a step. Its `type` is `'span'` (the default), `'tool'` or `'retrieval'`.
- `generation()` is a model call. Give it a `model` and, when it ends, its `usage`, so TraceLens can work out the cost.
- Every `end()` takes `output` and `status` (`'ok'` or `'error'`).
- To nest steps, pass `parentSpanId: step.spanId` when starting the inner one.

## Prompts

Get the live version of a prompt saved in TraceLens, so you can change it without a new deploy:

```js
const prompt = await tracelens.getPrompt('support-bot');
// prompt.template, prompt.model, prompt.version
```

A prompt is kept for a minute. If TraceLens can't be reached, the last version fetched is used.

## Sending and shutting down

Events are sent in batches every 2 seconds. If the server can't be reached, they are kept and sent again later, waiting longer after each failure.

If the server refuses a batch, for example because of a wrong API key or an event it finds invalid, the batch isn't sent again, and the server's reason is logged:

```
[tracelens] Server rejected 1 events (HTTP 400): 1 event is not valid, so none were accepted. First: events[0].data.timestamp is required
```

What's left is sent when a Node.js app ends on its own. Call `shutdown()` before exiting in these cases:

- scripts and serverless functions
- apps stopped with Ctrl+C or a signal

```js
await tracelens.shutdown(); // Waits up to 10 seconds
```

`flush()` sends what's waiting now.

| Option | Default | What it does |
|---|---|---|
| `apiKey` | | Your project's API key |
| `endpoint` | | The address of the TraceLens ingest API |
| `flushIntervalMs` | `2000` | How often to send |
| `batchSize` | `20` | Send at once when this many events are waiting |
| `maxQueueSize` | `10000` | Events kept while the server can't be reached. The oldest are dropped after that. |

## License

MIT
