import json
import os
import subprocess
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from tracelens import Prompt, TraceLens, TraceLensError  # noqa: E402


class FakeServer:
    """A stand-in for the ingest API that can fail in chosen ways."""

    def __init__(self) -> None:
        self.mode = "ok"
        self.events = []
        self.requests = []
        self.prompt_calls = 0
        self.port = 0
        self.server = None
        self.start()

    def start(self) -> None:
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def answer(self, status, body=b"{}", headers=None):
                self.send_response(status)
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                fake.prompt_calls += 1
                if fake.mode == "503":
                    return self.answer(503)
                if self.path == "/v1/prompts/support%20bot" and self.headers.get("x-api-key") == "k":
                    prompt = {"name": "support bot", "version": 3, "template": "Hi {{name}}", "model": "gpt-4o-mini"}
                    return self.answer(200, json.dumps({"prompt": prompt}).encode())
                return self.answer(404, b'{"error":"No live version of prompt"}')

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                count = len(body["events"])
                fake.requests.append((fake.mode, count))
                if fake.mode == "503":
                    return self.answer(503)
                if fake.mode == "429":
                    return self.answer(429, headers={"Retry-After": "1"})
                if fake.mode == "401":
                    return self.answer(401, b'{"error":"Invalid API key"}')
                if fake.mode == "400":
                    reason = "1 event is not valid, so none were accepted. First: events[0].data.timestamp is required"
                    return self.answer(400, json.dumps({"error": reason}).encode())
                if fake.mode == "400-long":
                    return self.answer(400, json.dumps({"error": "x" * 2000}).encode())
                if fake.mode == "403-text":
                    return self.answer(403, b"Forbidden")
                if fake.mode == "small" and count > 4:
                    return self.answer(413)
                if fake.mode == "slow":
                    time.sleep(5)
                    return self.answer(202)
                fake.events.extend(body["events"])
                self.answer(202)

        self.server = ThreadingHTTPServer(("127.0.0.1", self.port), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def traces(self):
        return [e["data"] for e in self.events if e["kind"] == "trace"]

    def steps(self):
        return [e["data"] for e in self.events if e["kind"] == "observation"]


def wait_for(check, timeout=10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if check():
            return True
        time.sleep(0.05)
    return False


class Usage:
    prompt_tokens = 7
    completion_tokens = 3
    total_tokens = 10


class Answer:
    """Like the OpenAI library's response objects."""

    def model_dump(self):
        return {"text": "from model_dump"}


class ClientTest(unittest.TestCase):
    def setUp(self):
        self.server = FakeServer()
        self.clients = []

    def tearDown(self):
        for c in self.clients:
            c.shutdown(timeout=1)
        self.server.stop()

    def client(self, **kwargs):
        c = TraceLens(api_key="k", endpoint=self.server.url + "/", flush_interval=0.1, **kwargs)
        self.clients.append(c)
        return c

    def test_records_a_trace_with_steps(self):
        tl = self.client()
        trace = tl.trace("answer", input="Q?", user_id="u1", session_id="s1", tags=["a"], metadata={"v": 1})
        tool = trace.span("look-up", type="tool", input={"id": 5})
        tool.end(output=Answer())
        gen = trace.generation("chat", model="gpt-4o-mini", input=[{"role": "user", "content": "Q?"}], parent_span_id=tool.span_id)
        gen.end(output="A", usage=Usage())
        gen2 = trace.generation("chat2", model="gpt-4o")
        gen2.end(usage={"prompt_tokens": 1, "completion_tokens": 1})
        trace.end(output="A")
        tl.flush()

        [t] = self.server.traces()
        self.assertEqual(
            {k: t[k] for k in ("name", "input", "output", "userId", "sessionId", "tags", "metadata", "status", "totalTokens")},
            {"name": "answer", "input": "Q?", "output": "A", "userId": "u1", "sessionId": "s1", "tags": ["a"],
             "metadata": {"v": 1}, "status": "ok", "totalTokens": 12},
        )
        self.assertRegex(t["timestamp"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")
        steps = {s["name"]: s for s in self.server.steps()}
        self.assertEqual(steps["look-up"]["type"], "tool")
        self.assertEqual(steps["look-up"]["output"], {"text": "from model_dump"})
        self.assertNotIn("parentSpanId", steps["look-up"])
        self.assertEqual(steps["chat"]["parentSpanId"], tool.span_id)
        self.assertEqual(
            [steps["chat"][k] for k in ("model", "promptTokens", "completionTokens", "totalTokens", "traceId")],
            ["gpt-4o-mini", 7, 3, 10, trace.trace_id],
        )
        self.assertEqual(steps["chat2"]["totalTokens"], 2)
        self.assertGreaterEqual(steps["chat"]["latencyMs"], 0)

    def test_with_blocks_end_steps_and_mark_errors(self):
        tl = self.client()
        with self.assertRaises(ValueError):
            with tl.trace("job") as trace:
                with trace.span("ok-step"):
                    pass
                with trace.span("bad-step"):
                    raise ValueError("boom")
        tl.flush()
        self.assertEqual(self.server.traces()[0]["status"], "error")
        self.assertEqual(self.server.traces()[0]["output"], "ValueError: boom")
        self.assertEqual({s["name"]: s["status"] for s in self.server.steps()}, {"ok-step": "ok", "bad-step": "error"})

    def test_ending_twice_records_once(self):
        tl = self.client()
        trace = tl.trace("once")
        trace.end()
        trace.end(output="again")
        tl.flush()
        self.assertEqual(len(self.server.traces()), 1)

    def test_retries_after_server_errors(self):
        self.server.mode = "503"
        tl = self.client()
        tl.trace("retry").end()
        self.assertTrue(wait_for(lambda: len(self.server.requests) >= 2))
        self.server.mode = "ok"
        self.assertTrue(wait_for(lambda: self.server.traces()))
        self.assertEqual(self.server.traces()[0]["name"], "retry")

    def test_waits_as_long_as_a_busy_server_asks(self):
        self.server.mode = "429"
        tl = self.client()
        tl.trace("busy").end()
        self.assertTrue(wait_for(lambda: self.server.requests))
        busy_at = time.monotonic()
        self.server.mode = "ok"
        self.assertTrue(wait_for(lambda: self.server.traces()))
        self.assertGreaterEqual(time.monotonic() - busy_at, 0.9)

    def test_splits_batches_the_server_finds_too_large(self):
        self.server.mode = "small"
        tl = self.client()
        for i in range(11):
            tl.trace(f"t{i}").end()
        tl.flush()
        self.assertEqual(sorted(t["name"] for t in self.server.traces()), sorted(f"t{i}" for i in range(11)))

    def test_drops_events_with_a_wrong_key_and_keeps_going(self):
        self.server.mode = "401"
        tl = self.client()
        tl.trace("rejected").end()
        with self.assertLogs("tracelens", "ERROR") as logs:
            tl.flush()
        self.assertEqual(logs.records[0].getMessage(), "Server rejected 1 events (HTTP 401): Invalid API key")
        self.server.mode = "ok"
        tl.trace("after").end()
        tl.flush()
        self.assertEqual([t["name"] for t in self.server.traces()], ["after"])

    def test_logs_why_the_server_refused_a_batch(self):
        self.server.mode = "400"
        tl = self.client()
        tl.trace("bad").end()
        with self.assertLogs("tracelens", "ERROR") as logs:
            tl.flush()
        self.assertEqual(
            logs.records[0].getMessage(),
            "Server rejected 1 events (HTTP 400): 1 event is not valid, so none were accepted."
            " First: events[0].data.timestamp is required",
        )
        # Not sent again: it would fail the same way
        tl.flush()
        self.assertEqual(self.server.requests, [("400", 1)])

    def test_cuts_a_long_reason_and_handles_an_answer_without_one(self):
        tl = self.client()
        for mode, expected in [
            ("400-long", "Server rejected 1 events (HTTP 400): " + "x" * 500),
            ("403-text", "Server rejected 1 events (HTTP 403)"),
        ]:
            self.server.mode = mode
            tl.trace(mode).end()
            with self.assertLogs("tracelens", "ERROR") as logs:
                tl.flush()
            self.assertEqual(logs.records[0].getMessage(), expected)

    def test_keeps_traces_while_the_server_is_down(self):
        self.server.stop()
        tl = self.client()
        with self.assertLogs("tracelens", "WARNING") as logs:
            tl.trace("while-down").end()
            self.assertTrue(wait_for(lambda: tl._failures > 0))
            self.server.start()
            self.assertTrue(wait_for(lambda: self.server.traces(), timeout=15))
            # The server has the traces before the client reads its answer and logs "works again"
            self.assertTrue(wait_for(lambda: tl._failures == 0, timeout=5))
        self.assertTrue(any("server not reachable" in m for m in logs.output))
        self.assertTrue(any("works again" in m for m in logs.output))

    def test_keeps_only_the_newest_events_when_full(self):
        self.server.stop()
        tl = self.client(max_queue_size=3)
        with self.assertLogs("tracelens", "WARNING"):
            for i in range(5):
                tl.trace(f"t{i}").end()
        self.server.start()
        self.assertTrue(wait_for(lambda: len(self.server.traces()) == 3, timeout=15))
        self.assertEqual([t["name"] for t in self.server.traces()], ["t2", "t3", "t4"])

    def test_shutdown_gives_up_at_its_time_limit(self):
        self.server.mode = "slow"
        tl = self.client()
        tl.trace("slow").end()
        started = time.monotonic()
        with self.assertLogs("tracelens", "WARNING") as logs:
            tl.shutdown(timeout=1)
        self.assertLess(time.monotonic() - started, 2)
        self.assertIn("1 events were not sent", logs.output[-1])
        tl.trace("after-shutdown").end()  # Ignored

    def test_sends_what_is_left_when_the_program_ends(self):
        code = (
            "import sys; sys.path.insert(0, %r)\n"
            "from tracelens import TraceLens\n"
            "tl = TraceLens(api_key='k', endpoint=%r)\n"
            "tl.trace('at-exit').end()\n"
        ) % (os.path.join(os.path.dirname(__file__), ".."), self.server.url)
        subprocess.run([sys.executable, "-c", code], check=True, timeout=30)
        self.assertEqual([t["name"] for t in self.server.traces()], ["at-exit"])

    def test_get_prompt(self):
        tl = self.client()
        prompt = tl.get_prompt("support bot")
        self.assertEqual(prompt, Prompt(name="support bot", version=3, template="Hi {{name}}", model="gpt-4o-mini"))
        tl.get_prompt("support bot")
        self.assertEqual(self.server.prompt_calls, 1)  # Kept for a minute

        # When TraceLens fails later, the last version is used
        tl._prompts["support bot"]["fresh_until"] = 0
        self.server.mode = "503"
        with self.assertLogs("tracelens", "WARNING"):
            self.assertEqual(tl.get_prompt("support bot").version, 3)

        with self.assertRaisesRegex(TraceLensError, "No live version"):
            self.server.mode = "ok"
            tl.get_prompt("missing")

    def test_needs_an_api_key(self):
        old = os.environ.pop("TRACELENS_API_KEY", None)
        try:
            with self.assertRaises(TraceLensError):
                TraceLens()
            os.environ["TRACELENS_API_KEY"] = "from-env"
            tl = TraceLens(endpoint=self.server.url)
            self.clients.append(tl)
            self.assertEqual(tl._api_key, "from-env")
        finally:
            os.environ.pop("TRACELENS_API_KEY", None)
            if old is not None:
                os.environ["TRACELENS_API_KEY"] = old


if __name__ == "__main__":
    unittest.main()
