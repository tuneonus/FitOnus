"""Phase 07: MCP production hardening (lifecycle, authz, limits, retries, errors, tracing, recovery)."""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from conftest import make_token
from onusfit_ai.features.coach.application.multi_agent.budgets import CumulativeBudgetTracker
from onusfit_ai.features.coach.application.multi_agent.mcp_gateway import MultiAgentMcpGateway
from onusfit_ai.features.coach.domain.multi_agent import (
    AgentCapability,
    AgentRole,
    MultiAgentExecutionBudget,
)
from onusfit_ai.features.mcp.application.orchestrator import AgentToolOrchestrator, ApprovalManager
from onusfit_ai.features.mcp.application.registry import McpToolRegistry
from onusfit_ai.features.mcp.application.reliability import (
    McpCallLimiter,
    execute_with_retries,
)
from onusfit_ai.features.mcp.domain import errors as mcp_errors
from onusfit_ai.features.mcp.domain.contracts import McpConfig, McpToolCall, McpToolDefinition
from onusfit_ai.features.mcp.domain.errors import McpRateLimitError, McpUpstreamError
from onusfit_ai.features.mcp.presentation.client.client import FitOnusMcpClient
from onusfit_ai.features.mcp.presentation.server.builder import (
    FitOnusMcpServer,
    get_fitonus_mcp_server,
    reset_fitonus_mcp_server,
)
from onusfit_ai.shared.contracts.tools import MCP_NO_FALLBACK_ERROR_CODES
from onusfit_ai.shared.langsmith.spans import _run_type_for
from onusfit_ai.shared.logging import default_span_recorder, metrics_registry
from onusfit_ai.shared.tools.client import bind_request_tools_client, get_tools_client
from onusfit_ai.shared.tools.mcp import McpClientAdapter

USER = "11111111-1111-1111-1111-111111111111"
OTHER = "22222222-2222-2222-2222-222222222222"
TOOL = "get_weight_trend"


@pytest.fixture(autouse=True)
def _clean_singleton() -> Any:
    reset_fitonus_mcp_server()
    yield
    reset_fitonus_mcp_server()


class FakeToolsClient:
    """Stands in for InternalToolsClient: records calls, replays scripted results."""

    def __init__(self, *results: dict[str, Any]) -> None:
        self.results = list(results) or [{"logs": [], "summary": {"currentWeight": 80.0}}]
        self.calls: list[tuple[str, str]] = []

    async def execute_tool(
        self, name: str, args: dict[str, Any], user_id: str, request_id: str
    ) -> dict[str, Any]:
        self.calls.append((name, user_id))
        return self.results.pop(0) if len(self.results) > 1 else self.results[0]


def _server(handler: Any, **config: Any) -> FitOnusMcpServer:
    registry = McpToolRegistry()
    registry.register_tool(
        McpToolDefinition(name=TOOL, description="test", input_schema={}), handler
    )
    return FitOnusMcpServer(config=McpConfig(**config), registry=registry)


# --- 1. Lifecycle: the shared server never serves placeholder data ---------------------------


async def test_shared_server_fails_closed_without_bound_tools_client() -> None:
    server = get_fitonus_mcp_server()
    res = await server.call_tool_in_process(TOOL, {}, USER, "req-1")
    assert res.is_error is True
    assert res.error_code == "MCP_CONNECTION_ERROR"
    assert "summary" not in res.structured_data  # no fake weight data


async def test_shared_server_uses_request_bound_client_with_verified_user() -> None:
    server = get_fitonus_mcp_server()
    fake = FakeToolsClient()
    with bind_request_tools_client(fake):  # type: ignore[arg-type]
        res = await server.call_tool_in_process(TOOL, {"days": 7}, USER, "req-1")
    assert res.is_error is False
    assert res.structured_data["summary"]["currentWeight"] == 80.0
    assert fake.calls == [(TOOL, USER)]


# --- 2. Upstream failures, safe retries, timeouts --------------------------------------------


async def test_transient_upstream_failure_is_retried_once_for_reads() -> None:
    server = get_fitonus_mcp_server()
    fake = FakeToolsClient(
        {"error": "Tool 'get_weight_trend' failed with status 503"}, {"logs": []}
    )
    with bind_request_tools_client(fake):  # type: ignore[arg-type]
        res = await server.call_tool_in_process(TOOL, {}, USER, "req-retry")
    assert res.is_error is False
    assert len(fake.calls) == 2


