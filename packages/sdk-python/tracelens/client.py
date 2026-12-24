"""The TraceLens client: records traces and their steps, and sends them in the background."""

from __future__ import annotations

import atexit
import json
import logging
import os
import random
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import weakref
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Union

logger = logging.getLogger("tracelens")

DEFAULT_ENDPOINT = "http://localhost:4000"

PROMPT_CACHE_SECONDS = 60.0
PROMPT_TIMEOUT_SECONDS = 5.0

SEND_TIMEOUT_SECONDS = 15.0
MAX_EVENTS_PER_REQUEST = 500  # The server accepts up to 1000
FIRST_RETRY_SECONDS = 1.0
LONGEST_RETRY_SECONDS = 60.0
SHUTDOWN_TIMEOUT_SECONDS = 10.0

Status = str  # "ok" or "error"


class TraceLensError(Exception):
    pass


@dataclass(frozen=True)
class Prompt:
    """The live version of a prompt saved in the dashboard."""

    name: str
    version: int
    template: str
    model: str


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _server_reason(err: urllib.error.HTTPError) -> str:
    """The "error" message in the server's JSON answer, if it sent one."""
    try:
        error = json.loads(err.read().decode("utf-8")).get("error")
        return error[:500] if isinstance(error, str) else ""
    except Exception:
        return ""


def _plain(value: Any) -> Any:
    """Makes a value safe to send as JSON, such as the OpenAI library's response objects."""

    def default(obj: Any) -> Any:
        for method in ("model_dump", "dict", "to_dict"):
            fn = getattr(obj, method, None)
            if callable(fn):
                try:
                    return fn()
                except Exception:
                    pass
        if isinstance(obj, (set, tuple, frozenset)):
            return list(obj)
        if isinstance(obj, bytes):
            return obj.decode("utf-8", errors="replace")
        if isinstance(obj, datetime):
            return obj.isoformat()
        if hasattr(obj, "__dict__"):
            return {k: v for k, v in vars(obj).items() if not k.startswith("_")}
        return str(obj)

    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    try:
        return json.loads(json.dumps(value, default=default))
    except Exception:
        return str(value)


def _usage_counts(usage: Any) -> Dict[str, int]:
    """Reads token counts from a dict or an object, with OpenAI's or TraceLens's names."""
    if usage is None:
        return {"prompt": 0, "completion": 0, "total": 0}

    def read(*names: str) -> Optional[int]:
        for name in names:
            value = usage.get(name) if isinstance(usage, dict) else getattr(usage, name, None)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                return int(value)
        return None

    prompt = read("prompt_tokens", "promptTokens", "input_tokens") or 0
    completion = read("completion_tokens", "completionTokens", "output_tokens") or 0
    total = read("total_tokens", "totalTokens")
    return {"prompt": prompt, "completion": completion, "total": total if total is not None else prompt + completion}


class Observation:
    """One step of a trace: an AI call, a tool call, a retrieval or any other part.

    Call end() when it is done, or use it in a with block, which ends it for you
    and marks it as an error if the block raises.
    """

    def __init__(
        self,
        trace: "Trace",
        type: str,
        name: str,
        model: Optional[str],
        input: Any,
        metadata: Optional[Dict[str, Any]],
        parent_span_id: Optional[str],
    ) -> None:
        self.span_id = str(uuid.uuid4())
        self._trace = trace
        self._type = type
        self._name = name
        self._model = model
        self._input = input
        self._metadata = metadata
        self._parent_span_id = parent_span_id
        self._started = _now_iso()
        self._start = time.monotonic()
        self._ended = False

    def end(self, output: Any = None, status: Status = "ok", usage: Any = None) -> None:
        """Records the step. usage takes prompt_tokens, completion_tokens and total_tokens."""
        if self._ended:
            return
        self._ended = True
        counts = _usage_counts(usage)
        self._trace._add_tokens(counts["total"])
        self._trace._client._enqueue(
            "observation",
            {
                "spanId": self.span_id,
                "traceId": self._trace.trace_id,
                "parentSpanId": self._parent_span_id,
                "type": self._type,
                "name": self._name,
                "model": self._model,
                "input": _plain(self._input),
                "output": _plain(output),
                "metadata": _plain(self._metadata),
                "promptTokens": counts["prompt"],
                "completionTokens": counts["completion"],
                "totalTokens": counts["total"],
                "status": status,
                "startTime": self._started,
                "endTime": _now_iso(),
                "latencyMs": round((time.monotonic() - self._start) * 1000, 3),
            },
        )

    def __enter__(self) -> "Observation":
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        if exc is not None:
            self.end(output=f"{exc_type.__name__}: {exc}", status="error")
        else:
            self.end()


