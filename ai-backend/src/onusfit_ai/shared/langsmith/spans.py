"""In-house spans that wrap real work, exported as LangSmith tool / retriever / chain runs.

Tool execution is already instrumented with `start_async_span` everywhere it happens (Node tool
HTTP calls, the MCP orchestrator, the multi-agent tool gateway, A2A delegation). Rather than add a
second set of hooks to those call sites, the LangSmith observer listens to the same spans, so the
two never disagree about what ran, when, and whether it failed.

Only the span families below are exported. Anything else is ignored, in particular `agent.tool.*`
from domain telemetry: it is recorded after the tool has finished (zero duration), and exporting it
would show a tool run that does not reflect the real call.
"""

import re
from collections.abc import Mapping
from contextlib import AbstractContextManager, nullcontext
from types import TracebackType
from typing import Any, Final, Literal

from onusfit_ai.shared.contracts.tools import TOOL_RETRIEVE_FITNESS_KNOWLEDGE
from onusfit_ai.shared.langsmith.runtime import end_run, run_context, start_child_run
from onusfit_ai.shared.logging.tracing import SpanHandle

SpanRunType = Literal["tool", "retriever", "chain"]

# span-name prefix -> LangSmith run type
_EXPORTED: Final[tuple[tuple[str, SpanRunType], ...]] = (
    ("tools.http.", "tool"),  # Python -> Node internal tool call (the real data access)
    ("mcp.orchestrator.", "tool"),  # MCP HTTP orchestrator tool execution
    ("mcp.server.", "tool"),  # in-process MCP server tool execution (coach adapter path)
    ("multi_agent.tool.", "tool"),  # multi-agent gateway (MCP first, native fallback)
    ("a2a.delegate.", "chain"),  # agent-to-agent delegation
)
# Tools whose job is knowledge retrieval (Node runs the pgvector + text hybrid search).
_RETRIEVERS: Final = frozenset({TOOL_RETRIEVE_FITNESS_KNOWLEDGE})
_SAFE_NAME: Final = re.compile(r"^[A-Za-z0-9_.:-]{1,100}$")


def _run_type_for(operation: str) -> SpanRunType | None:
    for prefix, run_type in _EXPORTED:
        if operation.startswith(prefix):
            subject = operation[len(prefix) :]
            return "retriever" if subject in _RETRIEVERS and run_type == "tool" else run_type
    return None


class _SpanRun:
    """Wraps one span body: nested runs attach to it; it ends with the span's real outcome."""

    def __init__(self, run: Any, handle: SpanHandle) -> None:  # a langsmith RunTree
        self._run = run
        self._handle = handle
        self._context: AbstractContextManager[None] | None = None

    def __enter__(self) -> "_SpanRun":
        self._context = run_context(parent=self._run)
        self._context.__enter__()
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        if self._context is not None:
            self._context.__exit__(exc_type, exc, tb)
        failed = exc_type is not None or self._handle.status == "error"
        # Span attributes are already metadata-only (tool names, routes, status codes).
        outputs: dict[str, Any] = {"status": "error" if failed else "ok", **self._handle.attributes}
        error = None
        if failed:
            error = self._handle.error_category or (exc_type.__name__ if exc_type else "error")
        end_run(self._run, outputs=outputs, error=error)  # returns None: never swallows the error


def observe_span(operation: str, handle: SpanHandle) -> AbstractContextManager[object]:
    """The `SpanObserver` registered with shared/logging/tracing.py while LangSmith is on."""
    run_type = _run_type_for(operation)
    if run_type is None or not _SAFE_NAME.fullmatch(operation):
        return nullcontext()
    attributes: Mapping[str, Any] = handle.attributes
    run = start_child_run(
        operation,
        run_type,
        inputs={"operation": operation, **attributes},
        metadata={"inHouseSpanId": handle.context.span_id},
    )
    if run is None:
        return nullcontext()
    return _SpanRun(run, handle)
