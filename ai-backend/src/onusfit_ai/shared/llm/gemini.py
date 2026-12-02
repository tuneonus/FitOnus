"""The only module that talks to Google Gemini.

Behavior mirrors the Node implementation (backend/src/shared/ai/gemini-client.ts +
modules/app-settings/.../gemini-runtime-service.ts):
  * one attempt on the primary model, at most one attempt on the fallback model,
  * the fallback is only used for failures that another model could fix (never for bad API keys
    or a project-wide daily quota),
  * a model that just failed is put in a short cooldown,
  * no generic retries: every attempt may be billed, so retrying blindly could double the cost,
  * the whole thing runs inside one total deadline chosen by Node.
"""

import asyncio
import hashlib
import inspect
import json
import logging
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from google import genai
from google.genai import types
from pydantic import BaseModel, ValidationError

from onusfit_ai.shared.contracts.tools import (
    MAX_TOOL_RESULT_BYTES,
    TOOL_ARG_SCHEMAS,
    TOOL_GET_NUTRITION_SUMMARY,
    TOOL_GET_RECENT_WORKOUTS,
    TOOL_GET_WEIGHT_TREND,
    TOOL_SEARCH_EXERCISES,
    WRITE_TOOL_NAMES,
    GetNutritionSummaryArgs,
    GetRecentWorkoutsArgs,
    GetWeightTrendArgs,
    SearchExercisesArgs,
)
from onusfit_ai.shared.llm.errors import (
    ClassifiedError,
    LlmServiceError,
    ModelCooldown,
    classify_gemini_error,
)
from onusfit_ai.shared.llm.ports import (
    EmbeddingResult,
    LlmResult,
    LlmStreamChunk,
    LlmUsage,
    MediaInput,
    ToolExecutionResult,
    bound_tool_result,
    sanitize_tool_error,
)
from onusfit_ai.shared.logging.logging import embedding_metrics_recorded_var, log_event
from onusfit_ai.shared.logging.metrics import metrics_registry
from onusfit_ai.shared.logging.tracing import start_async_span
from onusfit_ai.shared.observability.observability import category_for_gemini_kind
from onusfit_ai.shared.utils.audio import estimate_audio_duration_seconds

logger = logging.getLogger("onusfit_ai.llm")

# Do not start another attempt when less than this much of the deadline is left.
_MIN_ATTEMPT_SECONDS = 1.0

# Headroom required for the final synthesis request in a multi-turn tool calling loop.
_MIN_SYNTHESIS_SECONDS = 2.0

# Execution limits for multi-turn function calling
_DEFAULT_MAX_TOOL_ROUNDS = 3
_DEFAULT_MAX_TOOL_CALLS = 5
_TOOL_CONCURRENCY_LIMIT = 3

# Same wording as the Node implementation (user-facing, contains nothing from Google).
_BUSY_MESSAGE = (
    "The AI Coach is experiencing high demand right now. Please wait a moment and try again."
)

# Function names Gemini accepts in a FunctionDeclaration.
_FUNCTION_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.\-]{0,63}$")

# Validation details returned to the model so it can correct its own arguments.
_MAX_ARG_ERRORS_REPORTED = 5

# A request-scoped cache of tool executions: (tool name, canonical args) -> pending/finished result.
ToolCache = dict[tuple[str, str], "asyncio.Future[dict[str, Any]]"]


def declared_tool_names(tools: Sequence[Any] | None) -> frozenset[str]:
    """Names of the functions declared to Gemini (types.Tool objects or plain dicts)."""
    names: set[str] = set()
    for tool in tools or ():
        decls = (
            tool.get("function_declarations")
            if isinstance(tool, dict)
            else getattr(tool, "function_declarations", None)
        )
        for decl in decls or ():
            name = decl.get("name") if isinstance(decl, dict) else getattr(decl, "name", None)
            if isinstance(name, str) and name:
                names.add(name)
    return frozenset(names)


def _tool_error(message: str, code: str) -> dict[str, Any]:
    return {"error": message, "errorCode": code}


def _validate_tool_args(
    name: str, args: dict[str, Any]
) -> tuple[dict[str, Any] | None, str | None]:
    """Validate `args` with the tool's Pydantic schema; return (canonical args, error message).

    Tools without a registered schema (validated by their own handler) pass through unchanged.
    Error messages name the field and rule only, never the rejected value.
    """
    schema = TOOL_ARG_SCHEMAS.get(name)
    if schema is None:
        return args, None
    try:
        return schema.model_validate(args).model_dump(exclude_none=True), None
    except ValidationError as exc:
        details = "; ".join(
            f"{'.'.join(str(p) for p in err.get('loc', ())) or 'arguments'}: {err.get('msg', '')}"
            for err in exc.errors()[:_MAX_ARG_ERRORS_REPORTED]
        )
        return None, f"Invalid arguments for tool '{name}': {details}"


