"""The LangSmith client, the sampling decision, and small helpers to open and close runs.

This is the only module that imports the `langsmith` SDK (tests/test_architecture.py enforces it).

Design rules, all fail-open (tracing must never change an AI answer or its latency budget):
  * Runs are exported by the SDK's background thread through a bounded queue: creating a run only
    redacts it and enqueues it. A slow or unreachable LangSmith delays nothing; when the queue is
    full the SDK drops runs and logs that it did.
  * Child runs are only created under an active request trace (see `middleware.py`). Code running
    outside a sampled request never creates a root run of its own, so nothing escapes sampling,
    the project choice or the redacting client.
  * Every helper swallows its own failures. A tracing bug is counted and logged, never raised.
"""

import hashlib
import logging
import secrets
import threading
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Final

from langsmith import Client, RunTree
from langsmith.client import RUN_TYPE_T
from langsmith.run_helpers import get_current_run_tree, get_tracing_context, tracing_context

from onusfit_ai.shared.config.langsmith import LangSmithSettings
from onusfit_ai.shared.langsmith.redaction import (
    redact_error,
    redact_metadata,
    redact_payload,
)
from onusfit_ai.shared.logging.logging import log_event

logger = logging.getLogger("onusfit_ai.langsmith")

# Export happens on the SDK's background thread; these bound how long it waits on LangSmith.
_CONNECT_TIMEOUT_MS: Final = 2_000
_READ_TIMEOUT_MS: Final = 10_000
# At most one export-failure log line per interval (an outage would otherwise flood the logs).
_FAILURE_LOG_INTERVAL_S: Final = 60.0


class RedactingLangSmithClient(Client):
    """A LangSmith client that redacts every run it sends, whoever produced it.

    Inputs, outputs and metadata go through the SDK's own `hide_*` hooks, which receive the raw
    values (no serialization on the request path). The run's `error` string has no hook unless an
    `anonymizer` is used, and an anonymizer would JSON-serialize every input first, so `error` is
    redacted here, in the two public methods every run passes through (`RunTree.post`/`patch` and
    LangGraph's tracer both call them).
    """

    def __init__(self, *, capture_content: bool, **kwargs: Any) -> None:
        def hide_payload(payload: dict[str, Any]) -> dict[str, Any]:
            return redact_payload(payload, capture_content=capture_content)

        super().__init__(
            hide_inputs=hide_payload,
            hide_outputs=hide_payload,
            hide_metadata=redact_metadata,
            # Sampling is decided once per request by `is_sampled`; the client must not sample
            # again (a child dropped without its parent would break the tree).
            tracing_sampling_rate=1.0,
            **kwargs,
        )
        self._onusfit_capture_content = capture_content

    def create_run(
        self, name: str, inputs: dict[str, Any], run_type: RUN_TYPE_T, **kwargs: Any
    ) -> None:
        if kwargs.get("error") is not None:
            kwargs["error"] = redact_error(
                kwargs["error"], capture_content=self._onusfit_capture_content
            )
        super().create_run(name, inputs, run_type, **kwargs)

    def update_run(self, run_id: Any, **kwargs: Any) -> None:
        if kwargs.get("error") is not None:
            kwargs["error"] = redact_error(
                kwargs["error"], capture_content=self._onusfit_capture_content
            )
        super().update_run(run_id, **kwargs)


@dataclass
class TracingHealth:
    """Counters for the tracing pipeline itself (exposed to tests and logs; never raises)."""

    export_failures: int = 0
    internal_failures: int = 0
    _last_logged: float = field(default=0.0, repr=False)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def record(self, kind: str, error: BaseException | None) -> None:
        with self._lock:
            if kind == "export":
                self.export_failures += 1
            else:
                self.internal_failures += 1
            now = time.monotonic()
            should_log = now - self._last_logged >= _FAILURE_LOG_INTERVAL_S
            if should_log:
                self._last_logged = now
        if should_log:
            # Class name only: the SDK's exception text can include the endpoint and server reply.
            log_event(
                logger,
                f"langsmith.{kind}_failed",
                level=logging.WARNING,
                message=f"LangSmith tracing {kind} failure (AI requests are unaffected)",
                errorType=type(error).__name__ if error is not None else None,
                exportFailures=self.export_failures,
                internalFailures=self.internal_failures,
            )


@dataclass
class LangSmithRuntime:
    settings: LangSmithSettings
    client: Client
    health: TracingHealth


# Builds the client for a runtime; tests pass one that records instead of sending.
type ClientFactory = Callable[[LangSmithSettings, TracingHealth], Client]

_runtime: LangSmithRuntime | None = None
_runtime_lock = threading.Lock()


def build_client(settings: LangSmithSettings, health: TracingHealth) -> Client:
    """The production client: redacting, batched in the background, short network timeouts."""
    return RedactingLangSmithClient(
        capture_content=settings.capture_content,
        api_url=settings.endpoint,
        api_key=settings.api_key,
        timeout_ms=(_CONNECT_TIMEOUT_MS, _READ_TIMEOUT_MS),
        tracing_error_callback=lambda exc: health.record("export", exc),
    )


