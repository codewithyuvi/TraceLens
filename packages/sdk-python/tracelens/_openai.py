"""Automatic tracing for the OpenAI library (and OpenAI-style APIs such as Gemini's)."""

from __future__ import annotations

import inspect
import logging
from typing import Any, Dict, List, Optional, TypeVar

from .client import Observation, Trace, TraceLens

logger = logging.getLogger("tracelens")

T = TypeVar("T")


def observe_openai(
    client: T,
    tracelens: TraceLens,
    *,
    parent: Optional[Trace] = None,
    trace_name: str = "openai-chat",
    user_id: Optional[str] = None,
    session_id: Optional[str] = None,
    tags: Optional[List[str]] = None,
    metadata: Optional[Dict[str, Any]] = None,
    generation_name: str = "chat",
) -> T:
    """Records every chat call made through an OpenAI client, with its input, output,
    model, tokens, time and errors. Returns a client to use in place of the original.

        ai = observe_openai(OpenAI(), tracelens)

    Works with OpenAI and AsyncOpenAI. Each call gets its own trace, unless parent is
    given: then each call is a step of that trace. Streams are recorded as you loop
    over them; pass stream_options={"include_usage": True} to get their token counts.
    """
    options = {
        "parent": parent,
        "trace_name": trace_name,
        "user_id": user_id,
        "session_id": session_id,
        "tags": tags,
        "metadata": metadata,
        "generation_name": generation_name,
    }
    return _Passthrough(client, tracelens, options, "")  # type: ignore[return-value]


class _Passthrough:
    """Passes everything to the wrapped object, except chat.completions.create."""

    def __init__(self, target: Any, tracelens: TraceLens, options: Dict[str, Any], path: str) -> None:
        object.__setattr__(self, "_target", target)
        object.__setattr__(self, "_tracelens", tracelens)
        object.__setattr__(self, "_options", options)
        object.__setattr__(self, "_path", path)

    def __getattr__(self, name: str) -> Any:
        value = getattr(self._target, name)
        at = f"{self._path}.{name}" if self._path else name
        if at == "chat.completions.create" and callable(value):
            return _observed_create(value, self._tracelens, self._options)
        if at in ("chat", "chat.completions"):
            return _Passthrough(value, self._tracelens, self._options, at)
        if at == "with_options" and callable(value):
            # client.with_options(...) returns a new client, which is recorded too
            def with_options(*args: Any, **kwargs: Any) -> Any:
                return _Passthrough(value(*args, **kwargs), self._tracelens, self._options, "")

            return with_options
        return value

    def __setattr__(self, name: str, value: Any) -> None:
        setattr(self._target, name, value)

    def __repr__(self) -> str:
        return f"<observed {self._target!r}>"


def _observed_create(create: Any, tracelens: TraceLens, options: Dict[str, Any]) -> Any:
    if inspect.iscoroutinefunction(create):

        async def create_async(*args: Any, **kwargs: Any) -> Any:
            call = _start(kwargs, tracelens, options)
            try:
                result = await create(*args, **kwargs)
            except BaseException as err:
                if call:
                    call.failed(err)
                raise
            return _finish(call, kwargs, result)

        return create_async

    def create_sync(*args: Any, **kwargs: Any) -> Any:
        call = _start(kwargs, tracelens, options)
        try:
            result = create(*args, **kwargs)
        except BaseException as err:
            if call:
                call.failed(err)
            raise
        if inspect.isawaitable(result):
            # An async client whose create() is wrapped in a plain function
            return _finish_later(call, kwargs, result)
        return _finish(call, kwargs, result)

    return create_sync


async def _finish_later(call: Optional["_Call"], params: Dict[str, Any], pending: Any) -> Any:
    try:
        result = await pending
    except BaseException as err:
        if call:
            call.failed(err)
        raise
    return _finish(call, params, result)


def _start(params: Dict[str, Any], tracelens: TraceLens, options: Dict[str, Any]) -> Optional["_Call"]:
    try:
        return _Call(params, tracelens, options)
    except Exception:
        # Recording must never break the app's own call
        logger.exception("Could not record an OpenAI call")
        return None


def _finish(call: Optional["_Call"], params: Dict[str, Any], result: Any) -> Any:
    if call is None:
        return result
    if params.get("stream"):
        if hasattr(result, "__aiter__"):
            return _ObservedAsyncStream(result, call)
        if hasattr(result, "__iter__"):
            return _ObservedStream(result, call)
    call.finished(result)
    return result


def _get(obj: Any, name: str) -> Any:
    return obj.get(name) if isinstance(obj, dict) else getattr(obj, name, None)


def _safely(work: Any, *args: Any) -> None:
    try:
        work(*args)
    except Exception:
        logger.exception("Could not record an OpenAI call")


class _Call:
    """One chat call being recorded."""

    def __init__(self, params: Dict[str, Any], tracelens: TraceLens, options: Dict[str, Any]) -> None:
        settings = {k: v for k, v in params.items() if k not in ("messages", "model")}
        messages = params.get("messages")
        self._own_trace = options["parent"] is None
        self._trace: Trace = options["parent"] or tracelens.trace(
            name=options["trace_name"],
            input=_last_user_message(messages),
            user_id=options["user_id"],
            session_id=options["session_id"],
            tags=options["tags"],
            metadata=options["metadata"],
        )
        self._step: Observation = self._trace.generation(
            name=options["generation_name"],
            model=str(params.get("model") or "unknown"),
            input=messages,
            metadata=settings or None,
        )
        self._done = False

    def finished(self, completion: Any) -> None:
        def work() -> None:
            messages = [_get(c, "message") for c in (_get(completion, "choices") or [])]
            output = _simplify(messages[0]) if len(messages) == 1 else messages
            self.end(output, _get(completion, "usage"))

        _safely(work)

    def failed(self, err: BaseException) -> None:
        _safely(self.end, f"{type(err).__name__}: {err}", None, "error")

    def end(self, output: Any, usage: Any = None, status: str = "ok") -> None:
        if self._done:
            return
        self._done = True
        self._step.end(output=output, status=status, usage=usage)
        if self._own_trace:
            text = _get(output, "content") if isinstance(output, dict) else output
            self._trace.end(output=text, status=status)