@dataclass
class _ToolLoop:
    """Executes the function calls of one model attempt: authorization, argument validation,
    call budget, de-duplication, deadline-bounded timeouts, safe parallelism, result bounds and
    per-call tracing. Shared by the streaming and non-streaming loops."""

    handler: Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]
    allowed_names: frozenset[str]
    cache: ToolCache
    max_calls: int
    deadline: float
    clock: Callable[[], float]
    attempt_timeout_s: float
    model: str
    on_tool_status: Callable[[str], Awaitable[None]] | None = None
    calls: int = 0
    rounds: int = 0
    failures: int = 0
    semaphore: asyncio.Semaphore = field(
        default_factory=lambda: asyncio.Semaphore(_TOOL_CONCURRENCY_LIMIT)
    )

    async def run_round(self, function_calls: Sequence[Any]) -> list[ToolExecutionResult]:
        """Run one round. Read-only calls run concurrently; write tools run one at a time after
        them. Results keep the model's call order (Gemini matches responses to calls by order)."""
        self.rounds += 1
        results: list[ToolExecutionResult | None] = [None] * len(function_calls)

        async def _slot(index: int, fc: Any) -> None:
            results[index] = await self._run_one(fc)

        reads = [
            (i, fc) for i, fc in enumerate(function_calls) if _call_name(fc) not in WRITE_TOOL_NAMES
        ]
        writes = [
            (i, fc) for i, fc in enumerate(function_calls) if _call_name(fc) in WRITE_TOOL_NAMES
        ]
        await asyncio.gather(*[_slot(i, fc) for i, fc in reads])
        for i, fc in writes:
            await _slot(i, fc)
        return [r for r in results if r is not None]

    async def _run_one(self, fc: Any) -> ToolExecutionResult:
        name = _call_name(fc)
        args = _call_args(fc)
        started = time.perf_counter()
        outcome = "ok"

        if self.calls >= self.max_calls:
            result = {"error": f"Tool execution limit of {self.max_calls} calls exceeded."}
            outcome = "limit_exceeded"
        else:
            self.calls += 1
            canonical, arg_error = (None, None)
            if name in self.allowed_names:
                canonical, arg_error = _validate_tool_args(name, args)
            if name not in self.allowed_names:
                # The model asked for a function it was never offered: never execute it.
                result = _tool_error(f"Tool '{name}' is not available.", "TOOL_NOT_ALLOWED")
                outcome = "rejected"
            elif canonical is None:
                result = _tool_error(arg_error or "Invalid arguments.", "TOOL_INVALID_ARGUMENTS")
                outcome = "rejected"
            else:
                key = (name, json.dumps(canonical, sort_keys=True, default=str))
                pending = self.cache.get(key)
                if pending is not None:
                    # Identical call (same round, earlier round or the primary model's attempt):
                    # share the first execution instead of running the tool again.
                    result = await asyncio.shield(pending)
                    outcome = "cached"
                else:
                    future: asyncio.Future[dict[str, Any]] = (
                        asyncio.get_running_loop().create_future()
                    )
                    self.cache[key] = future
                    try:
                        result, transient = await self._execute(name, args)
                    except BaseException:
                        self.cache.pop(key, None)
                        future.cancel()
                        raise
                    future.set_result(result)
                    if transient and name not in WRITE_TOOL_NAMES:
                        # Let a later round or the fallback model retry a timed-out read.
                        self.cache.pop(key, None)
                    outcome = "error" if "error" in result else "ok"

        if "error" in result:
            self.failures += 1
        duration_ms = round((time.perf_counter() - started) * 1000, 2)
        log_event(
            logger,
            "ai.tool.call",
            level=logging.INFO if outcome in ("ok", "cached") else logging.WARNING,
            message="function call executed"
            if outcome in ("ok", "cached")
            else "function call failed",
            tool=name,
            model=self.model,
            toolRound=self.rounds,
            outcome=outcome,
            errorCode=result.get("errorCode") if "error" in result else None,
            durationMs=duration_ms,
        )
        return ToolExecutionResult(tool_name=name, args=args, result=result)

    async def _execute(self, name: str, args: dict[str, Any]) -> tuple[dict[str, Any], bool]:
        """Run the handler inside the request deadline; return (bounded result, transient)."""
        budget_s = min(
            self.deadline - self.clock() - _MIN_SYNTHESIS_SECONDS, self.attempt_timeout_s
        )
        if budget_s <= 0:
            return _tool_error(f"Tool '{name}' timed out.", "TOOL_TIMEOUT"), True
        if self.on_tool_status is not None:
            try:
                await self.on_tool_status(name)
            except Exception:  # noqa: BLE001 - a status update must never fail the tool call
                logger.debug("on_tool_status callback failed", exc_info=True)
        try:
            async with start_async_span(f"ai.tool.{name}", attributes={"tool": name}) as span:
                async with self.semaphore, asyncio.timeout(budget_s):
                    raw = await self.handler(name, args)
                result = bound_tool_result(name, raw, max_bytes=MAX_TOOL_RESULT_BYTES)
                if "error" in result:
                    span.mark_error(str(result.get("errorCode") or "tool_error"))
                return result, False
        except TimeoutError:
            return _tool_error(f"Tool '{name}' timed out.", "TOOL_TIMEOUT"), True
        except Exception as exc:  # noqa: BLE001 - every handler failure becomes a safe dict
            return sanitize_tool_error(name, exc), True

    def log_summary(self, *, termination: str, usage: dict[str, int]) -> None:
        log_event(
            logger,
            "ai.tool_loop.completed",
            level=logging.INFO,
            message="function calling loop finished",
            model=self.model,
            toolRounds=self.rounds,
            toolCalls=self.calls,
            toolFailures=self.failures,
            termination=termination,
            inputTokens=usage["input_tokens"],
            outputTokens=usage["output_tokens"],
            totalTokens=usage["total_tokens"],
        )


def _call_name(fc: Any) -> str:
    name = getattr(fc, "name", None)
    return name if isinstance(name, str) else str(fc)


def _call_args(fc: Any) -> dict[str, Any]:
    raw = getattr(fc, "args", None) or {}
    if isinstance(raw, dict):
        return raw
    try:
        return dict(raw)
    except (TypeError, ValueError):
        return {}


def _tool_loop_termination(
    *,
    tools_enabled: bool,
    round_count: int,
    max_tool_rounds: int,
    loop: _ToolLoop,
    max_total_tool_calls: int,
) -> str:
    if tools_enabled:
        return "model_answered"
    if round_count >= max_tool_rounds:
        return "max_tool_rounds"
    if loop.calls >= max_total_tool_calls:
        return "max_tool_calls"
    return "token_budget"


def _normalize_media_inputs(
    media: MediaInput | Sequence[MediaInput] | None,
) -> tuple[MediaInput, ...]:
    if media is None:
        return ()
    if isinstance(media, MediaInput):
        return (media,)
    return tuple(media)


