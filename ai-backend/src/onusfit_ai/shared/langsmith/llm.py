"""LangSmith runs for Gemini: one per logical generation, one per real provider call.

Two wrappers, installed by `shared/llm/dependencies.py` only when tracing is configured:

  * `TracedTextGenerator` wraps the `TextGenerator` port. One `chain` run per `generate_text` /
    `generate_text_stream` call records what was asked (models, sizes, tools offered) and how it
    ended: the model that answered, whether the fallback was used, the finish reason, the names of
    the tools that ran, or the error code (including `AI_UNAVAILABLE` when both models are cooling
    down and nothing is sent to Gemini at all).
  * `trace_gemini_sdk` wraps the google-genai client given to `GeminiClient`. Each real HTTP call
    becomes an `llm` (or `embedding`) run with the model, token usage and latency, so a primary
    attempt that failed and the fallback attempt that answered appear as two runs, and each turn of
    the function-calling loop is its own run. Nothing here is inferred: a run exists because a call
    was made.

The provider's own `wrap_gemini` (langsmith.wrappers, beta) is deliberately not used: it rewrites
the request's `config` object into a plain dict before every call, even with tracing off, and
base64-encodes images and audio into the run inputs on the request path.

Neither wrapper imports the Gemini SDK: both only forward calls (duck typing), and both pass calls
straight through when the current request is not being traced.
"""

import inspect
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from typing import Any

from pydantic import BaseModel

from onusfit_ai.shared.langsmith.runtime import (
    current_parent_run,
    end_run,
    get_langsmith_runtime,
    run_context,
    start_child_run,
)
from onusfit_ai.shared.llm.errors import classify_gemini_error
from onusfit_ai.shared.llm.ports import (
    EmbeddingResult,
    LlmResult,
    LlmServiceError,
    LlmStreamChunk,
    MediaInput,
)
from onusfit_ai.shared.observability.observability import category_for_gemini_kind

_PROVIDER = "google_genai"  # the `ls_provider` LangChain uses for the Gemini API


def _capture_content() -> bool:
    runtime = get_langsmith_runtime()
    return runtime is not None and runtime.settings.capture_content


def _media_summary(media: MediaInput | Sequence[MediaInput] | None) -> tuple[int, list[str]]:
    if media is None:
        return 0, []
    items = [media] if isinstance(media, MediaInput) else list(media)
    return len(items), sorted({item.mime_type for item in items})


def _ms_since(started: float) -> int:
    return round((time.perf_counter() - started) * 1000)


def _error_metadata(exc: BaseException) -> tuple[str, dict[str, Any]]:
    """A safe error token and metadata for a failed generation."""
    if isinstance(exc, LlmServiceError):
        meta: dict[str, Any] = {"errorCode": exc.code, "dispatched": exc.dispatched}
        if exc.retry_after_seconds is not None:
            meta["retryAfterSeconds"] = exc.retry_after_seconds
        return f"LlmServiceError:{exc.code}", meta
    return type(exc).__name__, {}


