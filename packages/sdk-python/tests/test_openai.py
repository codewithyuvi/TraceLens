import asyncio
import functools
import os
import sys
import unittest
from types import SimpleNamespace as NS

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from tracelens import TraceLens, observe_openai  # noqa: E402


class Recorder(TraceLens):
    """Keeps events in a list instead of sending them."""

    def __init__(self):
        super().__init__(api_key="k", endpoint="http://127.0.0.1:9", flush_interval=3600)
        self.events = []

    def _enqueue(self, kind, data):
        self.events.append((kind, {k: v for k, v in data.items() if v is not None}))

    def traces(self):
        return [d for k, d in self.events if k == "trace"]

    def steps(self):
        return [d for k, d in self.events if k == "observation"]


class Message:
    """Like the OpenAI library's message objects."""

    def __init__(self, content, tool_calls=None):
        self.role = "assistant"
        self.content = content
        self.tool_calls = tool_calls

    def model_dump(self, exclude_none=False):
        data = {"role": self.role, "content": self.content, "tool_calls": self.tool_calls}
        return {k: v for k, v in data.items() if v is not None} if exclude_none else data


def completion(text="Answer", tool_calls=None):
    usage = NS(prompt_tokens=10, completion_tokens=5, total_tokens=15)
    return NS(choices=[NS(message=Message(text, tool_calls))], usage=usage)


def chunk(content=None, tool=None, usage=None):
    choices = [] if usage else [NS(index=0, delta=NS(content=content, tool_calls=tool))]
    return NS(choices=choices, usage=usage)


class Stream:
    def __init__(self, chunks, fail_after=None):
        self.chunks = chunks
        self.fail_after = fail_after
        self.closed = False
        self.response = "raw response"

    def __iter__(self):
        for i, c in enumerate(self.chunks):
            if self.fail_after is not None and i == self.fail_after:
                raise ConnectionError("stream broke")
            yield c

    def close(self):
        self.closed = True


class AsyncStream:
    def __init__(self, chunks):
        self.chunks = chunks

    async def __aiter__(self):
        for c in self.chunks:
            yield c


STREAM = [chunk("Red, "), chunk("blue"), chunk(usage=NS(prompt_tokens=4, completion_tokens=2, total_tokens=6))]


class Completions:
    def __init__(self):
        self.calls = []

    def create(self, **params):
        self.calls.append(params)
        if params["model"] == "missing":
            raise LookupError("Error code: 404")
        if params.get("stream"):
            return Stream(STREAM, fail_after=params.get("fail_after"))
        if params.get("tools"):
            return completion(None, [{"id": "1", "type": "function", "function": {"name": "f", "arguments": "{}"}}])
        return completion()

    def other(self):
        return "untouched"


class AsyncCompletions:
    async def create(self, **params):
        if params["model"] == "missing":
            raise LookupError("Error code: 404")
        return AsyncStream(STREAM) if params.get("stream") else completion("Async answer")


def plain_wrapper(fn):
    """Like the OpenAI library's decorators: a plain function that returns a coroutine."""

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        return fn(*args, **kwargs)

    return wrapper


class DecoratedAsyncCompletions:
    @plain_wrapper
    async def create(self, **params):
        return completion("Decorated answer")


class Client:
    def __init__(self, completions=None):
        self.chat = NS(completions=completions or Completions())
        self.models = NS(list=lambda: ["gpt-4o-mini"])
        self.api_key = "secret"

    def with_options(self, **options):
        return Client(self.chat.completions)


ASK = [{"role": "system", "content": "Be brief."}, {"role": "user", "content": "What is Kafka?"}]