def estimate_multimodal_input_tokens(
    prompt: str,
    media: MediaInput | Sequence[MediaInput] | None = None,
    system_instruction: str | None = None,
) -> int:
    """Estimate pre-flight input tokens across text and image/audio parts for budget guards."""
    text_chars = len(prompt) + (len(system_instruction) if system_instruction else 0)
    tokens = max(1, (text_chars + 3) // 4)
    for item in _normalize_media_inputs(media):
        mime = item.mime_type.lower()
        if mime.startswith("image/"):
            # Base tile cost + bounded binary scaling for high-resolution images.
            tokens += 258 + min(1548, (len(item.data) // (512 * 1024)) * 258)
        elif mime.startswith("audio/"):
            duration_s = estimate_audio_duration_seconds(item.data)
            if duration_s is not None:
                tokens += max(32, int(duration_s * 32))
            else:
                tokens += max(32, len(item.data) // 1000)
        else:
            tokens += max(64, len(item.data) // 1024)
    return tokens


def _fingerprint_request(
    *,
    user_id: str | None,
    primary_model: str,
    fallback_model: str | None,
    prompt: str,
    media_items: tuple[MediaInput, ...],
    schema: type[BaseModel] | None,
    max_total_tokens: int | None,
    max_output_tokens: int | None,
    system_instruction: str | None,
) -> str:
    hasher = hashlib.sha256()
    hasher.update((f"user:{user_id}" if user_id is not None else "user:__none__").encode())
    hasher.update(b"\x00")
    hasher.update(primary_model.encode())
    hasher.update(b"\x00")
    hasher.update((fallback_model or "").encode())
    hasher.update(b"\x00")
    hasher.update((system_instruction or "").encode())
    hasher.update(b"\x00")
    hasher.update(prompt.encode())
    hasher.update(b"\x00")
    hasher.update((schema.__name__ if schema is not None else "").encode())
    hasher.update(f"\x00{max_total_tokens}\x00{max_output_tokens}".encode())
    for item in media_items:
        hasher.update(b"\x00")
        hasher.update(item.mime_type.encode())
        hasher.update(hashlib.sha256(item.data).digest())
    return hasher.hexdigest()


def build_genai_client(api_key: str, *, proxy_secret: str | None = None) -> genai.Client:
    """Construct a Google GenAI SDK client, attaching the optional US proxy secret header."""
    secret = (proxy_secret or "").strip()
    if secret:
        return genai.Client(
            api_key=api_key,
            http_options={"headers": {"x-gemini-proxy-secret": secret}},
        )
    return genai.Client(api_key=api_key)


class GeminiClient:
    """The real `TextGenerator` (Protocol: ports.py; FastAPI wiring: dependencies.py)."""

    def __init__(
        self,
        api_key: str | None,
        *,
        attempt_timeout_s: float = 20.0,
        proxy_secret: str | None = None,
        sdk_client: Any | None = None,
        cooldown: ModelCooldown | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._api_key = api_key
        self._attempt_timeout_s = attempt_timeout_s
        self._proxy_secret = proxy_secret
        self._sdk = sdk_client  # injected in tests; created lazily from the key otherwise
        self._cooldown = cooldown or ModelCooldown(clock)
        self._clock = clock
        self._inflight: dict[str, asyncio.Task[LlmResult]] = {}
        self._inflight_waiters: dict[str, int] = {}

    def _sdk_client(self) -> Any:
        if self._sdk is None:
            if not self._api_key:
                raise LlmServiceError(
                    code="PROVIDER_NOT_CONFIGURED",
                    message="Gemini API key is not configured on the AI backend.",
                    dispatched=False,
                )
            self._sdk = build_genai_client(self._api_key, proxy_secret=self._proxy_secret)
        return self._sdk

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
        max_tool_rounds: int = _DEFAULT_MAX_TOOL_ROUNDS,
        max_total_tool_calls: int = _DEFAULT_MAX_TOOL_CALLS,
        max_total_tokens: int | None = None,
        max_output_tokens: int | None = None,
        system_instruction: str | None = None,
        user_id: str | None = None,
    ) -> LlmResult:
        """Execute text or multimodal generation with budget checks, dedup, cooldown, and fallback.

        Flow:
        1. Verifies SDK initialization (fails fast if GEMINI_API_KEY is not configured).
        2. Checks pre-flight multimodal token budget when ``max_total_tokens`` is specified.
        3. Coalesces concurrent identical single-turn calls to prevent duplicate Gemini spend.
        4. Determines execution plan: primary model first; fallback if primary is cooling down.
        5. Enforces total deadline budget; attempts are clamped to GEMINI_ATTEMPT_TIMEOUT_S.
        6. If primary fails with retryable error, tries fallback before deadline expires.
        7. Records model failures into cooldown tracker (circuit breaker).
        8. When schema is supplied, configures response_schema and response_mime_type.
        9. When tools and tool_handler are supplied, coordinates multi-turn function
           calling loop with bounded concurrency, request-scoped caching, error sanitization,
           and token budgeting.
        """
        sdk = (
            self._sdk_client()
        )  # raises PROVIDER_NOT_CONFIGURED (dispatched=False) before any call
        media_items = _normalize_media_inputs(media)

        if max_total_tokens is not None:
            estimated_input = estimate_multimodal_input_tokens(
                prompt,
                media_items,
                system_instruction=system_instruction,
            )
            if estimated_input > max_total_tokens:
                raise LlmServiceError(
                    code="INVALID_REQUEST",
                    message="Request exceeds the allowed AI token budget.",
                    dispatched=False,
                )

        # Normalize empty/whitespace user_id so unauthenticated strings never coalesce accidentally.
        scoped_user_id = user_id.strip() if user_id is not None else None
        if (not tools or tool_handler is None) and (user_id is None or bool(scoped_user_id)):
            dedup_key = _fingerprint_request(
                user_id=scoped_user_id,
                primary_model=primary_model,
                fallback_model=fallback_model,
                prompt=prompt,
                media_items=media_items,
                schema=schema,
                max_total_tokens=max_total_tokens,
                max_output_tokens=max_output_tokens,
                system_instruction=system_instruction,
            )
            existing = self._inflight.get(dedup_key)
            if existing is not None and not existing.done():
                log_event(
                    logger,
                    "ai.gemini.request_deduplicated",
                    level=logging.INFO,
                    message="coalesced duplicate concurrent gemini request",
                    model=primary_model,
                )
                task = existing
            else:

                async def _run_single() -> LlmResult:
                    try:
                        return await self._execute_plan(
                            sdk=sdk,
                            prompt=prompt,
                            primary_model=primary_model,
                            fallback_model=fallback_model,
                            deadline_s=deadline_s,
                            media_items=media_items,
                            schema=schema,
                            tools=None,
                            tool_handler=None,
                            max_tool_rounds=max_tool_rounds,
                            max_total_tool_calls=max_total_tool_calls,
                            max_total_tokens=max_total_tokens,
                            max_output_tokens=max_output_tokens,
                            system_instruction=system_instruction,
                        )
                    finally:
                        if self._inflight.get(dedup_key) is task:
                            self._inflight.pop(dedup_key, None)

                task = asyncio.create_task(_run_single())
                self._inflight[dedup_key] = task

            self._inflight_waiters[dedup_key] = self._inflight_waiters.get(dedup_key, 0) + 1
            try:
                res = await asyncio.shield(task)
                return LlmResult(
                    text=res.text,
                    usage=res.usage,
                    parsed=res.parsed,
                    finish_reason=res.finish_reason,
                    tool_calls=list(res.tool_calls),
                )
            finally:
                remaining_waiters = self._inflight_waiters.get(dedup_key, 1) - 1
                if remaining_waiters <= 0:
                    self._inflight_waiters.pop(dedup_key, None)
                    if not task.done():
                        task.cancel()
                        if self._inflight.get(dedup_key) is task:
                            self._inflight.pop(dedup_key, None)
                else:
                    self._inflight_waiters[dedup_key] = remaining_waiters

        return await self._execute_plan(
            sdk=sdk,
            prompt=prompt,
            primary_model=primary_model,
            fallback_model=fallback_model,
            deadline_s=deadline_s,
            media_items=media_items,
            schema=schema,
            tools=tools,
            tool_handler=tool_handler,
            max_tool_rounds=max_tool_rounds,
            max_total_tool_calls=max_total_tool_calls,
            max_total_tokens=max_total_tokens,
            max_output_tokens=max_output_tokens,
            system_instruction=system_instruction,
        )

    async def _execute_plan(
        self,
        *,
        sdk: Any,
        prompt: str,
        primary_model: str,
        fallback_model: str | None,
        deadline_s: float,
        media_items: tuple[MediaInput, ...],
        schema: type[BaseModel] | None,
        tools: list[Any] | None,
        tool_handler: Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]] | None,
        max_tool_rounds: int,
        max_total_tool_calls: int,
        max_total_tokens: int | None,
        max_output_tokens: int | None,
        system_instruction: str | None,
    ) -> LlmResult:
        started = self._clock()
        deadline = started + deadline_s

        fallback = fallback_model if fallback_model and fallback_model != primary_model else None
        fallback_ok = fallback is not None and self._cooldown.is_available(fallback)
        plan: list[tuple[str, bool]]  # (model, is_fallback)
        if self._cooldown.is_available(primary_model):
            plan = [(primary_model, False)]
            if fallback is not None and fallback_ok:
                plan.append((fallback, True))
        elif fallback is not None and fallback_ok:
            plan = [(fallback, True)]
            # The primary failed recently, so it is skipped without a call: logged as a fallback.
            log_event(
                logger,
                "ai.gemini.model_skipped",
                level=logging.WARNING,
                message="primary model is cooling down; using the fallback model",
                model=primary_model,
                reason="cooldown",
                cooldownRemainingSeconds=self._cooldown.remaining_seconds(primary_model),
            )
        else:
            wait = max(
                self._cooldown.remaining_seconds(primary_model),
                self._cooldown.remaining_seconds(fallback or primary_model),
            )
            raise LlmServiceError(
                code="AI_UNAVAILABLE",
                message=_BUSY_MESSAGE,
                retry_after_seconds=wait or 20,
                dispatched=False,  # nothing was sent to Gemini
            )

        # Request-scoped tool execution cache: persists across model fallback attempts
        # to ensure zero duplicate HTTP/DB calls for identical tool calls.
        tool_cache: ToolCache = {}

        last: ClassifiedError | None = None
        attempts = 0
        for index, (model, is_fallback) in enumerate(plan):
            remaining = deadline - self._clock()
            if remaining < _MIN_ATTEMPT_SECONDS:
                break
            attempts += 1
            attempt_started = self._clock()
            try:
                if tools and tool_handler is not None:
                    response, executed_tool_results, turn_usage = await self._call_multi_turn(
                        sdk,
                        model,
                        prompt,
                        deadline=deadline,
                        media_items=media_items,
                        schema=schema,
                        tools=tools,
                        tool_handler=tool_handler,
                        tool_cache=tool_cache,
                        max_tool_rounds=max_tool_rounds,
                        max_total_tool_calls=max_total_tool_calls,
                        max_total_tokens=max_total_tokens,
                        max_output_tokens=max_output_tokens,
                        system_instruction=system_instruction,
                    )
                else:
                    response = await self._call(
                        sdk,
                        model,
                        prompt,
                        min(remaining, self._attempt_timeout_s),
                        media_items=media_items,
                        schema=schema,
                        max_output_tokens=max_output_tokens,
                        system_instruction=system_instruction,
                    )
                    executed_tool_results = []
                    turn_usage = None
            except Exception as exc:  # noqa: BLE001 - every SDK/network failure is classified below
                last = classify_gemini_error(exc)
                if last.kind != "BAD_REQUEST":
                    # A 400 is about this one request (e.g. a clip Gemini cannot read), not the
                    # model's health: a cooldown would let one bad upload block every other user.
                    self._cooldown.record_failure(model, last.retry_after_seconds)
                can_try_next = last.is_retryable and not last.is_project_wide
                will_fallback = index < len(plan) - 1 and can_try_next
                # Log the category only: provider error text can contain request fragments.
                log_event(
                    logger,
                    "ai.gemini.attempt_failed",
                    level=logging.WARNING,
                    message="gemini attempt failed",
                    model=model,
                    modelFallbackUsed=is_fallback,
                    errorCategory=category_for_gemini_kind(last.kind),
                    geminiKind=last.kind,
                    durationMs=round((self._clock() - attempt_started) * 1000),
                    willTryFallbackModel=will_fallback,
                )
                if not will_fallback:
                    break
                continue

            self._cooldown.record_success(model)

            candidate = response.candidates[0] if getattr(response, "candidates", None) else None
            raw_finish = getattr(candidate, "finish_reason", None)
            finish_reason_name: str | None = None
            if raw_finish is not None:
                finish_reason_name = (
                    raw_finish.name if hasattr(raw_finish, "name") else str(raw_finish)
                )

            parsed_obj = getattr(response, "parsed", None)
            resp_text = (getattr(response, "text", None) or "").strip()

            if parsed_obj is None and schema is not None and resp_text:
                try:
                    from onusfit_ai.shared.utils.js_compat import strip_code_fences

                    data = json.loads(strip_code_fences(resp_text))
                    if isinstance(data, dict):
                        parsed_obj = schema.model_validate(data)
                except Exception:
                    parsed_obj = None

            if turn_usage is not None:
                usage = LlmUsage(
                    model=model,
                    is_fallback=is_fallback,
                    input_tokens=turn_usage["input_tokens"],
                    output_tokens=turn_usage["output_tokens"],
                    cached_tokens=turn_usage["cached_tokens"],
                    thinking_tokens=turn_usage["thinking_tokens"],
                    total_tokens=turn_usage["total_tokens"],
                    duration_ms=round((self._clock() - attempt_started) * 1000),
                )
            else:
                usage = _usage_from(response, model, is_fallback, self._clock() - attempt_started)

            return LlmResult(
                text=resp_text,
                usage=usage,
                parsed=parsed_obj,
                finish_reason=finish_reason_name,
                tool_calls=executed_tool_results,
            )

        raise _to_llm_error(last, attempts_made=attempts)

    async def _call_multi_turn(
        self,
        sdk: Any,
        model: str,
        prompt: str,
        *,
        deadline: float,
        media_items: tuple[MediaInput, ...] = (),
        schema: type[BaseModel] | None = None,
        tools: list[Any],
        tool_handler: Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]],
        tool_cache: ToolCache,
        max_tool_rounds: int = _DEFAULT_MAX_TOOL_ROUNDS,
        max_total_tool_calls: int = _DEFAULT_MAX_TOOL_CALLS,
        max_total_tokens: int | None = None,
        max_output_tokens: int | None = None,
        system_instruction: str | None = None,
    ) -> tuple[Any, list[ToolExecutionResult], dict[str, int]]:
        round_count = 0
        executed_tool_results: list[ToolExecutionResult] = []
        accumulated_usage = {
            "input_tokens": 0,
            "output_tokens": 0,
            "cached_tokens": 0,
            "thinking_tokens": 0,
            "total_tokens": 0,
        }
        loop = _ToolLoop(
            handler=tool_handler,
            allowed_names=declared_tool_names(tools),
            cache=tool_cache,
            max_calls=max_total_tool_calls,
            deadline=deadline,
            clock=self._clock,
            attempt_timeout_s=self._attempt_timeout_s,
            model=model,
        )

        # Build initial contents
        initial_parts: list[types.Part] = [
            types.Part.from_bytes(data=item.data, mime_type=item.mime_type) for item in media_items
        ]
        initial_parts.append(types.Part.from_text(text=prompt))
        contents: list[types.Content] = [types.Content(role="user", parts=initial_parts)]

        final_response: Any = None

        while True:
            remaining = deadline - self._clock()
            if remaining < _MIN_SYNTHESIS_SECONDS:
                raise TimeoutError(
                    "Insufficient deadline remaining for AI tool execution/synthesis"
                )

            turn_timeout_s = min(remaining, self._attempt_timeout_s)

            tools_enabled = (
                round_count < max_tool_rounds
                and loop.calls < max_total_tool_calls
                and (
                    max_total_tokens is None or accumulated_usage["total_tokens"] < max_total_tokens
                )
            )

            config_kwargs: dict[str, Any] = {
                "http_options": types.HttpOptions(
                    timeout=int(turn_timeout_s * 1000),
                    retry_options=types.HttpRetryOptions(attempts=1),
                )
            }
            if max_output_tokens is not None:
                config_kwargs["max_output_tokens"] = max_output_tokens
            if system_instruction is not None:
                config_kwargs["system_instruction"] = system_instruction

            if tools_enabled:
                config_kwargs["tools"] = tools
            else:
                config_kwargs["tool_config"] = types.ToolConfig(
                    function_calling_config=types.FunctionCallingConfig(
                        mode=types.FunctionCallingConfigMode.NONE
                    )
                )
                if schema is not None:
                    config_kwargs["response_mime_type"] = "application/json"
                    config_kwargs["response_schema"] = schema

            config = types.GenerateContentConfig(**config_kwargs)

            async with asyncio.timeout(turn_timeout_s):
                response = await sdk.aio.models.generate_content(
                    model=model, contents=contents, config=config
                )

            final_response = response

            meta = getattr(response, "usage_metadata", None)
            turn_input = getattr(meta, "prompt_token_count", None) or 0
            turn_output = getattr(meta, "candidates_token_count", None) or 0
            turn_cached = getattr(meta, "cached_content_token_count", None) or 0
            turn_thinking = getattr(meta, "thoughts_token_count", None) or 0
            turn_total = getattr(meta, "total_token_count", None) or (turn_input + turn_output)

            accumulated_usage["input_tokens"] += turn_input
            accumulated_usage["output_tokens"] += turn_output
            accumulated_usage["cached_tokens"] += turn_cached
            accumulated_usage["thinking_tokens"] += turn_thinking
            accumulated_usage["total_tokens"] += turn_total

            function_calls = getattr(response, "function_calls", None) or []
            if not function_calls or not tools_enabled:
                if schema is not None and not getattr(response, "parsed", None):
                    resp_text = (getattr(response, "text", None) or "").strip()
                    parsed_ok = False
                    if resp_text:
                        try:
                            from onusfit_ai.shared.utils.js_compat import strip_code_fences

                            parsed_data = json.loads(strip_code_fences(resp_text))
                            if isinstance(parsed_data, dict):
                                schema.model_validate(parsed_data)
                                parsed_ok = True
                        except Exception:
                            parsed_ok = False
                    if not parsed_ok and tools_enabled and round_count > 0:
                        # Gemini cannot apply response_schema while tools are offered: ask once
                        # more with tools off and the schema on. A turn that already had the
                        # schema is final, so this repair happens at most once.
                        round_count = max_tool_rounds
                        continue
                loop.log_summary(
                    termination=_tool_loop_termination(
                        tools_enabled=tools_enabled,
                        round_count=round_count,
                        max_tool_rounds=max_tool_rounds,
                        loop=loop,
                        max_total_tool_calls=max_total_tool_calls,
                    ),
                    usage=accumulated_usage,
                )
                break

            round_count += 1
            candidate = response.candidates[0] if getattr(response, "candidates", None) else None
            model_content = getattr(candidate, "content", None)
            if model_content is None:
                model_content = types.Content(
                    role="model",
                    parts=[types.Part(function_call=fc) for fc in function_calls],
                )

            round_results = await loop.run_round(function_calls)
            executed_tool_results.extend(round_results)
            response_parts = [
                types.Part.from_function_response(name=r.tool_name, response=r.result)
                for r in round_results
            ]

            contents.append(model_content)
            contents.append(types.Content(role="user", parts=response_parts))

        return final_response, executed_tool_results, accumulated_usage

    async def _call(
        self,
        sdk: Any,
        model: str,
        prompt: str,
        timeout_s: float,
        media_items: tuple[MediaInput, ...] = (),
        schema: type[BaseModel] | None = None,
        max_output_tokens: int | None = None,
        system_instruction: str | None = None,
    ) -> Any:
        config_kwargs: dict[str, Any] = {
            "http_options": types.HttpOptions(
                timeout=int(timeout_s * 1000),
                retry_options=types.HttpRetryOptions(attempts=1),  # 1 = no SDK-level retries
            )
        }
        if schema is not None:
            config_kwargs["response_mime_type"] = "application/json"
            config_kwargs["response_schema"] = schema
        if max_output_tokens is not None:
            config_kwargs["max_output_tokens"] = max_output_tokens
        if system_instruction is not None:
            config_kwargs["system_instruction"] = system_instruction
        config = types.GenerateContentConfig(**config_kwargs)

        # Same content order as the former Node client: media clips first, then the prompt.
        contents: Any = (
            [
                *[
                    types.Part.from_bytes(data=item.data, mime_type=item.mime_type)
                    for item in media_items
                ],
                prompt,
            ]
            if media_items
            else prompt
        )
        async with asyncio.timeout(timeout_s):
            return await sdk.aio.models.generate_content(
                model=model, contents=contents, config=config
            )

    def _build_model_plan(
        self,
        primary_model: str,
        fallback_model: str | None,
    ) -> list[tuple[str, bool]]:
        fallback = fallback_model if fallback_model and fallback_model != primary_model else None
        fallback_ok = fallback is not None and self._cooldown.is_available(fallback)
        if self._cooldown.is_available(primary_model):
            plan: list[tuple[str, bool]] = [(primary_model, False)]
            if fallback is not None and fallback_ok:
                plan.append((fallback, True))
            return plan
        if fallback is not None and fallback_ok:
            log_event(
                logger,
                "ai.gemini.model_skipped",
                level=logging.WARNING,
                message="primary model is cooling down; using the fallback model",
                model=primary_model,
                reason="cooldown",
                cooldownRemainingSeconds=self._cooldown.remaining_seconds(primary_model),
            )
            return [(fallback, True)]
        wait = max(
            self._cooldown.remaining_seconds(primary_model),
            self._cooldown.remaining_seconds(fallback or primary_model),
        )
        raise LlmServiceError(
            code="AI_UNAVAILABLE",
            message=_BUSY_MESSAGE,
            retry_after_seconds=wait or 20,
            dispatched=False,
        )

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
        max_tool_rounds: int = _DEFAULT_MAX_TOOL_ROUNDS,
        max_total_tool_calls: int = _DEFAULT_MAX_TOOL_CALLS,
        max_total_tokens: int | None = None,
        max_output_tokens: int | None = None,
        system_instruction: str | None = None,
        user_id: str | None = None,
        on_tool_status: Callable[[str], Awaitable[None]] | None = None,
    ) -> AsyncIterator[LlmStreamChunk]:
        """Stream genuine incremental response chunks via `sdk.aio.models.generate_content_stream`.

        - Enforces pre-flight key, token budget, and cooldown checks before network dispatch.
        - When ``tools`` and ``tool_handler`` are given, handles tool-calling turns cleanly and
          streams the final non-tool synthesis turn token-by-token.
        - Falls back to ``fallback_model`` at most once, and ONLY if primary fails before any
          response delta chunk has been emitted to the caller.
        - Closes the underlying SDK stream immediately on cancellation or timeout.
        """
        _ = user_id  # Streaming never coalesces across requests; user scope stays in Node/claims.
        sdk = self._sdk_client()
        media_items = _normalize_media_inputs(media)

        if max_total_tokens is not None:
            estimated_input = estimate_multimodal_input_tokens(
                prompt,
                media_items,
                system_instruction=system_instruction,
            )
            if estimated_input > max_total_tokens:
                raise LlmServiceError(
                    code="INVALID_REQUEST",
                    message="Request exceeds the allowed AI token budget.",
                    dispatched=False,
                )

        plan = self._build_model_plan(primary_model, fallback_model)
        started = self._clock()
        deadline = started + deadline_s
        tool_cache: ToolCache = {}
        allowed_tool_names = declared_tool_names(tools)
        last: ClassifiedError | None = None
        attempts = 0
        emitted_any_chunk = False

        for index, (model, is_fallback) in enumerate(plan):
            remaining = deadline - self._clock()
            if remaining < _MIN_ATTEMPT_SECONDS:
                break
            attempts += 1
            attempt_started = self._clock()
            executed_tool_results: list[ToolExecutionResult] = []
            accumulated_usage = {
                "input_tokens": 0,
                "output_tokens": 0,
                "cached_tokens": 0,
                "thinking_tokens": 0,
                "total_tokens": 0,
            }
            round_count = 0
            loop = (
                _ToolLoop(
                    handler=tool_handler,
                    allowed_names=allowed_tool_names,
                    cache=tool_cache,
                    max_calls=max_total_tool_calls,
                    deadline=deadline,
                    clock=self._clock,
                    attempt_timeout_s=self._attempt_timeout_s,
                    model=model,
                    on_tool_status=on_tool_status,
                )
                if tools and tool_handler is not None
                else None
            )

            initial_parts: list[types.Part] = [
                types.Part.from_bytes(data=item.data, mime_type=item.mime_type)
                for item in media_items
            ]
            initial_parts.append(types.Part.from_text(text=prompt))
            contents: Any = (
                [types.Content(role="user", parts=initial_parts)]
                if (tools and tool_handler is not None)
                else (
                    [
                        *[
                            types.Part.from_bytes(data=item.data, mime_type=item.mime_type)
                            for item in media_items
                        ],
                        prompt,
                    ]
                    if media_items
                    else prompt
                )
            )

            try:
                while True:
                    turn_remaining = deadline - self._clock()
                    if turn_remaining < _MIN_ATTEMPT_SECONDS:
                        raise TimeoutError("AI request deadline exceeded before stream turn.")
                    turn_timeout_s = min(turn_remaining, self._attempt_timeout_s)

                    tools_enabled = (
                        loop is not None
                        and round_count < max_tool_rounds
                        and loop.calls < max_total_tool_calls
                        and (
                            max_total_tokens is None
                            or accumulated_usage["total_tokens"] < max_total_tokens
                        )
                    )

                    config_kwargs: dict[str, Any] = {
                        "http_options": types.HttpOptions(
                            timeout=int(turn_timeout_s * 1000),
                            retry_options=types.HttpRetryOptions(attempts=1),
                        )
                    }
                    if max_output_tokens is not None:
                        config_kwargs["max_output_tokens"] = max_output_tokens
                    if system_instruction is not None:
                        config_kwargs["system_instruction"] = system_instruction

                    if tools and tool_handler is not None:
                        if tools_enabled:
                            config_kwargs["tools"] = tools
                        else:
                            config_kwargs["tool_config"] = types.ToolConfig(
                                function_calling_config=types.FunctionCallingConfig(
                                    mode=types.FunctionCallingConfigMode.NONE
                                )
                            )
                            if schema is not None:
                                config_kwargs["response_mime_type"] = "application/json"
                                config_kwargs["response_schema"] = schema
                    elif schema is not None:
                        config_kwargs["response_mime_type"] = "application/json"
                        config_kwargs["response_schema"] = schema

                    config = types.GenerateContentConfig(**config_kwargs)

                    turn_usage = {
                        "input_tokens": 0,
                        "output_tokens": 0,
                        "cached_tokens": 0,
                        "thinking_tokens": 0,
                        "total_tokens": 0,
                    }
                    turn_function_calls: list[Any] = []
                    turn_model_contents: list[Any] = []
                    finish_reason_name: str | None = None

                    stream_obj: Any = None
                    try:
                        async with asyncio.timeout(turn_timeout_s):
                            stream_candidate = sdk.aio.models.generate_content_stream(
                                model=model,
                                contents=contents,
                                config=config,
                            )
                            stream_obj = (
                                await stream_candidate
                                if inspect.isawaitable(stream_candidate)
                                else stream_candidate
                            )
                            async for chunk in stream_obj:
                                meta = getattr(chunk, "usage_metadata", None)
                                if meta is not None:
                                    in_tok = getattr(meta, "prompt_token_count", None) or 0
                                    out_tok = getattr(meta, "candidates_token_count", None) or 0
                                    cached_tok = (
                                        getattr(meta, "cached_content_token_count", None) or 0
                                    )
                                    think_tok = getattr(meta, "thoughts_token_count", None) or 0
                                    tot_tok = getattr(meta, "total_token_count", None) or (
                                        in_tok + out_tok
                                    )
                                    turn_usage["input_tokens"] = max(
                                        turn_usage["input_tokens"], in_tok
                                    )
                                    turn_usage["output_tokens"] = max(
                                        turn_usage["output_tokens"], out_tok
                                    )
                                    turn_usage["cached_tokens"] = max(
                                        turn_usage["cached_tokens"], cached_tok
                                    )
                                    turn_usage["thinking_tokens"] = max(
                                        turn_usage["thinking_tokens"], think_tok
                                    )
                                    turn_usage["total_tokens"] = max(
                                        turn_usage["total_tokens"], tot_tok
                                    )

                                cand_content: Any = None
                                candidates = getattr(chunk, "candidates", None)
                                if candidates:
                                    cand0 = candidates[0]
                                    raw_finish = getattr(cand0, "finish_reason", None)
                                    if raw_finish is not None:
                                        finish_reason_name = (
                                            raw_finish.name
                                            if hasattr(raw_finish, "name")
                                            else str(raw_finish)
                                        )
                                    cand_content = getattr(cand0, "content", None)
                                    if cand_content is not None:
                                        turn_model_contents.append(cand_content)

                                fcs = getattr(chunk, "function_calls", None) or []
                                if not fcs and cand_content is not None:
                                    parts_list = getattr(cand_content, "parts", None) or []
                                    for p in parts_list:
                                        if not getattr(p, "thought", False):
                                            p_fc = getattr(p, "function_call", None)
                                            if p_fc is not None:
                                                fcs.append(p_fc)
                                if fcs:
                                    turn_function_calls.extend(fcs)

                                delta_text = _extract_stream_chunk_text(chunk)
                                if delta_text and not turn_function_calls:
                                    emitted_any_chunk = True
                                    yield LlmStreamChunk(
                                        text_delta=delta_text,
                                        model=model,
                                        is_fallback=is_fallback,
                                    )
                    finally:
                        if stream_obj is not None:
                            aclose = getattr(stream_obj, "aclose", None)
                            if callable(aclose):
                                try:
                                    await aclose()
                                except Exception:  # noqa: BLE001 - best-effort stream cleanup
                                    pass

                    for k, v in turn_usage.items():
                        accumulated_usage[k] += v

                    if turn_function_calls and tools_enabled and loop is not None:
                        round_count += 1
                        # A streamed turn arrives in several chunks: the model turn sent back must
                        # hold every part (thoughts, text, all function calls), not the first
                        # chunk's only, or Gemini rejects the unmatched function responses.
                        merged_parts = [
                            part
                            for content in turn_model_contents
                            for part in (getattr(content, "parts", None) or [])
                        ]
                        has_all_calls = sum(
                            1 for part in merged_parts if getattr(part, "function_call", None)
                        ) == len(turn_function_calls)
                        model_content = (
                            types.Content(role="model", parts=merged_parts)
                            if merged_parts and has_all_calls
                            else types.Content(
                                role="model",
                                parts=[types.Part(function_call=fc) for fc in turn_function_calls],
                            )
                        )

                        round_results = await loop.run_round(turn_function_calls)
                        executed_tool_results.extend(round_results)
                        response_parts = [
                            types.Part.from_function_response(name=r.tool_name, response=r.result)
                            for r in round_results
                        ]

                        contents.append(model_content)
                        contents.append(types.Content(role="user", parts=response_parts))
                        continue

                    if loop is not None:
                        loop.log_summary(
                            termination=_tool_loop_termination(
                                tools_enabled=tools_enabled,
                                round_count=round_count,
                                max_tool_rounds=max_tool_rounds,
                                loop=loop,
                                max_total_tool_calls=max_total_tool_calls,
                            ),
                            usage=accumulated_usage,
                        )
                    final_usage = LlmUsage(
                        model=model,
                        is_fallback=is_fallback,
                        input_tokens=accumulated_usage["input_tokens"],
                        output_tokens=accumulated_usage["output_tokens"],
                        cached_tokens=accumulated_usage["cached_tokens"],
                        thinking_tokens=accumulated_usage["thinking_tokens"],
                        total_tokens=accumulated_usage["total_tokens"],
                        duration_ms=round((self._clock() - attempt_started) * 1000),
                    )
                    if finish_reason_name == "SAFETY":
                        raise LlmServiceError(
                            code="PROVIDER_UNAVAILABLE",
                            message="Coach reply was blocked by safety policies.",
                            dispatched=True,
                            usage=final_usage,
                        )
                    if finish_reason_name == "MAX_TOKENS" and not emitted_any_chunk:
                        raise LlmServiceError(
                            code="PROVIDER_ERROR",
                            message="Coach reply exceeded maximum token limit.",
                            dispatched=True,
                            usage=final_usage,
                        )

                    self._cooldown.record_success(model)
                    yield LlmStreamChunk(
                        text_delta="",
                        model=model,
                        is_fallback=is_fallback,
                        usage=final_usage,
                        finish_reason=finish_reason_name,
                        tool_calls=executed_tool_results,
                        is_final=True,
                    )
                    return

            except asyncio.CancelledError:
                raise
            except LlmServiceError as exc:
                if exc.code == "PROVIDER_UNAVAILABLE" and "safety" in exc.message.lower():
                    raise
                last = ClassifiedError(
                    kind="UNKNOWN",
                    is_retryable=False,
                    is_project_wide=False,
                    retry_after_seconds=exc.retry_after_seconds or 0,
                )
                break
            except Exception as exc:  # noqa: BLE001 - every SDK/network failure is classified below
                last = classify_gemini_error(exc)
                if last.kind != "BAD_REQUEST":
                    self._cooldown.record_failure(model, last.retry_after_seconds)
                can_try_next = last.is_retryable and not last.is_project_wide
                will_fallback = not emitted_any_chunk and index < len(plan) - 1 and can_try_next
                log_event(
                    logger,
                    "ai.gemini.attempt_failed",
                    level=logging.WARNING,
                    message="gemini streaming attempt failed",
                    model=model,
                    modelFallbackUsed=is_fallback,
                    errorCategory=category_for_gemini_kind(last.kind),
                    geminiKind=last.kind,
                    durationMs=round((self._clock() - attempt_started) * 1000),
                    willTryFallbackModel=will_fallback,
                    streamedBeforeFailure=emitted_any_chunk,
                )
                if not will_fallback:
                    break
                continue

        raise _to_llm_error(last, attempts_made=attempts)

    async def embed_content(
        self,
        contents: list[str],
        *,
        model: str = "gemini-embedding-001",
        output_dimensionality: int = 768,
        task_type: str = "RETRIEVAL_DOCUMENT",
        title: str | None = None,
        timeout_s: float = 14.0,
    ) -> list[EmbeddingResult]:
        """Generate vector embeddings using Google Gemini gemini-embedding-001.

        Uses output_dimensionality=768 (Matryoshka Representation Learning)
        and semantic task_type for asymmetric retrieval. Enforces a hard timeout
        inside Python so hung embedding calls fail before Node's HTTP deadline.
        """
        if not contents:
            return []

        sdk = self._sdk_client()
        config_kwargs: dict[str, Any] = {
            "task_type": task_type,
            "output_dimensionality": output_dimensionality,
        }
        if title:
            config_kwargs["title"] = title

        config = types.EmbedContentConfig(**config_kwargs)
        started = time.perf_counter()

        try:
            async with asyncio.timeout(max(0.5, timeout_s)):
                response = await sdk.aio.models.embed_content(
                    model=model,
                    contents=contents,
                    config=config,
                )
            duration_ms = (time.perf_counter() - started) * 1000.0
            raw_embeddings = getattr(response, "embeddings", None) or []
            results = _build_embedding_results(response, raw_embeddings)
            reported_tokens = [r.input_tokens for r in results if r.input_tokens is not None]
            total_input_tokens = sum(reported_tokens) if reported_tokens else None

            if not embedding_metrics_recorded_var.get():
                try:
                    metrics_registry.record_embedding_call(
                        model=model,
                        duration_ms=duration_ms,
                        success=True,
                        text_count=len(contents),
                        input_tokens=total_input_tokens,
                    )
                except Exception:  # noqa: BLE001 - fail-open observability
                    pass
            return results
        except Exception as exc:  # noqa: BLE001
            duration_ms = (time.perf_counter() - started) * 1000.0
            classified = classify_gemini_error(exc)
            err_category = category_for_gemini_kind(classified.kind)
            if not embedding_metrics_recorded_var.get():
                try:
                    metrics_registry.record_embedding_call(
                        model=model,
                        duration_ms=duration_ms,
                        success=False,
                        text_count=len(contents),
                        error_category=err_category,
                        timeout=(classified.kind == "TIMEOUT"),
                    )
                except Exception:  # noqa: BLE001 - fail-open observability
                    pass
            log_event(
                logger,
                "ai.gemini.embed_failed",
                level=logging.WARNING,
                message="gemini embedding attempt failed",
                model=model,
                durationMs=round(max(0.0, duration_ms), 2),
                errorCategory=err_category,
                geminiKind=classified.kind,
            )
            raise _to_llm_error(classified, attempts_made=1) from exc