class TracedTextGenerator:
    """A `TextGenerator` (and `StreamingTextGenerator`) that records each call as a chain run."""

    def __init__(self, inner: Any) -> None:
        self._inner = inner

    def __getattr__(self, name: str) -> Any:
        # Anything else (embed_content, ...) is the inner generator's, unchanged.
        return getattr(self._inner, name)

    def _inputs(
        self,
        prompt: str,
        *,
        primary_model: str,
        fallback_model: str | None,
        deadline_s: float,
        media: MediaInput | Sequence[MediaInput] | None,
        schema: type[BaseModel] | None,
        tools: list[Any] | None,
        max_tool_rounds: int,
        max_total_tool_calls: int,
        max_total_tokens: int | None,
        max_output_tokens: int | None,
        system_instruction: str | None,
    ) -> dict[str, Any]:
        media_count, media_types = _media_summary(media)
        inputs: dict[str, Any] = {
            "primaryModel": primary_model,
            "fallbackModel": fallback_model,
            "promptChars": len(prompt),
            "systemInstructionChars": len(system_instruction or ""),
            "mediaCount": media_count,
            "mediaTypes": media_types,
            "schema": schema.__name__ if schema is not None else None,
            "toolsOffered": len(tools or []),
            "maxToolRounds": max_tool_rounds,
            "maxTotalToolCalls": max_total_tool_calls,
            "maxTotalTokens": max_total_tokens,
            "maxOutputTokens": max_output_tokens,
            "deadlineS": round(deadline_s, 3),
        }
        if _capture_content():
            inputs["prompt"] = prompt
            inputs["systemInstruction"] = system_instruction
        return inputs

    @staticmethod
    def _result_outputs(result: LlmResult) -> dict[str, Any]:
        usage = result.usage
        outputs: dict[str, Any] = {
            "modelUsed": usage.model,
            "fallbackUsed": usage.is_fallback,
            "finishReason": result.finish_reason,
            "parsed": result.parsed is not None,
            "textChars": len(result.text),
            "toolCallCount": len(result.tool_calls),
            "toolNames": sorted({call.tool_name for call in result.tool_calls}),
            # Plain keys, not `usage_metadata`: LangSmith already counts tokens on the llm runs
            # below this one, and counting them here too would double the trace's totals.
            "inputTokens": usage.input_tokens,
            "outputTokens": usage.output_tokens,
            "cachedTokens": usage.cached_tokens,
            "thinkingTokens": usage.thinking_tokens,
            "totalTokens": usage.total_tokens,
            "durationMs": usage.duration_ms,
        }
        if _capture_content():
            outputs["text"] = result.text
        return outputs

    async def generate_text(
        self,
        prompt: str,
        *,
        primary_model: str,
        fallback_model: str | None,
        deadline_s: float,
        media: MediaInput | Sequence[MediaInput] | None = None,
        schema: type[BaseModel] | None = None,
        tools: list[Any] | None = None,
        tool_handler: Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]] | None = None,
        max_tool_rounds: int = 3,
        max_total_tool_calls: int = 5,
        max_total_tokens: int | None = None,
        max_output_tokens: int | None = None,
        system_instruction: str | None = None,
        user_id: str | None = None,
    ) -> LlmResult:
        async def call() -> LlmResult:
            result: LlmResult = await self._inner.generate_text(
                prompt,
                primary_model=primary_model,
                fallback_model=fallback_model,
                deadline_s=deadline_s,
                media=media,
                schema=schema,
                tools=tools,
                tool_handler=tool_handler,
                max_tool_rounds=max_tool_rounds,
                max_total_tool_calls=max_total_tool_calls,
                max_total_tokens=max_total_tokens,
                max_output_tokens=max_output_tokens,
                system_instruction=system_instruction,
                user_id=user_id,
            )
            return result

        if current_parent_run() is None:
            return await call()
        run = start_child_run(
            "gemini.generate_text",
            "chain",
            inputs=self._inputs(
                prompt,
                primary_model=primary_model,
                fallback_model=fallback_model,
                deadline_s=deadline_s,
                media=media,
                schema=schema,
                tools=tools,
                max_tool_rounds=max_tool_rounds,
                max_total_tool_calls=max_total_tool_calls,
                max_total_tokens=max_total_tokens,
                max_output_tokens=max_output_tokens,
                system_instruction=system_instruction,
            ),
        )
        if run is None:
            return await call()
        try:
            with run_context(parent=run):
                result = await call()
        except BaseException as exc:
            error, metadata = _error_metadata(exc)
            end_run(run, error=error, metadata=metadata)
            raise
        end_run(run, outputs=self._result_outputs(result))
        return result

    async def generate_text_stream(
        self,
        prompt: str,
        *,
        primary_model: str,
        fallback_model: str | None,
        deadline_s: float,
        media: MediaInput | Sequence[MediaInput] | None = None,
        schema: type[BaseModel] | None = None,
        tools: list[Any] | None = None,
        tool_handler: Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]] | None = None,
        max_tool_rounds: int = 3,
        max_total_tool_calls: int = 5,
        max_total_tokens: int | None = None,
        max_output_tokens: int | None = None,
        system_instruction: str | None = None,
        user_id: str | None = None,
        on_tool_status: Callable[[str], Awaitable[None]] | None = None,
    ) -> AsyncIterator[LlmStreamChunk]:
        def open_stream() -> AsyncIterator[LlmStreamChunk]:
            stream: AsyncIterator[LlmStreamChunk] = self._inner.generate_text_stream(
                prompt,
                primary_model=primary_model,
                fallback_model=fallback_model,
                deadline_s=deadline_s,
                media=media,
                schema=schema,
                tools=tools,
                tool_handler=tool_handler,
                max_tool_rounds=max_tool_rounds,
                max_total_tool_calls=max_total_tool_calls,
                max_total_tokens=max_total_tokens,
                max_output_tokens=max_output_tokens,
                system_instruction=system_instruction,
                user_id=user_id,
                on_tool_status=on_tool_status,
            )
            return stream

        run = None
        if current_parent_run() is not None:
            run = start_child_run(
                "gemini.generate_text_stream",
                "chain",
                inputs=self._inputs(
                    prompt,
                    primary_model=primary_model,
                    fallback_model=fallback_model,
                    deadline_s=deadline_s,
                    media=media,
                    schema=schema,
                    tools=tools,
                    max_tool_rounds=max_tool_rounds,
                    max_total_tool_calls=max_total_tool_calls,
                    max_total_tokens=max_total_tokens,
                    max_output_tokens=max_output_tokens,
                    system_instruction=system_instruction,
                ),
            )
        if run is None:
            passthrough = open_stream()
            try:
                async for chunk in passthrough:
                    yield chunk
            finally:
                # Same as iterating the inner stream directly: closing this one closes it.
                aclose_inner = getattr(passthrough, "aclose", None)
                if aclose_inner is not None:
                    await aclose_inner()
            return

        started = time.perf_counter()
        first_chunk_ms: int | None = None
        chunk_count = 0
        final: LlmStreamChunk | None = None
        iterator = None
        finished = False
        try:
            # The parent is set and reset around each step, never across a `yield`: the consumer
            # runs between steps and must not inherit this run as its own parent.
            with run_context(parent=run):
                iterator = open_stream().__aiter__()
            while True:
                with run_context(parent=run):
                    try:
                        chunk = await iterator.__anext__()
                    except StopAsyncIteration:
                        break
                chunk_count += 1
                if first_chunk_ms is None and chunk.text_delta:
                    first_chunk_ms = _ms_since(started)
                if chunk.is_final:
                    final = chunk
                yield chunk
            finished = True
        except GeneratorExit:
            end_run(run, error="stream_closed_by_consumer")
            raise
        except BaseException as exc:
            error, metadata = _error_metadata(exc)
            end_run(run, error=error, metadata=metadata)
            raise
        finally:
            if not finished and iterator is not None:
                aclose = getattr(iterator, "aclose", None)
                if aclose is not None:
                    await aclose()
        outputs: dict[str, Any] = {"chunkCount": chunk_count, "firstChunkMs": first_chunk_ms}
        if final is not None:
            outputs.update(
                {
                    "modelUsed": final.model,
                    "fallbackUsed": final.is_fallback,
                    "finishReason": final.finish_reason,
                    "toolCallCount": len(final.tool_calls),
                    "toolNames": sorted({call.tool_name for call in final.tool_calls}),
                }
            )
            if final.usage is not None:
                outputs.update(
                    {
                        "inputTokens": final.usage.input_tokens,
                        "outputTokens": final.usage.output_tokens,
                        "totalTokens": final.usage.total_tokens,
                        "durationMs": final.usage.duration_ms,
                    }
                )
        end_run(run, outputs=outputs)

    async def embed_content(
        self,
        contents: list[str],
        *,
        model: str = "gemini-embedding-001",
        output_dimensionality: int = 768,
        task_type: str = "RETRIEVAL_DOCUMENT",
        title: str | None = None,
    ) -> list[EmbeddingResult]:
        # The provider call underneath is traced by `trace_gemini_sdk` (one `embedding` run).
        result: list[EmbeddingResult] = await self._inner.embed_content(
            contents,
            model=model,
            output_dimensionality=output_dimensionality,
            task_type=task_type,
            title=title,
        )
        return result


