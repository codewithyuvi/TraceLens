# TraceLens SDK for Python

Send traces of your AI app to [TraceLens](https://github.com/codewithyuvi/TraceLens): every model call with its input, output, tokens, cost, time and errors. Works with Python 3.9 and later, with no other packages needed.

## Install

```bash
pip install yuvrajbansal30-tracelens
pip install "yuvrajbansal30-tracelens[openai]"  # also installs the OpenAI library
```

In your code, import it as `tracelens`. You need a TraceLens server and a project API key, which you create on the **API keys** page of the dashboard.

## Automatic tracing for OpenAI

```python
from openai import OpenAI
from tracelens import TraceLens, observe_openai

tracelens = TraceLens(api_key="tl_...", endpoint="http://localhost:4000")
ai = observe_openai(OpenAI(), tracelens)

answer = ai.chat.completions.create(
    model="gpt-4o-mini",
    messages=[{"role": "user", "content": "What is Kafka?"}],
)
```

Every chat call is recorded with its messages, answer, model, tokens, time and errors.
Your code gets exactly the same answer as without the wrapper.

- Works with `OpenAI` and `AsyncOpenAI`, and with OpenAI-style APIs such as Gemini's.
- Streamed answers are recorded as you loop over them. Pass `stream_options={"include_usage": True}` to get their token counts.
- Options: `trace_name`, `user_id`, `session_id`, `tags`, `metadata`, `generation_name`.
- Pass `parent=trace` to record calls as steps of your own trace instead of one trace each.

## Your own traces

```python
with tracelens.trace("answer-question", input=question, user_id="u1") as trace:
    with trace.span("look-up-order", type="tool", input=order_id) as tool:
        order = find_order(order_id)
        tool.end(output=order)

    gen = trace.generation("answer", model="gpt-4o-mini", input=messages)
    reply = call_your_model(messages)
    gen.end(output=reply.text, usage={"prompt_tokens": 120, "completion_tokens": 40})

    trace.end(output=reply.text)
```

- A `with` block ends the trace or step for you, and marks it as an error if the block raises.
- Without `with`, call `end()` yourself.
- Step types: `span`, `tool`, `retrieval`, and `generation` for AI calls. A generation's tokens count towards cost.

## Prompts

```python
prompt = tracelens.get_prompt("support-bot")  # The live version from the dashboard
print(prompt.version, prompt.model, prompt.template)
```

It is kept for a minute. If TraceLens cannot be reached, the last version fetched is used.

## Settings

| Setting | Default | |
|---|---|---|
| `api_key` | `TRACELENS_API_KEY` | Your project's API key |
| `endpoint` | `TRACELENS_ENDPOINT`, else `http://localhost:4000` | The ingest API |
| `flush_interval` | `2.0` | Seconds between sends |
| `batch_size` | `20` | Send early when this many events are waiting |
| `max_queue_size` | `10000` | Events kept while TraceLens cannot be reached |

## Sending

Traces are sent in the background, so your app never waits for TraceLens.

- If TraceLens is down or busy, traces are kept and sent again later, waiting longer each time.
- If TraceLens refuses a batch, for example because of a wrong API key or an event it finds invalid, the batch isn't sent again, and the server's reason is logged.
- What is left is sent when the program ends.
- Call `tracelens.shutdown()` yourself in serverless functions, and in apps stopped by a signal such as SIGTERM (for example by Docker). It tries for up to 10 seconds.
- Problems are logged with Python's `logging`, under the name `tracelens`.

## Tests

```bash
cd packages/sdk-python
python -m unittest discover tests
```

## License

MIT