def _coerce_token_count(raw: Any) -> int | None:
    if isinstance(raw, int | float) and not isinstance(raw, bool) and raw >= 0:
        return int(raw)
    return None


def _build_embedding_results(response: Any, raw_embeddings: list[Any]) -> list[EmbeddingResult]:
    """Extract embedding vectors and genuine provider token counts without fabricating estimates."""
    per_item_counts = [
        _coerce_token_count(getattr(getattr(emb, "statistics", None), "token_count", None))
        for emb in raw_embeddings
    ]
    has_item_counts = any(count is not None for count in per_item_counts)

    usage_meta = getattr(response, "usage_metadata", None)
    meta_tokens = _coerce_token_count(getattr(usage_meta, "prompt_token_count", None))
    if meta_tokens is None:
        meta_tokens = _coerce_token_count(getattr(usage_meta, "total_token_count", None))

    results: list[EmbeddingResult] = []
    for idx, emb in enumerate(raw_embeddings):
        values = list(getattr(emb, "values", []))
        item_tokens: int | None
        if has_item_counts:
            item_tokens = per_item_counts[idx]
        elif meta_tokens is not None and raw_embeddings:
            # Attribute batch-level provider tokens to item 0 so batch sum stays exact.
            item_tokens = meta_tokens if idx == 0 else 0
        else:
            item_tokens = None
        results.append(EmbeddingResult(values=values, input_tokens=item_tokens))
    return results