# --- the google-genai client ---------------------------------------------------------------------


def _usage_metadata(meta: Any) -> dict[str, Any] | None:
    """Gemini usage in LangSmith's `usage_metadata` shape, so LangSmith can count tokens and cost.

    Gemini bills thinking tokens as output but reports them apart from `candidates_token_count`;
    they are added to `output_tokens` (and listed as `reasoning`) so the cost is not understated.
    """
    if meta is None:
        return None

    def count(name: str) -> int:
        value = getattr(meta, name, None)
        return int(value) if isinstance(value, int | float) and not isinstance(value, bool) else 0

    prompt = count("prompt_token_count")
    candidates = count("candidates_token_count")
    thoughts = count("thoughts_token_count")
    cached = count("cached_content_token_count")
    usage: dict[str, Any] = {
        "input_tokens": prompt,
        "output_tokens": candidates + thoughts,
        "total_tokens": count("total_token_count") or prompt + candidates + thoughts,
    }
    if cached:
        usage["input_token_details"] = {"cache_read": cached}
    if thoughts:
        usage["output_token_details"] = {"reasoning": thoughts}
    return usage


def _text_of(parts: Any) -> str:
    return "".join(
        text for part in (parts or []) if isinstance(text := getattr(part, "text", None), str)
    )


def _request_inputs(model: str, contents: Any, config: Any) -> dict[str, Any]:
    """Sizes and settings of one SDK request. The content itself only in content-capture mode."""
    items = contents if isinstance(contents, list) else [contents]
    text_chars = 0
    media_types: set[str] = set()
    function_responses = 0
    texts: list[str] = []
    for item in items:
        parts = getattr(item, "parts", None)
        for part in parts if parts is not None else [item]:
            if isinstance(part, str):
                text_chars += len(part)
                texts.append(part)
                continue
            text = getattr(part, "text", None)
            if isinstance(text, str):
                text_chars += len(text)
                texts.append(text)
            inline = getattr(part, "inline_data", None)
            if inline is not None:
                media_types.add(str(getattr(inline, "mime_type", "unknown")))
            if getattr(part, "function_response", None) is not None:
                function_responses += 1
    inputs: dict[str, Any] = {
        "model": model,
        "contentParts": len(items),
        "textChars": text_chars,
        "mediaCount": len(media_types),
        "mediaTypes": sorted(media_types),
        "functionResponses": function_responses,
        "toolsOffered": len(getattr(config, "tools", None) or []),
        "responseSchema": getattr(config, "response_schema", None) is not None,
        "maxOutputTokens": getattr(config, "max_output_tokens", None),
    }
    if _capture_content():
        inputs["text"] = "\n".join(texts)
        system = getattr(config, "system_instruction", None)
        inputs["systemInstruction"] = system if isinstance(system, str) else None
    return inputs


