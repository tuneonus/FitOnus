# MCP production hardening (Phase 07)

The MCP subsystem lives in `src/onusfit_ai/features/mcp/`. It is off by default (`MCP_ENABLED=false`). Phase 07 kept the tool names, argument schemas, and result shapes. It changed how calls are executed, limited, and reported.

## Two execution paths

| Path | Used by | Entry point |
| --- | --- | --- |
| In-process | The coach adapter (`shared/tools/mcp.py`) and the multi-agent gateway | `FitOnusMcpServer.call_tool_in_process` delegates to `application/in_process.py` |
| HTTP | `/internal/v1/mcp/*` routes | `AgentToolOrchestrator` (adds HITL approval tickets and idempotency for writes) |

Both paths use `application/reliability.py` for limits, deadlines, retries, output checks, and error codes. They also share one `McpCallLimiter`.

## Lifecycle and data access

- `main.py` builds the shared server from the environment settings through `get_mcp_config`.
- The server is a process-wide singleton, so it cannot hold a tools client. Its data tools read the caller's `InternalToolsClient` from a request-scoped ContextVar (`bind_request_tools_client`). The coach adapter and the HTTP routes bind it.
- If no client is bound, data tools fail with `MCP_CONNECTION_ERROR`. Before Phase 07, the shared server returned hard-coded placeholder profile, workout, and weight data.
- Registries built without a getter keep their placeholder responses for offline tests. Production never builds one.
- The protocol client bounds the `initialize` handshake and ping with the tool timeout. Cached discovery expires after `MCP_DISCOVERY_TTL_SECONDS`. A session failure marks the client disconnected, so the next call renegotiates.

## Authentication and authorization

- The routes return 404 while MCP is disabled.
- `/approval/confirm` executes a write, so it requires the `ai:tools:write` scope. Every other route requires `ai:tools:read`.
- Identity always comes from the verified token `sub`. The SDK-transport ContextVars default to empty, so stdio or streamable HTTP calls without a bound identity fail closed. They used to fall back to `"authenticated_user"`.

## Limits, deadlines, and retries

| Setting | Default | Meaning |
| --- | --- | --- |
| `MCP_RATE_LIMIT_PER_MINUTE` | 120 | Calls per user in any rolling 60 s window |
| `MCP_MAX_CONCURRENT_PER_USER` | 8 | Calls per user in flight at once |
| `max_concurrent_calls_total` | 64 | Calls in flight across all users (`McpConfig` only) |
| `MCP_TIMEOUT_SECONDS` | 5 | One deadline per call, retries included |
| `MCP_MAX_READ_RETRIES` | 1 | Retries for transient upstream failures (timeout, network, 5xx) of read-only tools |

- A call over a limit is rejected immediately with `MCP_RATE_LIMITED`. Calls are not queued.
- The HTTP path applies limits before approval tickets are created.
- Writes are never retried.
- Approval tickets and idempotency records are capped at 10,000 entries each, and expired entries are pruned.

## Output validation and errors

- A tool output must be JSON-serializable and no larger than 256 KB (`max_response_size_bytes`). Otherwise the call fails with `MCP_SCHEMA_VALIDATION_ERROR`.
- `McpToolResult.error_code` carries the `McpError` code. Unexpected exceptions return `MCP_TOOL_EXECUTION_ERROR` with a generic message, so internal hosts and SQL never reach the LLM.
- A Node failure, which `InternalToolsClient` returns as `{"error": ...}`, becomes `MCP_UPSTREAM_ERROR`. Before Phase 07 it was reported as a success.
- Codes in `MCP_NO_FALLBACK_ERROR_CODES` (`shared/contracts/tools.py`) are final: security, validation, approval, budget, rate limit, upstream, and timeout. For these codes, neither the coach adapter nor the multi-agent gateway retries the call through the native tools client. The adapter returns `{"error", "errorCode"}`. Native fallback still happens for internal MCP faults such as a missing client or an unexpected exception.

## Tracing and metrics

- In-process calls create a `mcp.server.<tool>` span, and HTTP calls create a `mcp.orchestrator.<tool>` span. Both are exported to LangSmith as tool runs through the Phase 04 observer, with `errorCode` and `attempts` attributes.
- Every call is recorded in `metrics_registry` tool stats.
- Every call logs an `mcp.tool.completed` or `mcp.tool.failed` event with `errorCode`, `attempts`, and `durationMs`.

## Limitations

- Limits, approval tickets, and idempotency records are per process. The Python service has no Redis client, because Phase 02 added Redis to Node only. With several instances, each instance enforces its own budget.
- `persist_workout_plan` is registered only when a durable `WorkoutPlanStoreProtocol` is passed to `create_fitonus_tool_registry` (or `FitOnusMcpServer`). No store is wired yet, because approved plans cannot be saved to `workout_plans` until planner catalog IDs match `exercises`. Until then the tool is not listed, no approval ticket can be created for it, and calls fail. With a store, success is returned only after an approved save that returns a `plan_id`. Writes also stay disabled in the coach paths.
- The stdio and streamable HTTP transports have no authentication layer of their own. Without a bound identity and tools client, their calls fail closed.

## Tests

The Phase 07 tests are in `tests/test_mcp_production.py`. The existing MCP tests are in `tests/test_mcp_*.py` and `tests/test_multi_agent_a2a_and_mcp.py`.