def _extract_stream_chunk_text(chunk: Any) -> str:
    """Extract non-thought text from a streaming chunk without stripping whitespace."""
    candidates = getattr(chunk, "candidates", None)
    if candidates:
        content = getattr(candidates[0], "content", None)
        parts = getattr(content, "parts", None) if content is not None else None
        if parts is not None:
            texts: list[str] = []
            for part in parts:
                if getattr(part, "thought", False):
                    continue
                part_text = getattr(part, "text", None)
                if isinstance(part_text, str) and part_text:
                    texts.append(part_text)
            return "".join(texts)
    raw = getattr(chunk, "text", None)
    return raw if isinstance(raw, str) else ""


def _usage_from(response: Any, model: str, is_fallback: bool, elapsed_s: float) -> LlmUsage:
    meta = getattr(response, "usage_metadata", None)
    input_tokens = getattr(meta, "prompt_token_count", None) or 0
    output_tokens = getattr(meta, "candidates_token_count", None) or 0
    cached = getattr(meta, "cached_content_token_count", None) or 0
    thinking = getattr(meta, "thoughts_token_count", None) or 0
    total = getattr(meta, "total_token_count", None) or (input_tokens + output_tokens)
    return LlmUsage(
        model=model,
        is_fallback=is_fallback,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cached_tokens=cached,
        thinking_tokens=thinking,
        total_tokens=total,
        duration_ms=int(elapsed_s * 1000),
    )