async def test_non_transient_upstream_failure_is_typed_and_not_retried() -> None:
    server = get_fitonus_mcp_server()
    fake = FakeToolsClient({"error": "Tool 'get_weight_trend' failed with status 403"})
    with bind_request_tools_client(fake):  # type: ignore[arg-type]
        res = await server.call_tool_in_process(TOOL, {}, USER, "req-403")
    assert res.is_error is True
    assert res.error_code == "MCP_UPSTREAM_ERROR"
    assert len(fake.calls) == 1


async def test_writes_are_never_retried() -> None:
    calls = 0

    async def flaky() -> dict[str, Any]:
        nonlocal calls
        calls += 1
        raise McpUpstreamError("persist_workout_plan", "status 503", retryable=True)

    with pytest.raises(McpUpstreamError):
        await execute_with_retries(
            flaky,
            tool_name="persist_workout_plan",
            timeout_seconds=2.0,
            retry_safe=False,
            max_retries=3,
            backoff_seconds=0.0,
        )
    assert calls == 1


async def test_in_process_call_has_a_deadline() -> None:
    async def hang(_a: dict[str, Any], _u: str, _r: str) -> dict[str, Any]:
        await asyncio.sleep(5)
        return {}

    res = await _server(hang, per_tool_timeout_seconds=0.5).call_tool_in_process(
        TOOL, {}, USER, "req-t"
    )
    assert res.error_code == "MCP_TIMEOUT_ERROR"
    assert res.execution_time_ms < 2000


# --- 3. Output validation and standardized errors --------------------------------------------


async def test_output_must_be_json_and_bounded() -> None:
    async def not_json(_a: dict[str, Any], _u: str, _r: str) -> dict[str, Any]:
        return {"value": object()}

    async def huge(_a: dict[str, Any], _u: str, _r: str) -> dict[str, Any]:
        return {"blob": "x" * 5000}

    bad = await _server(not_json).call_tool_in_process(TOOL, {}, USER, "r")
    big = await _server(huge, max_response_size_bytes=1024).call_tool_in_process(
        TOOL, {}, USER, "r"
    )
    assert bad.error_code == big.error_code == "MCP_SCHEMA_VALIDATION_ERROR"


async def test_unexpected_errors_are_generic_and_coded() -> None:
    async def boom(_a: dict[str, Any], _u: str, _r: str) -> dict[str, Any]:
        raise RuntimeError("connect to 10.0.0.5:5432 failed for db secret_schema")

    res = await _server(boom).call_tool_in_process(TOOL, {}, USER, "r")
    assert res.error_code == "MCP_TOOL_EXECUTION_ERROR"
    assert "10.0.0.5" not in res.content and "secret_schema" not in res.content


async def test_missing_identity_fails_closed_with_security_code() -> None:
    res = await get_fitonus_mcp_server().call_tool_in_process(TOOL, {}, "  ", "r")
    assert res.error_code == "MCP_SECURITY_ERROR"


def test_no_fallback_codes_are_real_domain_codes() -> None:
    # shared.contracts cannot import the feature, so pin the duplicated codes to the domain source.
    source = Path(mcp_errors.__file__).read_text(encoding="utf-8")
    for code in MCP_NO_FALLBACK_ERROR_CODES:
        assert f'"{code}"' in source, code


# --- 4. Rate limiting, concurrency, and user isolation ---------------------------------------


async def test_per_user_rate_limit_isolated_between_users() -> None:
    async def ok(_a: dict[str, Any], _u: str, _r: str) -> dict[str, Any]:
        return {"ok": True}

    server = _server(ok, rate_limit_per_minute=2)
    results = [await server.call_tool_in_process(TOOL, {}, USER, "r") for _ in range(3)]
    assert [r.is_error for r in results] == [False, False, True]
    assert results[2].error_code == "MCP_RATE_LIMITED"
    other = await server.call_tool_in_process(TOOL, {}, OTHER, "r")
    assert other.is_error is False