def _response_outputs(response: Any) -> dict[str, Any]:
    candidates = getattr(response, "candidates", None) or []
    first = candidates[0] if candidates else None
    finish = getattr(first, "finish_reason", None)
    parts = getattr(getattr(first, "content", None), "parts", None)
    text = _text_of(parts)
    outputs: dict[str, Any] = {
        "finishReason": getattr(finish, "name", None) or (str(finish) if finish else None),
        # Names only: the arguments are model-written and can repeat what the member said.
        "functionCalls": [
            str(getattr(fc, "name", "?"))
            for fc in (getattr(response, "function_calls", None) or [])
        ],
        "textChars": len(text),
        "usage_metadata": _usage_metadata(getattr(response, "usage_metadata", None)),
    }
    if _capture_content():
        outputs["text"] = text
    return outputs


def _llm_metadata(model: str, config: Any) -> dict[str, Any]:
    meta: dict[str, Any] = {
        "ls_provider": _PROVIDER,
        "ls_model_name": model,
        "ls_model_type": "chat",
    }
    max_tokens = getattr(config, "max_output_tokens", None)
    if isinstance(max_tokens, int):
        meta["ls_max_tokens"] = max_tokens
    return meta


def _provider_error(exc: BaseException) -> tuple[str, dict[str, Any]]:
    try:
        kind = classify_gemini_error(exc).kind if isinstance(exc, Exception) else "CANCELLED"
    except Exception:  # noqa: BLE001 - classification is best effort here
        kind = "UNKNOWN"
    category = category_for_gemini_kind(kind) if kind != "CANCELLED" else "cancelled"
    return type(exc).__name__, {"geminiKind": kind, "errorCategory": category}