def _to_llm_error(last: ClassifiedError | None, *, attempts_made: int) -> LlmServiceError:
    """Turn the final failure into a safe LLM service error. Nothing from Google leaks out."""
    if last is None:
        # The deadline ran out before any attempt could start.
        return LlmServiceError(
            code="PROVIDER_TIMEOUT",
            message="AI request timed out. Please try again.",
            dispatched=False,
        )
    if last.kind == "AUTH_ERROR":
        return LlmServiceError(
            code="PROVIDER_AUTH_ERROR",
            dispatched=True,
            message="AI service configuration error. Please ensure credentials are valid.",
        )
    if attempts_made > 1:  # primary AND fallback both failed
        return LlmServiceError(
            code="AI_UNAVAILABLE",
            dispatched=True,
            message=_BUSY_MESSAGE,
            retry_after_seconds=last.retry_after_seconds,
        )
    if last.kind == "QUOTA_EXHAUSTED_RPD" and last.is_project_wide:
        return LlmServiceError(
            code="PROVIDER_QUOTA_EXHAUSTED",
            dispatched=True,
            message="Daily AI Coach capacity has been reached. Please check back tomorrow.",
            retry_after_seconds=last.retry_after_seconds,
        )
    if last.kind in ("RATE_LIMIT_RPM", "QUOTA_EXHAUSTED_RPD"):
        return LlmServiceError(
            code="PROVIDER_RATE_LIMITED",
            dispatched=True,
            message=_BUSY_MESSAGE,
            retry_after_seconds=last.retry_after_seconds,
        )
    if last.kind == "TIMEOUT":
        return LlmServiceError(
            code="PROVIDER_TIMEOUT",
            dispatched=True,
            message="AI request timed out. Please try again.",
        )
    if last.kind in ("HIGH_DEMAND_503", "MODEL_NOT_FOUND"):
        return LlmServiceError(
            code="PROVIDER_UNAVAILABLE",
            dispatched=True,
            message="AI service is experiencing temporary peak demand. Please try again shortly.",
            retry_after_seconds=last.retry_after_seconds or None,
        )
    return LlmServiceError(
        code="PROVIDER_ERROR",
        dispatched=True,
        message="AI service is temporarily unavailable. Please try again.",
    )