async def test_per_user_concurrency_ceiling_rejects_instead_of_queueing() -> None:
    release = asyncio.Event()

    async def slow(_a: dict[str, Any], _u: str, _r: str) -> dict[str, Any]:
        await release.wait()
        return {"ok": True}

    server = _server(slow, max_concurrent_calls_per_user=1)
    first = asyncio.create_task(server.call_tool_in_process(TOOL, {}, USER, "r1"))
    await asyncio.sleep(0.05)
    second = await server.call_tool_in_process(TOOL, {}, USER, "r2")
    release.set()
    assert second.error_code == "MCP_RATE_LIMITED"
    assert (await first).is_error is False


def test_limiter_releases_slots_and_windows_slide() -> None:
    now = [0.0]
    limiter = McpCallLimiter(
        rate_per_minute=1, per_user_concurrency=1, total_concurrency=1, clock=lambda: now[0]
    )
    with limiter.slot(USER):
        with pytest.raises(McpRateLimitError):
            limiter.acquire(OTHER)  # global ceiling
    with pytest.raises(McpRateLimitError):
        limiter.acquire(USER)  # rate window still full
    now[0] = 61.0
    with limiter.slot(USER):
        pass


async def test_orchestrator_shares_limits_and_reports_codes() -> None:
    async def ok(_a: dict[str, Any], _u: str, _r: str) -> dict[str, Any]:
        return {"ok": True}

    server = _server(ok, rate_limit_per_minute=1)
    orchestrator = AgentToolOrchestrator(
        registry=server.get_registry(), config=server.config, limiter=server.limiter
    )
    assert (await server.call_tool_in_process(TOOL, {}, USER, "r")).is_error is False
    res = await orchestrator.execute_tool(
        McpToolCall(tool_name=TOOL, arguments={}, user_id=USER, request_id="r")
    )
    assert res.error_code == "MCP_RATE_LIMITED"


def test_approval_tickets_are_bounded() -> None:
    manager = ApprovalManager(max_tickets=3)
    ids = [
        manager.create_ticket("persist_workout_plan", {}, USER, "r", "s").approval_id
        for _ in range(5)
    ]
    assert manager.get_ticket(ids[0]) is None
    assert manager.get_ticket(ids[-1]) is not None


# --- 5. Tracing and metrics ------------------------------------------------------------------


async def test_in_process_calls_are_traced_exported_and_counted() -> None:
    async def boom(_a: dict[str, Any], _u: str, _r: str) -> dict[str, Any]:
        raise McpUpstreamError(TOOL, "Tool 'get_weight_trend' failed with status 400")

    metrics_registry.reset()
    default_span_recorder.clear()
    await _server(boom).call_tool_in_process(TOOL, {}, USER, "req-span")
    spans = [s for s in default_span_recorder.recent_spans() if s.operation == f"mcp.server.{TOOL}"]
    assert spans and spans[-1].status == "error"
    assert spans[-1].attributes["errorCode"] == "MCP_UPSTREAM_ERROR"
    assert spans[-1].attributes["attempts"] == 1
    assert _run_type_for(f"mcp.server.{TOOL}") == "tool"  # exported to LangSmith
    assert metrics_registry.snapshot()["agent"]["tools"][TOOL]["failures"] == 1


# --- 6. Coach adapter and multi-agent gateway recovery ---------------------------------------


async def test_adapter_binds_client_and_does_not_fall_back_on_typed_refusal() -> None:
    server = get_fitonus_mcp_server(config=McpConfig(rate_limit_per_minute=1))
    fake = FakeToolsClient()
    adapter = McpClientAdapter(tools_client=fake, server_instance=server)  # type: ignore[arg-type]
    handler = adapter.create_tool_handler(user_id=USER, request_id="r")
    first = await handler(TOOL, {})
    limited = await handler(TOOL, {})
    assert "summary" in first
    assert limited["errorCode"] == "MCP_RATE_LIMITED"
    assert len(fake.calls) == 1  # no native fallback around the limit


async def test_adapter_falls_back_to_native_on_internal_mcp_failure() -> None:
    async def boom(_a: dict[str, Any], _u: str, _r: str) -> dict[str, Any]:
        raise RuntimeError("bug")

    fake = FakeToolsClient({"source": "native"})
    adapter = McpClientAdapter(tools_client=fake, server_instance=_server(boom))  # type: ignore[arg-type]
    res = await adapter.create_tool_handler(user_id=USER, request_id="r")(TOOL, {})
    assert res == {"source": "native"}