class Trace:
    """One request to your AI app, with its steps.

    Call end() when it is done, or use it in a with block.
    """

    def __init__(
        self,
        client: "TraceLens",
        name: str,
        input: Any,
        user_id: Optional[str],
        session_id: Optional[str],
        metadata: Optional[Dict[str, Any]],
        tags: Optional[List[str]],
    ) -> None:
        self.trace_id = str(uuid.uuid4())
        self._client = client
        self._name = name
        self._input = input
        self._user_id = user_id
        self._session_id = session_id
        self._metadata = metadata
        self._tags = tags
        self._started = _now_iso()
        self._start = time.monotonic()
        self._tokens = 0
        self._lock = threading.Lock()
        self._ended = False

    def _add_tokens(self, count: int) -> None:
        with self._lock:
            self._tokens += count

    def span(
        self,
        name: str,
        type: str = "span",
        input: Any = None,
        metadata: Optional[Dict[str, Any]] = None,
        parent_span_id: Optional[str] = None,
    ) -> Observation:
        """Starts a step. type is "span", "tool" or "retrieval"."""
        return Observation(self, type, name, None, input, metadata, parent_span_id)

    def generation(
        self,
        name: str,
        model: str,
        input: Any = None,
        metadata: Optional[Dict[str, Any]] = None,
        parent_span_id: Optional[str] = None,
    ) -> Observation:
        """Starts an AI call step. Its tokens count towards the trace's cost."""
        return Observation(self, "generation", name, model, input, metadata, parent_span_id)

    def end(self, output: Any = None, status: Status = "ok") -> None:
        if self._ended:
            return
        self._ended = True
        self._client._enqueue(
            "trace",
            {
                "traceId": self.trace_id,
                "name": self._name,
                "userId": self._user_id,
                "sessionId": self._session_id,
                "input": _plain(self._input),
                "output": _plain(output),
                "metadata": _plain(self._metadata),
                "tags": list(self._tags) if self._tags else None,
                "status": status,
                "totalTokens": self._tokens,
                "latencyMs": round((time.monotonic() - self._start) * 1000, 3),
                "timestamp": self._started,
            },
        )

    def __enter__(self) -> "Trace":
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        if exc is not None:
            self.end(output=f"{exc_type.__name__}: {exc}", status="error")
        else:
            self.end()