def get_coach_tool_declarations() -> list[types.FunctionDeclaration]:
    """Return Gemini FunctionDeclaration objects for all AI Coach tools."""
    return [
        types.FunctionDeclaration(
            name=TOOL_GET_RECENT_WORKOUTS,
            description=(
                "Retrieve the authenticated user's recent completed workouts, exercise volume, "
                "and personal records. Use when the user asks about recent training, strength "
                "gains, or workout consistency."
            ),
            parameters_json_schema=GetRecentWorkoutsArgs.model_json_schema(),
        ),
        types.FunctionDeclaration(
            name=TOOL_GET_NUTRITION_SUMMARY,
            description=(
                "Retrieve the authenticated user's daily nutrition consumption (calories, "
                "protein, carbs, fat, water intake) and target comparisons. Use when the user "
                "asks about diet, macros, calorie balance, or water intake."
            ),
            parameters_json_schema=GetNutritionSummaryArgs.model_json_schema(),
        ),
        types.FunctionDeclaration(
            name=TOOL_GET_WEIGHT_TREND,
            description=(
                "Retrieve the authenticated user's body weight history logs and current progress "
                "toward their target weight. Use when the user asks about weight loss, weight "
                "gain, or weigh-in trends."
            ),
            parameters_json_schema=GetWeightTrendArgs.model_json_schema(),
        ),
        types.FunctionDeclaration(
            name=TOOL_SEARCH_EXERCISES,
            description=(
                "Search the verified exercise catalog by name, muscle group, or equipment. "
                "Use when recommending alternative movements, explaining technique, or answering "
                "exercise-specific questions."
            ),
            parameters_json_schema=SearchExercisesArgs.model_json_schema(),
        ),
    ]