def install_runtime(
    settings: LangSmithSettings, *, client_factory: ClientFactory | None = None
) -> LangSmithRuntime | None:
    """Start tracing with `settings` (or stop it when they are disabled). Returns the runtime."""
    global _runtime
    if not settings.enabled:
        with _runtime_lock:
            _runtime = None
        return None
    health = TracingHealth()
    client = (client_factory or build_client)(settings, health)
    runtime = LangSmithRuntime(settings=settings, client=client, health=health)
    with _runtime_lock:
        _runtime = runtime
    return runtime


def detach_runtime() -> LangSmithRuntime | None:
    """Stop tracing new requests; return the runtime so its queue can still be flushed."""
    global _runtime
    with _runtime_lock:
        runtime, _runtime = _runtime, None
    return runtime


def get_langsmith_runtime() -> LangSmithRuntime | None:
    return _runtime


def is_sampled(rate: float, key: str | None = None) -> bool:
    """Head sampling, decided once per request.

    With a key (the Node correlation id) the decision is deterministic: a retried request gets the
    same answer, and tests can predict it. Without one it is random.
    """
    if rate >= 1.0:
        return True
    if rate <= 0.0:
        return False
    if key:
        bucket = int.from_bytes(hashlib.sha256(key.encode()).digest()[:8], "big") / 2**64
    else:
        bucket = secrets.randbelow(2**53) / 2**53
    return bucket < rate


def _note_internal_failure(exc: BaseException) -> None:
    runtime = _runtime
    if runtime is not None:
        runtime.health.record("internal", exc)


def current_parent_run() -> RunTree | None:
    """The run new child runs attach to: only inside a sampled, traced request."""
    if _runtime is None:
        return None
    try:
        if get_tracing_context().get("enabled") is False:
            return None
        return get_current_run_tree()
    except Exception as exc:  # noqa: BLE001 - fail-open
        _note_internal_failure(exc)
        return None


def start_root_run(
    runtime: LangSmithRuntime,
    name: str,
    *,
    inputs: dict[str, Any],
    metadata: dict[str, Any],
    tags: list[str],
) -> RunTree | None:
    try:
        root = RunTree(
            name=name,
            run_type="chain",
            inputs=inputs,
            ls_client=runtime.client,
            project_name=runtime.settings.project,
            extra={"metadata": metadata},
            tags=tags,
        )
        root.post()
        return root
    except Exception as exc:  # noqa: BLE001 - fail-open
        _note_internal_failure(exc)
        return None


def start_child_run(
    name: str,
    run_type: RUN_TYPE_T,
    *,
    inputs: dict[str, Any],
    metadata: Mapping[str, Any] | None = None,
) -> RunTree | None:
    """Open a child of the current run; None when not tracing (callers then just do the work)."""
    parent = current_parent_run()
    if parent is None:
        return None
    try:
        child = parent.create_child(
            name=name, run_type=run_type, inputs=inputs, extra={"metadata": dict(metadata or {})}
        )
        child.post()
        return child
    except Exception as exc:  # noqa: BLE001 - fail-open
        _note_internal_failure(exc)
        return None


def end_run(
    run: RunTree | None,
    *,
    outputs: dict[str, Any] | None = None,
    error: str | None = None,
    metadata: Mapping[str, Any] | None = None,
) -> None:
    if run is None:
        return
    try:
        if metadata:
            run.add_metadata(dict(metadata))
        run.end(outputs=outputs, error=error)
        run.patch()
    except Exception as exc:  # noqa: BLE001 - fail-open
        _note_internal_failure(exc)


@contextmanager
def run_context(
    *,
    parent: RunTree | None = None,
    enabled: bool | None = None,
    runtime: LangSmithRuntime | None = None,
) -> Iterator[None]:
    """`tracing_context` that can never break the code it wraps.

    With `parent`, nested runs (ours and LangGraph's) attach to it. With `enabled=False`, nothing
    inside is traced, even if someone set the SDK's global environment switch. Must wrap code
    WITHOUT a `yield` of an outer generator inside it: the context is a context variable, set and
    reset in the same step.
    """
    kwargs: dict[str, Any] = {}
    if parent is not None:
        kwargs["parent"] = parent
    if enabled is not None:
        kwargs["enabled"] = enabled
    if runtime is not None:
        kwargs["client"] = runtime.client
        kwargs["project_name"] = runtime.settings.project
    manager = None
    try:
        manager = tracing_context(**kwargs)
        manager.__enter__()
    except Exception as exc:  # noqa: BLE001 - fail-open
        _note_internal_failure(exc)
        manager = None
    try:
        yield
    finally:
        if manager is not None:
            try:
                manager.__exit__(None, None, None)
            except Exception as exc:  # noqa: BLE001 - fail-open
                _note_internal_failure(exc)


def flush_runtime(runtime: LangSmithRuntime, timeout_s: float) -> None:
    """Drain queued runs for at most `timeout_s` seconds, then stop the SDK's threads."""
    try:
        runtime.client.flush(timeout=timeout_s)
    except Exception as exc:  # noqa: BLE001 - shutdown must not fail because of tracing
        runtime.health.record("export", exc)
    try:
        runtime.client.cleanup(timeout=0)
    except Exception as exc:  # noqa: BLE001
        runtime.health.record("internal", exc)
