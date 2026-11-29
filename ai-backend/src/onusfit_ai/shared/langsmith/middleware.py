"""One LangSmith trace per sampled AI request.

For each internal AI route (the same route list the request logs use), this middleware decides once
whether the request is traced. A traced request gets a root `chain` run named after the feature
(`coach_chat`, `voice_meal`, `knowledge_embed`, ...); everything traced during the request, i.e.
LangGraph's own runs, the Gemini runs and the tool runs, nests under it and uses the redacting
client. Every other request runs with tracing explicitly disabled, which also overrides the SDK's
global environment switch.

The root run carries identifiers, never member data: the Node correlation id and AI request id (the
same ids every log line has, so a trace and its logs can be joined), the W3C trace id, the feature,
the environment and the sample rate. It never reads the request or response body.
"""

import logging
from typing import Any

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from onusfit_ai.shared.langsmith.runtime import (
    end_run,
    get_langsmith_runtime,
    is_sampled,
    run_context,
    start_root_run,
)
from onusfit_ai.shared.logging import collect_trace_annotations
from onusfit_ai.shared.logging.logging import (
    SERVICE_NAME,
    ai_request_id_var,
    correlation_id_var,
    log_event,
    trace_id_var,
)
from onusfit_ai.shared.observability.observability import FEATURE_BY_PATH

logger = logging.getLogger("onusfit_ai.langsmith")


class LangSmithTracingMiddleware:
    """Pure ASGI middleware. Must sit inside `RequestObservabilityMiddleware` (it reads its ids)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        runtime = get_langsmith_runtime()
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        if runtime is None:
            # FitOnus tracing is off, but the SDK's own LANGSMITH_TRACING switch may still be set
            # (production refuses to start with it; development only warns). Without this, LangGraph
            # would trace whole graph states through the SDK's default client, with no redaction.
            with run_context(enabled=False):
                await self.app(scope, receive, send)
            return

        path = str(scope["path"])
        feature = FEATURE_BY_PATH.get(path)
        correlation_id = correlation_id_var.get()
        ai_request_id = ai_request_id_var.get()
        # Health checks, the observability endpoint and MCP transport are never traced.
        traced = feature is not None and is_sampled(
            runtime.settings.sample_rate, correlation_id or ai_request_id
        )
        root = None
        if traced:
            metadata: dict[str, Any] = {
                "feature": feature,
                "environment": runtime.settings.environment,
                "service": SERVICE_NAME,
                "sampleRate": runtime.settings.sample_rate,
                "correlationId": correlation_id,
                "aiRequestId": ai_request_id,
                "traceId": trace_id_var.get(),
            }
            root = start_root_run(
                runtime,
                str(feature),
                inputs={"method": str(scope["method"]), "path": path, "feature": feature},
                metadata={k: v for k, v in metadata.items() if v is not None},
                tags=["onusfit-ai", f"env:{runtime.settings.environment}", f"feature:{feature}"],
            )
        if root is None:
            with run_context(enabled=False):
                await self.app(scope, receive, send)
            return

        log_event(
            logger,
            "langsmith.trace.started",
            level=logging.DEBUG,
            langsmithRunId=str(root.id),
        )
        status = 500  # what Starlette answers if the application raises before responding

        async def send_wrapper(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = int(message["status"])
            await send(message)

        # Ids a handler learns while it runs (e.g. a workflow `thread_id`) go on the root run, so
        # LangSmith groups every request of one durable thread together. The redacting client's
        # metadata allow-list still filters them.
        with collect_trace_annotations() as annotations:
            try:
                with run_context(parent=root, enabled=True, runtime=runtime):
                    await self.app(scope, receive, send_wrapper)
            except BaseException as exc:
                end_run(
                    root,
                    outputs={"httpStatus": status},
                    error=type(exc).__name__,
                    metadata=annotations,
                )
                raise
        # A status of 400 or more marks the trace as failed, so failed requests are easy to filter.
        end_run(
            root,
            outputs={"httpStatus": status},
            error=f"http_{status}" if status >= 400 else None,
            metadata=annotations,
        )