def get_coach_tools() -> list[types.Tool]:
    """Return the Gemini Tool instance containing all coach function declarations."""
    return [types.Tool(function_declarations=get_coach_tool_declarations())]


def create_gemini_tools_from_schemas(tool_schemas: list[dict[str, Any]]) -> list[types.Tool]:
    """Convert discovered (MCP) tool definitions into one Gemini Tool.

    Uses `parameters_json_schema`, like the native coach declarations, so full Pydantic JSON
    Schemas (including nested `$defs`/`$ref`) are accepted. Raises ValueError for definitions
    Gemini would reject at request time (invalid or duplicate names, non-object parameters), so
    callers can fall back to the native tools before any model call is made.
    """
    decls: list[types.FunctionDeclaration] = []
    seen: set[str] = set()
    for s in tool_schemas:
        name = s.get("name")
        if not isinstance(name, str) or not _FUNCTION_NAME_RE.fullmatch(name):
            raise ValueError(f"Invalid Gemini function name: {name!r}")
        if name in seen:
            raise ValueError(f"Duplicate Gemini function name: {name!r}")
        seen.add(name)
        schema_dict = s.get("input_schema") or {"type": "object", "properties": {}}
        if not isinstance(schema_dict, dict) or schema_dict.get("type", "object") != "object":
            raise ValueError(f"Parameters of Gemini function {name!r} must be a JSON object schema")
        decls.append(
            types.FunctionDeclaration(
                name=name,
                description=str(s.get("description") or ""),
                parameters_json_schema={k: v for k, v in schema_dict.items() if k != "$schema"},
            )
        )
    return [types.Tool(function_declarations=decls)]
