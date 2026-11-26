"""Start and stop LangSmith tracing (called from the app's lifespan in main.py)."""

import asyncio
import logging
from collections.abc import Mapping
from typing import Final

from onusfit_ai.shared.config.langsmith import LangSmithSettings, load_langsmith_settings
from onusfit_ai.shared.langsmith.runtime import (
    ClientFactory,
    LangSmithRuntime,
    detach_runtime,
    flush_runtime,
    install_runtime,
)
from onusfit_ai.shared.langsmith.spans import observe_span
from onusfit_ai.shared.logging.logging import log_event
from onusfit_ai.shared.logging.tracing import set_span_observer

logger = logging.getLogger("onusfit_ai.langsmith")

# Render gives a stopping instance 30 s; queued traces get a few of them, the rest are dropped.
SHUTDOWN_FLUSH_TIMEOUT_S: Final = 5.0


def setup_langsmith(
    settings: LangSmithSettings, *, client_factory: ClientFactory | None = None
) -> LangSmithRuntime | None:
    """Turn tracing on (or off) for this process. `client_factory` is for tests (no network)."""
    runtime = install_runtime(settings, client_factory=client_factory)
    set_span_observer(observe_span if runtime is not None else None)
    log_event(
        logger,
        "langsmith.tracing",
        level=logging.INFO,
        message="LangSmith tracing " + ("enabled" if runtime is not None else "disabled"),
        enabled=runtime is not None,
        project=settings.project if runtime is not None else None,
        sampleRate=settings.sample_rate if runtime is not None else None,
        captureContent=settings.capture_content if runtime is not None else None,
        customEndpoint=settings.endpoint is not None,
        # Presence only, never the value.
        apiKeyConfigured=settings.api_key is not None,
    )
    return runtime


def setup_langsmith_from_env(
    env: Mapping[str, str], *, environment: str
) -> LangSmithRuntime | None:
    return setup_langsmith(load_langsmith_settings(env, environment=environment))


async def shutdown_langsmith(timeout_s: float = SHUTDOWN_FLUSH_TIMEOUT_S) -> None:
    """Stop tracing new requests, then send what is queued for at most `timeout_s` seconds."""
    runtime = detach_runtime()
    set_span_observer(None)
    if runtime is None:
        return
    # The SDK's flush blocks on a thread condition; run it off the event loop.
    await asyncio.to_thread(flush_runtime, runtime, timeout_s)
    log_event(
        logger,
        "langsmith.flushed",
        level=logging.INFO,
        exportFailures=runtime.health.export_failures,
        internalFailures=runtime.health.internal_failures,
    )
