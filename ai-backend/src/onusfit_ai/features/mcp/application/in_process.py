"""In-process execution of read-only MCP tools (the path the coach adapter uses).

Kept in the application layer so tracing, metrics, and logging stay out of the transport adapter.
"""

import json
import logging
import time
from typing import Any

from onusfit_ai.features.mcp.application.registry import McpToolRegistry
from onusfit_ai.features.mcp.application.reliability import (
    McpCallLimiter,
    RetryState,
    classify_tool_error,
    execute_with_retries,
    normalize_tool_output,
)
from onusfit_ai.features.mcp.application.security import McpSecurityGuardrails
from onusfit_ai.features.mcp.domain.contracts import McpConfig, McpToolResult
from onusfit_ai.features.mcp.domain.errors import McpSecurityError
from onusfit_ai.shared.logging import log_event, metrics_registry, start_async_span

logger = logging.getLogger("onusfit_ai.mcp.in_process")


async def execute_read_tool(
    *,
    registry: McpToolRegistry,
    guardrails: McpSecurityGuardrails,
    limiter: McpCallLimiter,
    config: McpConfig,
    name: str,
    arguments: dict[str, Any],
    user_id: str,
    request_id: str,
) -> McpToolResult:
    """Execute a security-validated, read-only/preview tool.

    Enforces identity, allowlist, argument schema, per-user limits, one overall deadline with safe
    retries, and output validation. Every failure is a result with a stable `error_code`; the call
    is traced as `mcp.server.<tool>` (exported to LangSmith) and recorded in the tool metrics.
    """
    start = time.perf_counter()
    definition = registry.get_tool(name)
    handler = registry.get_tool_handler(name)
    if not definition or not handler:
        return McpToolResult(
            tool_name=name,
            content=json.dumps({"error": f"Tool '{name}' not found"}),
            is_error=True,
            error_message=f"Tool '{name}' not found",
            error_code="MCP_TOOL_NOT_FOUND",
        )

    retry = RetryState()
    async with start_async_span(
        f"mcp.server.{name}",
        attributes={"tool": name, "isWrite": definition.is_write},
    ) as span:
        try:
            uid = user_id.strip()
            if not uid:
                raise McpSecurityError("Authenticated user_id is required")

            guardrails.validate_tool_allowed(name)
            payload_bytes = len(json.dumps(arguments, default=str).encode("utf-8"))
            guardrails.validate_request_size(payload_bytes)
            validated_args = guardrails.validate_tool_arguments(name, arguments)

            if definition.is_write:
                raise McpSecurityError(
                    f"Mutating write tool '{name}' requires HITL approval workflow via AgentToolOrchestrator"
                )

            with limiter.slot(uid):
                res = await execute_with_retries(
                    lambda: handler(validated_args, uid, request_id),
                    tool_name=name,
                    timeout_seconds=config.per_tool_timeout_seconds,
                    retry_safe=True,
                    max_retries=config.max_read_retries,
                    backoff_seconds=config.retry_backoff_seconds,
                    state=retry,
                )
            content_str, structured = normalize_tool_output(
                name, res, config.max_response_size_bytes
            )
            result = McpToolResult(
                tool_name=name,
                content=guardrails.sanitize_tool_output(name, content_str),
                structured_data=structured,
                is_error=False,
            )
        except Exception as exc:  # noqa: BLE001 - every failure becomes a typed result
            code, message = classify_tool_error(name, exc)
            safe_error = guardrails.sanitize_tool_output(name, message)
            span.mark_error(code)
            span.set_attribute("errorCode", code)
            result = McpToolResult(
                tool_name=name,
                content=json.dumps({"error": safe_error}),
                structured_data={"error": safe_error},
                is_error=True,
                error_message=safe_error,
                error_code=code,
            )
        span.set_attribute("attempts", retry.attempts)

    elapsed_ms = (time.perf_counter() - start) * 1000.0
    result.execution_time_ms = elapsed_ms
    _record_outcome(name, request_id, result, elapsed_ms, retry.attempts)
    return result


def _record_outcome(
    name: str, request_id: str, result: McpToolResult, elapsed_ms: float, attempts: int
) -> None:
    """Metrics + structured log for one in-process MCP tool call (fail-open)."""
    try:
        metrics_registry.record_tool_call(
            tool_name=name, duration_ms=elapsed_ms, success=not result.is_error, cached=False
        )
        log_event(
            logger,
            "mcp.tool.failed" if result.is_error else "mcp.tool.completed",
            level=logging.WARNING if result.is_error else logging.INFO,
            message="MCP in-process tool call finished",
            aiRequestId=request_id or None,
            tool=name,
            path="in_process",
            attempts=attempts,
            errorCode=result.error_code,
            durationMs=round(elapsed_ms, 2),
            success=not result.is_error,
        )
    except Exception:  # noqa: BLE001 - fail-open observability
        pass