class _StreamedAnswer:
    """Joins the pieces of a streamed answer."""

    def __init__(self) -> None:
        self.texts: Dict[int, str] = {}
        self.tool_calls: Dict[int, Dict[int, Dict[str, Any]]] = {}
        self.usage: Any = None

    def add(self, chunk: Any) -> None:
        if _get(chunk, "usage"):
            self.usage = _get(chunk, "usage")
        for choice in _get(chunk, "choices") or []:
            i = _get(choice, "index") or 0
            delta = _get(choice, "delta") or {}
            content = _get(delta, "content")
            if content:
                self.texts[i] = self.texts.get(i, "") + content
            for part in _get(delta, "tool_calls") or []:
                calls = self.tool_calls.setdefault(i, {})
                call = calls.setdefault(_get(part, "index") or 0, {"function": {"name": "", "arguments": ""}})
                if _get(part, "id"):
                    call["id"] = _get(part, "id")
                if _get(part, "type"):
                    call["type"] = _get(part, "type")
                fn = _get(part, "function")
                if fn is not None:
                    call["function"]["name"] += _get(fn, "name") or ""
                    call["function"]["arguments"] += _get(fn, "arguments") or ""

    def output(self) -> Any:
        indexes = sorted(set(self.texts) | set(self.tool_calls)) or [0]
        answers = []
        for i in indexes:
            message: Dict[str, Any] = {"role": "assistant", "content": self.texts.get(i)}
            if i in self.tool_calls:
                message["tool_calls"] = [self.tool_calls[i][k] for k in sorted(self.tool_calls[i])]
            answers.append(_simplify(message))
        return answers[0] if len(answers) == 1 else answers


class _ObservedStream:
    """A stream that records the answer while the app loops over it."""

    def __init__(self, stream: Any, call: _Call) -> None:
        self._stream = stream
        self._call = call
        self._answer = _StreamedAnswer()
        self._iterator: Any = None

    def __iter__(self) -> Any:
        return self

    def __next__(self) -> Any:
        if self._iterator is None:
            self._iterator = iter(self._stream)
        try:
            chunk = next(self._iterator)
        except StopIteration:
            self._done()
            raise
        except BaseException as err:
            self._call.failed(err)
            raise
        _safely(self._answer.add, chunk)
        return chunk

    def _done(self) -> None:
        _safely(lambda: self._call.end(self._answer.output(), self._answer.usage))

    def close(self) -> None:
        # Also when the app stops early: what arrived so far is recorded
        self._done()
        close = getattr(self._stream, "close", None)
        if callable(close):
            close()

    def __enter__(self) -> "_ObservedStream":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def __del__(self) -> None:
        # The app dropped the stream without finishing or closing it
        try:
            self._done()
        except Exception:
            pass

    def __getattr__(self, name: str) -> Any:
        return getattr(self._stream, name)


class _ObservedAsyncStream:
    """An async stream that records the answer while the app loops over it."""

    def __init__(self, stream: Any, call: _Call) -> None:
        self._stream = stream
        self._call = call
        self._answer = _StreamedAnswer()
        self._iterator: Any = None

    def __aiter__(self) -> Any:
        return self

    async def __anext__(self) -> Any:
        if self._iterator is None:
            self._iterator = self._stream.__aiter__()
        try:
            chunk = await self._iterator.__anext__()
        except StopAsyncIteration:
            self._done()
            raise
        except BaseException as err:
            self._call.failed(err)
            raise
        _safely(self._answer.add, chunk)
        return chunk

    def _done(self) -> None:
        _safely(lambda: self._call.end(self._answer.output(), self._answer.usage))

    async def close(self) -> None:
        self._done()
        close = getattr(self._stream, "close", None)
        if callable(close):
            result = close()
            if inspect.isawaitable(result):
                await result

    async def __aenter__(self) -> "_ObservedAsyncStream":
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.close()

    def __del__(self) -> None:
        try:
            self._done()
        except Exception:
            pass

    def __getattr__(self, name: str) -> Any:
        return getattr(self._stream, name)


def _plain_message(message: Any) -> Any:
    if message is None or isinstance(message, dict):
        return message
    dump = getattr(message, "model_dump", None)
    if callable(dump):
        try:
            return dump(exclude_none=True)
        except Exception:
            pass
    return message


def _simplify(message: Any) -> Any:
    """Plain text when the answer is only text, the whole message when it calls tools."""
    message = _plain_message(message)
    if message is None:
        return None
    content = _get(message, "content")
    if isinstance(content, str) and not _get(message, "tool_calls"):
        return content
    return message


def _last_user_message(messages: Any) -> Any:
    """The question, for the trace list. The step keeps every message."""
    if not isinstance(messages, (list, tuple)):
        return messages
    for message in reversed(messages):
        if _get(message, "role") == "user":
            content = _get(message, "content")
            if isinstance(content, list):
                text = "".join(
                    _get(part, "text") or "" for part in content if _get(part, "type") == "text"
                )
                return text or content
            return content
    return messages
