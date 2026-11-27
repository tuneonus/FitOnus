"""Execution reliability for MCP tool calls (Phase 07).

Shared by the in-process server path (`FitOnusMcpServer.call_tool_in_process`, used by the coach
adapter) and the HTTP orchestrator path (`AgentToolOrchestrator`), so both enforce the same limits,
deadlines, output checks, and error codes.

State is per process: the Python service has no Redis client (Phase 02 added Redis to Node only), so
limits are enforced per instance, like the existing replay cache and approval tickets.
"""

import asyncio
import json
import re
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

from onusfit_ai.features.mcp.domain.contracts import McpConfig
from onusfit_ai.features.mcp.domain.errors import (
    McpConnectionError,
    McpError,
    McpRateLimitError,
    McpSchemaValidationError,
    McpTimeoutError,
    McpUpstreamError,
)

_WINDOW_SECONDS = 60.0
# Messages produced by InternalToolsClient / sanitize_tool_error for failures worth one more try.
_TRANSIENT_UPSTREAM = re.compile(
    r"timed out|network failure|temporary failure|status 5\d\d", re.IGNORECASE
)


class McpCallLimiter:
    """Per-user sliding-window rate limit plus per-user and global in-flight ceilings.

    Over-limit calls are rejected immediately (no queueing), so a flood cannot pile up waiters.
    Thread-safe and free of asyncio primitives, so one instance can serve every event loop.
    """

    def __init__(
        self,
        *,
        rate_per_minute: int,
        per_user_concurrency: int,
        total_concurrency: int,
        max_tracked_users: int = 10_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._rate = max(1, rate_per_minute)
        self._per_user = max(1, per_user_concurrency)
        self._total = max(1, total_concurrency)
        self._max_users = max(1, max_tracked_users)
        self._clock = clock
        self._lock = threading.Lock()
        self._windows: OrderedDict[str, deque[float]] = OrderedDict()
        self._inflight: dict[str, int] = {}
        self._total_inflight = 0

    @classmethod
    def from_config(cls, config: McpConfig) -> "McpCallLimiter":
        return cls(
            rate_per_minute=config.rate_limit_per_minute,
            per_user_concurrency=config.max_concurrent_calls_per_user,
            total_concurrency=config.max_concurrent_calls_total,
        )

    def acquire(self, user_id: str) -> None:
        now = self._clock()
        with self._lock:
            if self._total_inflight >= self._total:
                raise McpRateLimitError("global concurrency")
            if self._inflight.get(user_id, 0) >= self._per_user:
                raise McpRateLimitError("per-user concurrency")
            window = self._windows.get(user_id)
            if window is None:
                window = deque()
                self._windows[user_id] = window
                self._evict_idle_users()
            else:
                self._windows.move_to_end(user_id)
            while window and now - window[0] >= _WINDOW_SECONDS:
                window.popleft()
            if len(window) >= self._rate:
                raise McpRateLimitError("per-user rate")
            window.append(now)
            self._inflight[user_id] = self._inflight.get(user_id, 0) + 1
            self._total_inflight += 1

    def release(self, user_id: str) -> None:
        with self._lock:
            count = self._inflight.get(user_id, 0) - 1
            if count > 0:
                self._inflight[user_id] = count
            else:
                self._inflight.pop(user_id, None)
            self._total_inflight = max(0, self._total_inflight - 1)

    @contextmanager
    def slot(self, user_id: str) -> Iterator[None]:
        """Hold one call slot for `user_id` for the duration of the block."""
        self.acquire(user_id)
        try:
            yield
        finally:
            self.release(user_id)

    def _evict_idle_users(self) -> None:
        # Caller holds the lock. Oldest-first; users with calls in flight are kept.
        for uid in list(self._windows):
            if len(self._windows) <= self._max_users:
                return
            if uid not in self._inflight:
                del self._windows[uid]


def raise_for_upstream_error(tool_name: str, result: Any) -> Any:
    """Turn the `{"error": ...}` dict InternalToolsClient returns on failure into an McpUpstreamError.

    The message is already sanitized by `sanitize_tool_error` (no URLs, hosts, or tokens).
    """
    if isinstance(result, dict) and isinstance(result.get("error"), str):
        message = result["error"]
        raise McpUpstreamError(
            tool_name, message, retryable=bool(_TRANSIENT_UPSTREAM.search(message))
        )
    return result


def require_backend_client(tool_name: str, getter: Callable[[], Any] | None) -> Any | None:
    """Resolve the request's tools client; fail closed when a getter is wired but nothing is bound.

    Returns None only when no getter was configured at all (offline registries in tests and local
    tooling), where handlers keep their documented placeholder responses.
    """
    if getter is None:
        return None
    client = getter()
    if client is None:
        raise McpConnectionError(f"Tools backend is not available for tool '{tool_name}'")
    return client


@dataclass
class RetryState:
    """Attempts made by `execute_with_retries`, readable even when the call finally fails."""

    attempts: int = 0


async def execute_with_retries[T](
    call: Callable[[], Awaitable[T]],
    *,
    tool_name: str,
    timeout_seconds: float,
    retry_safe: bool,
    max_retries: int,
    backoff_seconds: float,
    state: RetryState | None = None,
) -> T:
    """Run `call` under one overall deadline; retry transient upstream failures of safe tools.

    Retries never extend the deadline, and only McpUpstreamError marked retryable is retried, and
    only when `retry_safe` (read-only tool). `state.attempts` records how many attempts ran.
    """
    state = state if state is not None else RetryState()
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout_seconds
    attempt = 0
    while True:
        attempt += 1
        remaining = deadline - loop.time()
        if remaining <= 0:
            raise McpTimeoutError(tool_name, timeout_seconds)
        state.attempts = attempt
        try:
            return await asyncio.wait_for(call(), timeout=remaining)
        except TimeoutError as exc:
            raise McpTimeoutError(tool_name, timeout_seconds) from exc
        except McpUpstreamError as exc:
            if not (retry_safe and exc.retryable and attempt <= max_retries):
                raise
            delay = backoff_seconds * attempt
            if deadline - loop.time() <= delay:
                raise
            if delay > 0:
                await asyncio.sleep(delay)


def normalize_tool_output(tool_name: str, raw: Any, max_bytes: int) -> tuple[str, dict[str, Any]]:
    """Validate a handler's output and return (content, structured_data).

    Output must be JSON-serializable (dict/list) or a scalar, and fit within `max_bytes`, so an
    oversized or malformed payload never reaches the LLM.
    """
    if isinstance(raw, (dict, list)):
        try:
            content = json.dumps(raw, allow_nan=False)
        except (TypeError, ValueError) as exc:
            raise McpSchemaValidationError(tool_name, "tool output is not valid JSON") from exc
    elif raw is None or isinstance(raw, (str, int, float, bool)):
        content = str(raw)
    else:
        raise McpSchemaValidationError(
            tool_name, f"unsupported tool output type '{type(raw).__name__}'"
        )
    if len(content.encode("utf-8")) > max_bytes:
        raise McpSchemaValidationError(tool_name, "tool output exceeds the maximum allowed size")
    structured = raw if isinstance(raw, dict) else {"result": raw}
    return content, structured


def classify_tool_error(tool_name: str, exc: BaseException) -> tuple[str, str]:
    """Map any failure to (stable error code, caller-safe message).

    Unexpected exceptions get a generic message: their text can carry internal details.
    """
    if isinstance(exc, McpError):
        return exc.code, exc.message
    if isinstance(exc, TimeoutError):
        return "MCP_TIMEOUT_ERROR", f"Tool '{tool_name}' timed out"
    return "MCP_TOOL_EXECUTION_ERROR", f"Tool '{tool_name}' failed unexpectedly"