class ObserveOpenAITest(unittest.TestCase):
    def setUp(self):
        self.tl = Recorder()

    def tearDown(self):
        self.tl.shutdown(timeout=0)

    def test_records_a_call_as_a_trace_and_a_step(self):
        ai = observe_openai(Client(), self.tl, trace_name="demo", user_id="u1", tags=["x"])
        result = ai.chat.completions.create(model="gpt-4o-mini", messages=ASK, temperature=0)
        self.assertEqual(result.choices[0].message.content, "Answer")
        [trace], [step] = self.tl.traces(), self.tl.steps()
        self.assertEqual(
            [trace[k] for k in ("name", "input", "output", "userId", "tags", "status", "totalTokens")],
            ["demo", "What is Kafka?", "Answer", "u1", ["x"], "ok", 15],
        )
        self.assertEqual(
            [step[k] for k in ("type", "name", "model", "input", "output", "metadata", "promptTokens", "completionTokens")],
            ["generation", "chat", "gpt-4o-mini", ASK, "Answer", {"temperature": 0}, 10, 5],
        )

    def test_keeps_a_tool_call_answer_whole(self):
        ai = observe_openai(Client(), self.tl)
        ai.chat.completions.create(model="gpt-4o", messages=ASK, tools=[{"type": "function"}])
        output = self.tl.steps()[0]["output"]
        self.assertEqual(output["tool_calls"][0]["function"]["name"], "f")

    def test_records_errors_and_still_raises_them(self):
        ai = observe_openai(Client(), self.tl)
        with self.assertRaisesRegex(LookupError, "404"):
            ai.chat.completions.create(model="missing", messages=ASK)
        self.assertEqual(self.tl.steps()[0]["status"], "error")
        self.assertEqual(self.tl.traces()[0]["output"], "LookupError: Error code: 404")

    def test_records_a_stream_as_it_is_read(self):
        ai = observe_openai(Client(), self.tl)
        stream = ai.chat.completions.create(model="gpt-4o", messages=ASK, stream=True)
        self.assertEqual(self.tl.events, [])  # Nothing until it is read
        self.assertEqual(stream.response, "raw response")  # Other parts pass through
        text = "".join(c.choices[0].delta.content for c in stream if c.choices)
        self.assertEqual(text, "Red, blue")
        step = self.tl.steps()[0]
        self.assertEqual([step["output"], step["totalTokens"], step["status"]], ["Red, blue", 6, "ok"])

    def test_records_a_stream_stopped_early(self):
        ai = observe_openai(Client(), self.tl)
        with ai.chat.completions.create(model="gpt-4o", messages=ASK, stream=True) as stream:
            for c in stream:
                break
        self.assertEqual(self.tl.steps()[0]["output"], "Red, ")

    def test_records_a_stream_that_breaks(self):
        ai = observe_openai(Client(), self.tl)
        stream = ai.chat.completions.create(model="gpt-4o", messages=ASK, stream=True, fail_after=1)
        with self.assertRaises(ConnectionError):
            list(stream)
        self.assertEqual(self.tl.steps()[0]["status"], "error")

    def test_joins_streamed_tool_calls(self):
        parts = [
            chunk(tool=[NS(index=0, id="c1", type="function", function=NS(name="get_", arguments='{"a"'))]),
            chunk(tool=[NS(index=0, id=None, type=None, function=NS(name="weather", arguments=":1}"))]),
        ]
        completions = Completions()
        completions.create = lambda **p: Stream(parts)
        ai = observe_openai(Client(completions), self.tl)
        list(ai.chat.completions.create(model="gpt-4o", messages=ASK, stream=True))
        call = self.tl.steps()[0]["output"]["tool_calls"][0]
        self.assertEqual(call, {"id": "c1", "type": "function", "function": {"name": "get_weather", "arguments": '{"a":1}'}})

    def test_async_calls_and_streams(self):
        ai = observe_openai(Client(AsyncCompletions()), self.tl)

        async def run():
            answer = await ai.chat.completions.create(model="gpt-4o", messages=ASK)
            stream = await ai.chat.completions.create(model="gpt-4o", messages=ASK, stream=True)
            text = "".join([c.choices[0].delta.content async for c in stream if c.choices])
            with self.assertRaises(LookupError):
                await ai.chat.completions.create(model="missing", messages=ASK)
            return answer.choices[0].message.content, text

        self.assertEqual(asyncio.run(run()), ("Async answer", "Red, blue"))
        self.assertEqual(
            [(s["output"], s["status"]) for s in self.tl.steps()],
            [("Async answer", "ok"), ("Red, blue", "ok"), ("LookupError: Error code: 404", "error")],
        )

    def test_async_create_wrapped_in_a_plain_function(self):
        ai = observe_openai(Client(DecoratedAsyncCompletions()), self.tl)
        answer = asyncio.run(ai.chat.completions.create(model="gpt-4o", messages=ASK))
        self.assertEqual(answer.choices[0].message.content, "Decorated answer")
        self.assertEqual(self.tl.steps()[0]["output"], "Decorated answer")

    def test_adds_calls_to_a_parent_trace(self):
        parent = self.tl.trace("pipeline")
        ai = observe_openai(Client(), self.tl, parent=parent, generation_name="answer")
        ai.chat.completions.create(model="gpt-4o", messages=ASK)
        ai.chat.completions.create(model="gpt-4o", messages=ASK)
        self.assertEqual(self.tl.traces(), [])  # The app ends the parent itself
        self.assertEqual([(s["name"], s["traceId"]) for s in self.tl.steps()], [("answer", parent.trace_id)] * 2)
        parent.end()
        self.assertEqual(self.tl.traces()[0]["totalTokens"], 30)

    def test_everything_else_passes_through(self):
        client = Client()
        ai = observe_openai(client, self.tl)
        self.assertEqual(ai.models.list(), ["gpt-4o-mini"])
        self.assertEqual(ai.chat.completions.other(), "untouched")
        ai.api_key = "changed"
        self.assertEqual(client.api_key, "changed")
        ai.with_options(timeout=5).chat.completions.create(model="gpt-4o", messages=ASK)
        self.assertEqual(len(self.tl.steps()), 1)  # Calls through with_options are recorded too

    def test_a_recording_failure_never_breaks_the_call(self):
        def broken(*args, **kwargs):
            raise RuntimeError("recorder broke")

        self.tl.trace = broken
        ai = observe_openai(Client(), self.tl)
        with self.assertLogs("tracelens", "ERROR"):
            result = ai.chat.completions.create(model="gpt-4o", messages=ASK)
        self.assertEqual(result.choices[0].message.content, "Answer")


if __name__ == "__main__":
    unittest.main()