class _TracedAsyncModels:
    """`client.aio.models` with the three methods GeminiClient calls traced."""

    def __init__(self, models: Any) -> None:
        self._models = models

    def __getattr__(self, name: str) -> Any:
        return getattr(self._models, name)

    async def generate_content(self, *, model: str, contents: Any, config: Any = None) -> Any:
        run = start_child_run(
            "gemini.generate_content",
            "llm",
            inputs=_request_inputs(model, contents, config),
            metadata=_llm_metadata(model, config),
        )
        if run is None:
            return await self._models.generate_content(
                model=model, contents=contents, config=config
            )
        try:
            response = await self._models.generate_content(
                model=model, contents=contents, config=config
            )
        except BaseException as exc:
            error, metadata = _provider_error(exc)
            end_run(run, error=error, metadata=metadata)
            raise
        end_run(run, outputs=_response_outputs(response))
        return response

    async def generate_content_stream(
        self, *, model: str, contents: Any, config: Any = None
    ) -> AsyncIterator[Any]:
        run = start_child_run(
            "gemini.generate_content_stream",
            "llm",
            inputs=_request_inputs(model, contents, config),
            metadata=_llm_metadata(model, config),
        )
        started = time.perf_counter()
        try:
            candidate = self._models.generate_content_stream(
                model=model, contents=contents, config=config
            )
            stream: AsyncIterator[Any] = (
                await candidate if inspect.isawaitable(candidate) else candidate
            )
        except BaseException as exc:
            if run is not None:
                error, metadata = _provider_error(exc)
                end_run(run, error=error, metadata=metadata)
            raise
        if run is None:
            return stream
        return _traced_chunks(run, stream, started)

    async def embed_content(self, *, model: str, contents: Any, config: Any = None) -> Any:
        items = contents if isinstance(contents, list) else [contents]
        inputs: dict[str, Any] = {
            "model": model,
            "inputCount": len(items),
            "textChars": sum(len(item) for item in items if isinstance(item, str)),
            "taskType": getattr(config, "task_type", None),
            "outputDimensionality": getattr(config, "output_dimensionality", None),
        }
        if _capture_content():
            inputs["text"] = [item for item in items if isinstance(item, str)]
        run = start_child_run(
            "gemini.embed_content",
            "embedding",
            inputs=inputs,
            metadata={"ls_provider": _PROVIDER, "ls_model_name": model},
        )
        if run is None:
            return await self._models.embed_content(model=model, contents=contents, config=config)
        try:
            response = await self._models.embed_content(
                model=model, contents=contents, config=config
            )
        except BaseException as exc:
            error, metadata = _provider_error(exc)
            end_run(run, error=error, metadata=metadata)
            raise
        embeddings = getattr(response, "embeddings", None) or []
        token_counts = [
            count
            for emb in embeddings
            if isinstance(
                count := getattr(getattr(emb, "statistics", None), "token_count", None), int | float
            )
        ]
        outputs: dict[str, Any] = {
            # Vectors are never sent: they are large and derived from the member's text.
            "embeddingCount": len(embeddings),
            "dimensions": len(getattr(embeddings[0], "values", None) or []) if embeddings else 0,
        }
        if token_counts:
            outputs["inputTokens"] = int(sum(token_counts))
        end_run(run, outputs=outputs)
        return response


async def _traced_chunks(run: Any, stream: Any, started: float) -> AsyncIterator[Any]:
    """Pass SDK stream chunks through unchanged; close the run when the stream ends, however."""
    chunk_count = 0
    first_chunk_ms: int | None = None
    usage: Any = None
    finish: Any = None
    calls: list[str] = []
    text_chars = 0
    texts: list[str] = []
    capture = _capture_content()
    finished = False
    try:
        async for chunk in stream:
            chunk_count += 1
            if first_chunk_ms is None:
                first_chunk_ms = _ms_since(started)
            usage = getattr(chunk, "usage_metadata", None) or usage
            candidates = getattr(chunk, "candidates", None) or []
            if candidates:
                finish = getattr(candidates[0], "finish_reason", None) or finish
                text = _text_of(getattr(getattr(candidates[0], "content", None), "parts", None))
                text_chars += len(text)
                if capture:
                    texts.append(text)
            calls.extend(
                str(getattr(fc, "name", "?"))
                for fc in (getattr(chunk, "function_calls", None) or [])
            )
            yield chunk
        finished = True
    except GeneratorExit:
        end_run(run, error="stream_closed_by_consumer")
        raise
    except BaseException as exc:
        error, metadata = _provider_error(exc)
        end_run(run, error=error, metadata=metadata)
        raise
    finally:
        if not finished:
            aclose = getattr(stream, "aclose", None)
            if aclose is not None:
                await aclose()
    outputs: dict[str, Any] = {
        "chunkCount": chunk_count,
        "firstChunkMs": first_chunk_ms,
        "finishReason": getattr(finish, "name", None) or (str(finish) if finish else None),
        "functionCalls": calls,
        "textChars": text_chars,
        "usage_metadata": _usage_metadata(usage),
    }
    if capture:
        outputs["text"] = "".join(texts)
    end_run(run, outputs=outputs)


class _TracedAio:
    def __init__(self, aio: Any) -> None:
        self._aio = aio
        self.models = _TracedAsyncModels(aio.models)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._aio, name)


class TracedGenaiClient:
    """A google-genai client whose async model calls become LangSmith runs."""

    def __init__(self, sdk: Any) -> None:
        self._sdk = sdk
        self.aio = _TracedAio(sdk.aio)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._sdk, name)


def trace_gemini_sdk(sdk: Any) -> TracedGenaiClient:
    return TracedGenaiClient(sdk)