class TraceLens:
    """Sends traces to TraceLens.

        tracelens = TraceLens(api_key="tl_...")

    api_key and endpoint default to the TRACELENS_API_KEY and TRACELENS_ENDPOINT
    environment variables. Traces are sent in the background every flush_interval
    seconds. If TraceLens cannot be reached they are kept, up to max_queue_size
    events, and sent again later. What is left is sent when the program ends.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        endpoint: Optional[str] = None,
        flush_interval: float = 2.0,
        batch_size: int = 20,
        max_queue_size: int = 10_000,
    ) -> None:
        api_key = api_key or os.environ.get("TRACELENS_API_KEY")
        if not api_key:
            raise TraceLensError("Pass api_key or set the TRACELENS_API_KEY environment variable")
        self._api_key = api_key
        self._endpoint = (endpoint or os.environ.get("TRACELENS_ENDPOINT") or DEFAULT_ENDPOINT).rstrip("/")
        self._flush_interval = flush_interval
        self._batch_size = batch_size
        self._max_queue_size = max_queue_size

        self._queue: List[Dict[str, Any]] = []
        self._queue_lock = threading.Lock()
        self._send_lock = threading.Lock()  # One request at a time
        self._wake = threading.Event()
        self._send_size = MAX_EVENTS_PER_REQUEST
        self._in_flight = 0
        self._failures = 0
        self._retry_at = 0.0
        self._dropped = 0
        self._stopped = False
        self._prompts: Dict[str, Dict[str, Any]] = {}

        self._thread = threading.Thread(target=self._run, name="tracelens-sender", daemon=True)
        self._thread.start()

        # Send what is left when the program ends. A weak reference, so the client can be freed.
        ref = weakref.ref(self)
        atexit.register(lambda: ref() is not None and ref().shutdown())  # type: ignore[union-attr]

    # ---------- Recording ----------

    def trace(
        self,
        name: str,
        input: Any = None,
        user_id: Optional[str] = None,
        session_id: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
        tags: Optional[List[str]] = None,
    ) -> Trace:
        """Starts a trace."""
        return Trace(self, name, input, user_id, session_id, metadata, tags)

    def _enqueue(self, kind: str, data: Dict[str, Any]) -> None:
        if self._stopped:
            return
        event = {"kind": kind, "data": {k: v for k, v in data.items() if v is not None}}
        with self._queue_lock:
            self._queue.append(event)
            # While the server cannot be reached, keep only the newest events
            extra = len(self._queue) - self._max_queue_size
            if extra > 0:
                del self._queue[:extra]
                if self._dropped == 0:
                    logger.warning(
                        "Over %d events are waiting to be sent; dropping the oldest", self._max_queue_size
                    )
                self._dropped += extra
            full = len(self._queue) >= self._batch_size
        if full:
            self._wake.set()

    # ---------- Prompts ----------

    def get_prompt(self, name: str) -> Prompt:
        """Gets the live version of a prompt saved in the dashboard.

        Kept for a minute, so a newly chosen live version can take that long to arrive.
        If TraceLens cannot be reached, the last version fetched is used.
        """
        cached = self._prompts.get(name)
        if cached and time.monotonic() < cached["fresh_until"]:
            return cached["prompt"]

        url = f"{self._endpoint}/v1/prompts/{urllib.parse.quote(name, safe='')}"
        request = urllib.request.Request(url, headers={"x-api-key": self._api_key})
        try:
            try:
                with urllib.request.urlopen(request, timeout=PROMPT_TIMEOUT_SECONDS) as res:
                    body = json.loads(res.read().decode("utf-8"))
            except urllib.error.HTTPError as err:
                try:
                    reason = json.loads(err.read().decode("utf-8")).get("error")
                except Exception:
                    reason = None
                raise TraceLensError(reason or f"HTTP {err.code}") from None
            p = body.get("prompt") if isinstance(body, dict) else None
            if not isinstance(p, dict):
                raise TraceLensError("No prompt in the answer")
            prompt = Prompt(name=p["name"], version=int(p["version"]), template=p["template"], model=p["model"])
        except Exception as err:
            if not cached:
                raise TraceLensError(f'Could not get prompt "{name}": {err}') from err
            # Keep the app working with the last known version, and ask again in a minute
            logger.warning('Could not refresh prompt "%s", using v%d: %s', name, cached["prompt"].version, err)
            cached["fresh_until"] = time.monotonic() + PROMPT_CACHE_SECONDS
            return cached["prompt"]

        self._prompts[name] = {"prompt": prompt, "fresh_until": time.monotonic() + PROMPT_CACHE_SECONDS}
        return prompt

    # ---------- Sending ----------

    def _run(self) -> None:
        while not self._stopped:
            self._wake.wait(self._flush_interval)
            self._wake.clear()
            if self._stopped:
                break
            try:
                self.flush()
            except Exception:  # Never stop the sender
                logger.exception("Sending traces failed")

    def flush(self) -> None:
        """Sends the waiting events now. Events the server could not take stay queued
        and are tried again later, waiting longer after each failure."""
        with self._send_lock:
            while True:
                with self._queue_lock:
                    if not self._queue or time.monotonic() < self._retry_at:
                        return
                    batch = self._queue[: self._send_size]
                    del self._queue[: self._send_size]
                    self._in_flight = len(batch)
                try:
                    result = self._send(batch)
                finally:
                    self._in_flight = 0
                self._handle(batch, result)

    def _handle(self, batch: List[Dict[str, Any]], result: Union[str, Dict[str, Any]]) -> None:
        if result == "sent":
            if self._failures > 0 or self._dropped > 0:
                lost = f"; {self._dropped} older events were dropped while waiting" if self._dropped else ""
                logger.warning("Sending traces works again%s", lost)
            self._failures = 0
            self._dropped = 0
            self._send_size = min(MAX_EVENTS_PER_REQUEST, self._send_size * 2)
        elif result == "too-large" and len(batch) > 1:
            # Send it again in smaller parts
            with self._queue_lock:
                self._queue[:0] = batch
            self._send_size = (len(batch) + 1) // 2
        elif result in ("too-large", "rejected"):
            pass  # Sending again would fail the same way
        else:
            with self._queue_lock:
                self._queue[:0] = batch
            self._failures += 1
            backoff = min(LONGEST_RETRY_SECONDS, FIRST_RETRY_SECONDS * 2 ** (self._failures - 1))
            # Some randomness, so many apps do not all retry at the same moment
            wait = max(result.get("retry_after") or 0.0, backoff * (0.5 + random.random() / 2))
            self._retry_at = time.monotonic() + wait
            if self._failures == 1:
                logger.warning("Could not send traces (%s); trying again", result["reason"])

    def _send(self, batch: List[Dict[str, Any]]) -> Union[str, Dict[str, Any]]:
        body = json.dumps({"events": batch}).encode("utf-8")
        request = urllib.request.Request(
            f"{self._endpoint}/v1/traces",
            data=body,
            method="POST",
            headers={"Content-Type": "application/json", "x-api-key": self._api_key},
        )
        try:
            with urllib.request.urlopen(request, timeout=SEND_TIMEOUT_SECONDS):
                return "sent"
        except urllib.error.HTTPError as err:
            status = err.code
            if status == 413:
                return "too-large"
            if status in (408, 429) or status >= 500:
                try:
                    retry_after = float(err.headers.get("Retry-After") or 0)
                except ValueError:
                    retry_after = 0.0
                return {"reason": "server busy" if status == 429 else f"HTTP {status}", "retry_after": retry_after}
            # Such as a wrong API key, or an event the server found invalid. Its answer says why.
            reason = _server_reason(err)
            logger.error("Server rejected %d events (HTTP %d)%s", len(batch), status, f": {reason}" if reason else "")
            return "rejected"
        except Exception as err:
            # Never crash the app on network errors
            timed_out = isinstance(err, TimeoutError) or "timed out" in str(err)
            return {"reason": "no answer" if timed_out else "server not reachable"}

    def shutdown(self, timeout: float = SHUTDOWN_TIMEOUT_SECONDS) -> None:
        """Stops recording and sends what is left, trying for up to timeout seconds."""
        if self._stopped:
            return
        self._stopped = True
        self._wake.set()
        deadline = time.monotonic() + timeout

        def send_rest() -> None:
            while self._queue and time.monotonic() < deadline:
                wait = min(self._retry_at, deadline) - time.monotonic()
                if wait > 0:
                    time.sleep(wait)
                self.flush()

        # In a thread, so a slow server cannot hold the program past the deadline
        worker = threading.Thread(target=send_rest, name="tracelens-shutdown", daemon=True)
        worker.start()
        worker.join(max(0.0, deadline - time.monotonic()))

        unsent = len(self._queue) + self._in_flight
        if unsent > 0:
            logger.warning("%d events were not sent before shutdown", unsent)


def init(
    api_key: Optional[str] = None,
    endpoint: Optional[str] = None,
    flush_interval: float = 2.0,
    batch_size: int = 20,
    max_queue_size: int = 10_000,
) -> TraceLens:
    """Same as TraceLens(...), named like the JavaScript SDK's init()."""
    return TraceLens(api_key, endpoint, flush_interval, batch_size, max_queue_size)