async def test_gateway_honours_typed_no_fallback_codes() -> None:
    native_calls: list[str] = []

    async def limited_mcp(name: str, _args: dict[str, Any]) -> dict[str, Any]:
        return {"error": "MCP tool call rejected", "errorCode": "MCP_RATE_LIMITED"}

    async def native(name: str, _args: dict[str, Any]) -> dict[str, Any]:
        native_calls.append(name)
        return {"source": "native"}

    gateway = MultiAgentMcpGateway(
        budget_tracker=CumulativeBudgetTracker(MultiAgentExecutionBudget(max_tool_calls=5)),
        mcp_handler=limited_mcp,
        native_handler=native,
        discovered_tools=[TOOL],
    )
    res = await gateway.execute_for_agent(
        agent_role=AgentRole.PROGRESS,
        agent_capabilities=[AgentCapability.WEIGHT_ANALYSIS],
        tool_name=TOOL,
        arguments={},
        user_id=USER,
        request_id="r",
    )
    assert "error" in res and native_calls == []


# --- 7. Protocol client connection reliability -----------------------------------------------


class _HangingSession:
    async def initialize(self) -> Any:
        await asyncio.sleep(5)


class _BrokenSession:
    def __init__(self) -> None:
        self.inits = 0

    async def initialize(self) -> Any:
        self.inits += 1

        class _Caps:
            tools = resources = prompts = logging = True

        class _Init:
            capabilities = _Caps()
            protocol_version = "2025-06-18"

        return _Init()

    async def call_tool(self, name: str, arguments: dict[str, Any]) -> Any:
        raise ConnectionResetError("socket closed")


async def test_client_initialize_is_bounded() -> None:
    client = FitOnusMcpClient(
        config=McpConfig(per_tool_timeout_seconds=0.5),
        session=_HangingSession(),  # type: ignore[arg-type]
    )
    with pytest.raises(mcp_errors.McpConnectionError):
        await client.connect()
    assert client.is_connected is False


async def test_client_marks_broken_session_and_renegotiates() -> None:
    session = _BrokenSession()
    client = FitOnusMcpClient(session=session)  # type: ignore[arg-type]
    res = await client.call_tool(TOOL, {})
    assert res.error_code == "MCP_CONNECTION_ERROR"
    assert client.is_connected is False
    await client.call_tool(TOOL, {})
    assert session.inits == 2


# --- 8. HTTP surface: enablement, write scope, prompt errors, request-bound client -------------


def _headers(scope: str = "ai:tools:read", sub: str = USER) -> dict[str, str]:
    return {"Authorization": f"Bearer {make_token(scope=scope, sub=sub)}"}


def test_routes_absent_while_mcp_disabled(client: TestClient, monkeypatch: Any) -> None:
    monkeypatch.delenv("MCP_ENABLED", raising=False)
    monkeypatch.delenv("AI_COACH_MCP_ENABLED", raising=False)
    assert client.get("/internal/v1/mcp/tools", headers=_headers()).status_code == 404


def test_confirm_requires_write_scope_and_bad_prompt_args_are_400(
    client: TestClient, monkeypatch: Any
) -> None:
    monkeypatch.setenv("MCP_ENABLED", "true")
    read_scoped = client.post(
        "/internal/v1/mcp/approval/confirm", json={"approval_id": "x"}, headers=_headers()
    )
    assert read_scoped.status_code == 401
    bad_prompt = client.post(
        "/internal/v1/mcp/prompts/get",
        json={"name": "workout_planning", "arguments": {"unexpected": 1}},
        headers=_headers(),
    )
    assert bad_prompt.status_code == 400


def test_execute_route_uses_request_tools_client_for_token_user(
    client: TestClient, monkeypatch: Any
) -> None:
    monkeypatch.setenv("MCP_ENABLED", "true")
    fake = FakeToolsClient()
    client.app.dependency_overrides[get_tools_client] = lambda: fake  # type: ignore[attr-defined]
    res = client.post(
        "/internal/v1/mcp/tools/execute",
        json={"tool_name": TOOL, "arguments": {}, "user_id": USER, "request_id": "r"},
        headers=_headers(),
    )
    assert res.status_code == 200 and res.json()["is_error"] is False
    assert fake.calls == [(TOOL, USER)]
