"""Phase 08: Gemini function-calling hardening (shared/llm/gemini.py `_ToolLoop`).

Covers only the gaps fixed in Phase 08:
1. Declaration validation for discovered (MCP) tools, nested schemas included.
2. Pydantic argument validation before any handler runs, with fixable error details.
3. Undeclared function names are never executed.
4. Non-dict handler results and handler exceptions never break the function-response turn.
5. The structured-output repair turn runs at most once (no loop until the deadline).
6. Tool calls are bounded by the request deadline; timed-out reads may be retried on fallback.
7. Identical calls are executed once; write tools never run in parallel.
8. Oversized / non-JSON tool results are replaced by an error.
9. MCP discovery produces the same declaration style as the native tools.
10. Per-call and per-loop telemetry (outcome, error code, rounds, tokens).
"""

import asyncio
import logging
from types import SimpleNamespace
from typing import Any

import pytest
from google.genai import errors as genai_errors
from google.genai import types
from pydantic import BaseModel
from tests.test_gemini_tools_loop import FakeMultiTurnSdk, make_mock_turn

from onusfit_ai.shared.contracts.tools import MAX_TOOL_RESULT_BYTES, TOOL_ARG_SCHEMAS
from onusfit_ai.shared.llm.gemini import (
    GeminiClient,
    create_gemini_tools_from_schemas,
    declared_tool_names,
    get_coach_tools,
)
from onusfit_ai.shared.llm.ports import bound_tool_result


def _tools(*names: str) -> list[dict[str, Any]]:
    return [{"function_declarations": [{"name": n} for n in names]}]


def _events(caplog: pytest.LogCaptureFixture, event: str) -> list[dict[str, Any]]:
    return [getattr(r, "fields", {}) for r in caplog.records if getattr(r, "event", None) == event]


async def _run(
    sdk: FakeMultiTurnSdk,
    handler: Any,
    *,
    tools: list[Any] | None = None,
    client: GeminiClient | None = None,
    **kwargs: Any,
) -> Any:
    client = client or GeminiClient(api_key="fake-key", sdk_client=sdk)
    return await client.generate_text(
        "question",
        primary_model="primary",
        fallback_model=kwargs.pop("fallback_model", None),
        deadline_s=kwargs.pop("deadline_s", 10.0),
        tools=tools if tools is not None else get_coach_tools(),
        tool_handler=handler,
        **kwargs,
    )


# --- 1 + 9. Declarations ---------------------------------------------------------------


def test_discovered_declarations_accept_nested_schemas_like_native_tools() -> None:
    class Inner(BaseModel):
        reps: int

    class Outer(BaseModel):
        sets: list[Inner]

    tools = create_gemini_tools_from_schemas(
        [{"name": "log_sets", "description": "d", "input_schema": Outer.model_json_schema()}]
    )
    decl = tools[0].function_declarations[0]
    assert decl.parameters is None
    assert "$defs" in decl.parameters_json_schema
    assert "$schema" not in decl.parameters_json_schema


@pytest.mark.parametrize(
    "defs",
    [
        [{"name": "bad name!", "input_schema": {}}],
        [{"name": "x" * 65, "input_schema": {}}],
        [{"name": "dup", "input_schema": {}}, {"name": "dup", "input_schema": {}}],
        [{"name": "scalar", "input_schema": {"type": "string"}}],
    ],
)
def test_invalid_discovered_declarations_are_rejected_before_any_model_call(
    defs: list[dict[str, Any]],
) -> None:
    with pytest.raises(ValueError):
        create_gemini_tools_from_schemas(defs)


def test_every_registered_tool_schema_converts() -> None:
    tools = create_gemini_tools_from_schemas(
        [
            {"name": n, "description": n, "input_schema": s.model_json_schema()}
            for n, s in TOOL_ARG_SCHEMAS.items()
        ]
    )
    assert declared_tool_names(tools) == frozenset(TOOL_ARG_SCHEMAS)


@pytest.mark.asyncio
async def test_mcp_discovery_hides_write_tools_and_uses_json_schema_declarations() -> None:
    from onusfit_ai.features.mcp.presentation.server.builder import (
        get_fitonus_mcp_server,
        reset_fitonus_mcp_server,
    )
    from onusfit_ai.shared.tools.mcp import McpClientAdapter

    reset_fitonus_mcp_server()
    try:
        adapter = McpClientAdapter(server_instance=get_fitonus_mcp_server())
        tools = await adapter.get_gemini_tools()
    finally:
        reset_fitonus_mcp_server()
    names = declared_tool_names(tools)
    assert "persist_workout_plan" not in names
    assert "get_recent_workouts" in names
    assert all(d.parameters_json_schema for d in tools[0].function_declarations)


# --- 2 + 3. Validation and authorization -------------------------------------------------


@pytest.mark.asyncio
async def test_undeclared_function_is_never_executed() -> None:
    calls: list[str] = []

    async def handler(name: str, args: dict[str, Any]) -> dict[str, Any]:
        calls.append(name)
        return {"ok": True}

    fc = types.FunctionCall(name="get_fitness_profile", args={})  # real tool, not offered
    sdk = FakeMultiTurnSdk({"primary": [make_mock_turn(function_calls=[fc]), make_mock_turn()]})
    result = await _run(sdk, handler, tools=_tools("get_recent_workouts"))

    assert calls == []
    assert result.tool_calls[0].result["errorCode"] == "TOOL_NOT_ALLOWED"


@pytest.mark.asyncio
async def test_invalid_arguments_are_rejected_with_fixable_details_and_no_execution() -> None:
    calls: list[dict[str, Any]] = []

    async def handler(name: str, args: dict[str, Any]) -> dict[str, Any]:
        calls.append(args)
        return {"ok": True}

    bad = types.FunctionCall(name="get_recent_workouts", args={"days": 500, "userId": "victim"})
    good = types.FunctionCall(name="get_recent_workouts", args={"days": 14})
    sdk = FakeMultiTurnSdk(
        {
            "primary": [
                make_mock_turn(function_calls=[bad]),
                make_mock_turn(function_calls=[good]),
                make_mock_turn(text="done"),
            ]
        }
    )
    result = await _run(sdk, handler)

    assert calls == [{"days": 14}]
    rejected = result.tool_calls[0].result
    assert rejected["errorCode"] == "TOOL_INVALID_ARGUMENTS"
    assert "days" in rejected["error"] and "userId" in rejected["error"]
    assert "victim" not in rejected["error"] and "500" not in rejected["error"]
    assert result.text == "done"


# --- 4. Error handling --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_non_dict_and_raising_handlers_never_break_the_turn() -> None:
    async def handler(name: str, args: dict[str, Any]) -> Any:
        if name == "get_weight_trend":
            raise RuntimeError("connect to http://10.0.0.5:5432 failed")
        return [{"id": "w1"}]

    fcs = [
        types.FunctionCall(name="get_recent_workouts", args={}),
        types.FunctionCall(name="get_weight_trend", args={}),
    ]
    sdk = FakeMultiTurnSdk({"primary": [make_mock_turn(function_calls=fcs), make_mock_turn()]})
    result = await _run(sdk, handler)

    assert result.tool_calls[0].result == {"result": [{"id": "w1"}]}
    assert "10.0.0.5" not in str(result.tool_calls[1].result)
    sent = sdk.calls[1]["contents"][2].parts
    assert [p.function_response.name for p in sent] == ["get_recent_workouts", "get_weight_trend"]


# --- 5. Termination ----------------------------------------------------------------------


class _Reply(BaseModel):
    summary: str


@pytest.mark.asyncio
async def test_structured_output_repair_runs_at_most_once() -> None:
    async def handler(name: str, args: dict[str, Any]) -> dict[str, Any]:
        return {"ok": True}

    fc = types.FunctionCall(name="get_recent_workouts", args={})
    sdk = FakeMultiTurnSdk(
        {
            "primary": [
                make_mock_turn(function_calls=[fc]),
                make_mock_turn(text="not json"),  # tools on: schema could not be applied
                make_mock_turn(text="still not json"),  # repair turn with the schema
                make_mock_turn(text="never requested"),
            ]
        }
    )
    result = await _run(sdk, handler, schema=_Reply)

    assert len(sdk.calls) == 3
    assert result.parsed is None
    assert result.text == "still not json"


# --- 6. Timeouts and safe retry -----------------------------------------------------------


@pytest.mark.asyncio
async def test_tool_call_is_bounded_by_the_deadline_and_retried_on_fallback() -> None:
    attempts = 0

    async def handler(name: str, args: dict[str, Any]) -> dict[str, Any]:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            await asyncio.sleep(5)
        return {"workouts": 3}

    fc = types.FunctionCall(name="get_recent_workouts", args={"days": 7})
    overloaded = genai_errors.ServerError(
        503, {"error": {"code": 503, "message": "busy", "status": "UNAVAILABLE"}}
    )
    sdk = FakeMultiTurnSdk(
        {
            "primary": [make_mock_turn(function_calls=[fc]), overloaded],
            "fallback": [make_mock_turn(function_calls=[fc]), make_mock_turn(text="ok")],
        }
    )
    client = GeminiClient(api_key="fake-key", sdk_client=sdk, attempt_timeout_s=0.2)
    result = await _run(sdk, handler, client=client, fallback_model="fallback")

    first_turn_response = sdk.calls[1]["contents"][2].parts[0].function_response.response
    assert first_turn_response["errorCode"] == "TOOL_TIMEOUT"
    assert attempts == 2  # the timed-out read was not cached
    assert result.tool_calls[0].result == {"workouts": 3}


# --- 7. De-duplication and safe parallelism ------------------------------------------------


@pytest.mark.asyncio
async def test_identical_calls_in_one_round_execute_once() -> None:
    executions = 0

    async def handler(name: str, args: dict[str, Any]) -> dict[str, Any]:
        nonlocal executions
        executions += 1
        await asyncio.sleep(0.01)
        return {"workouts": 3}

    fcs = [
        types.FunctionCall(name="get_recent_workouts", args={}),
        types.FunctionCall(name="get_recent_workouts", args={"days": 7}),  # same after defaults
    ]
    sdk = FakeMultiTurnSdk({"primary": [make_mock_turn(function_calls=fcs), make_mock_turn()]})
    result = await _run(sdk, handler)

    assert executions == 1
    assert [c.result for c in result.tool_calls] == [{"workouts": 3}, {"workouts": 3}]


@pytest.mark.asyncio
async def test_write_tools_run_one_at_a_time_after_reads() -> None:
    active = 0
    peak_writes = 0
    order: list[str] = []

    async def handler(name: str, args: dict[str, Any]) -> dict[str, Any]:
        nonlocal active, peak_writes
        order.append(f"{name}:start")
        if name == "persist_workout_plan":
            active += 1
            peak_writes = max(peak_writes, active)
        await asyncio.sleep(0.01)
        if name == "persist_workout_plan":
            active -= 1
        return {"ok": name}

    plan = {"days": []}
    fcs = [
        types.FunctionCall(name="persist_workout_plan", args={"plan": plan, "name": "A"}),
        types.FunctionCall(name="persist_workout_plan", args={"plan": plan, "name": "B"}),
        types.FunctionCall(name="get_recent_workouts", args={}),
    ]
    sdk = FakeMultiTurnSdk({"primary": [make_mock_turn(function_calls=fcs), make_mock_turn()]})
    result = await _run(sdk, handler, tools=_tools("persist_workout_plan", "get_recent_workouts"))

    assert peak_writes == 1
    assert order[0] == "get_recent_workouts:start"
    assert [c.tool_name for c in result.tool_calls] == [
        "persist_workout_plan",
        "persist_workout_plan",
        "get_recent_workouts",
    ]


# --- 8. Result validation and size limits ---------------------------------------------------


def test_bound_tool_result_limits_size_and_rejects_non_json() -> None:
    assert bound_tool_result("t", {"a": 1}, max_bytes=100) == {"a": 1}
    assert bound_tool_result("t", "text", max_bytes=100) == {"result": "text"}
    assert bound_tool_result("t", {"x": "y" * 200}, max_bytes=100)["errorCode"] == (
        "TOOL_RESULT_TOO_LARGE"
    )
    assert bound_tool_result("t", {"x": float("nan")}, max_bytes=100)["errorCode"] == (
        "TOOL_INVALID_RESULT"
    )
    from datetime import date

    assert bound_tool_result("t", {"d": date(2026, 1, 2)}, max_bytes=100) == {"d": "2026-01-02"}


@pytest.mark.asyncio
async def test_oversized_tool_result_never_reaches_the_model() -> None:
    async def handler(name: str, args: dict[str, Any]) -> dict[str, Any]:
        return {"rows": "x" * (MAX_TOOL_RESULT_BYTES + 1)}

    fc = types.FunctionCall(name="get_recent_workouts", args={})
    sdk = FakeMultiTurnSdk({"primary": [make_mock_turn(function_calls=[fc]), make_mock_turn()]})
    await _run(sdk, handler)

    sent = sdk.calls[1]["contents"][2].parts[0].function_response.response
    assert sent["errorCode"] == "TOOL_RESULT_TOO_LARGE"


# --- 10. Telemetry -------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_tool_calls_and_loop_summary_are_logged(caplog: pytest.LogCaptureFixture) -> None:
    async def handler(name: str, args: dict[str, Any]) -> dict[str, Any]:
        return {"ok": True}

    fcs = [
        types.FunctionCall(name="get_recent_workouts", args={}),
        types.FunctionCall(name="unknown_tool", args={}),
    ]
    sdk = FakeMultiTurnSdk(
        {"primary": [make_mock_turn(function_calls=fcs), make_mock_turn(total_tokens=30)]}
    )
    with caplog.at_level(logging.INFO, logger="onusfit_ai.llm"):
        await _run(sdk, handler)

    calls = _events(caplog, "ai.tool.call")
    assert {(c["tool"], c["outcome"]) for c in calls} == {
        ("get_recent_workouts", "ok"),
        ("unknown_tool", "rejected"),
    }
    assert next(c for c in calls if c["outcome"] == "rejected")["errorCode"] == "TOOL_NOT_ALLOWED"
    (summary,) = _events(caplog, "ai.tool_loop.completed")
    assert summary["toolRounds"] == 1
    assert summary["toolCalls"] == 2
    assert summary["toolFailures"] == 1
    assert summary["termination"] == "model_answered"
    assert summary["totalTokens"] == 100


# --- Streaming: same executor, complete model turn ---------------------------------------


class _StreamSdk:
    def __init__(self, turns: list[list[Any]]) -> None:
        self.turns = turns
        self.contents: list[Any] = []

        async def _stream(*, model: str, contents: Any, config: Any) -> Any:
            self.contents.append(list(contents) if isinstance(contents, list) else contents)
            chunks = self.turns.pop(0)

            async def _gen() -> Any:
                for c in chunks:
                    yield c

            return _gen()

        self.aio = SimpleNamespace(models=SimpleNamespace(generate_content_stream=_stream))


def _chunk(*parts: types.Part, text: str = "") -> SimpleNamespace:
    calls = [p.function_call for p in parts if p.function_call]
    return SimpleNamespace(
        candidates=[
            SimpleNamespace(
                content=types.Content(role="model", parts=list(parts)), finish_reason=None
            )
        ],
        function_calls=calls,
        text=text,
        usage_metadata=None,
    )


@pytest.mark.asyncio
async def test_streaming_rejects_undeclared_tools_and_keeps_every_streamed_part() -> None:
    executed: list[str] = []

    async def handler(name: str, args: dict[str, Any]) -> dict[str, Any]:
        executed.append(name)
        return {"ok": True}

    thought = types.Part(text="thinking", thought=True)
    allowed = types.Part(function_call=types.FunctionCall(name="get_recent_workouts", args={}))
    hidden = types.Part(function_call=types.FunctionCall(name="get_fitness_profile", args={}))
    sdk = _StreamSdk(
        [
            [_chunk(thought), _chunk(allowed), _chunk(hidden)],
            [_chunk(types.Part(text="Answer"), text="Answer")],
        ]
    )
    client = GeminiClient(api_key="fake-key", sdk_client=sdk)
    final = None
    async for chunk in client.generate_text_stream(
        "q",
        primary_model="primary",
        fallback_model=None,
        deadline_s=10.0,
        tools=get_coach_tools(),
        tool_handler=handler,
    ):
        if chunk.is_final:
            final = chunk

    assert executed == ["get_recent_workouts"]
    assert final is not None
    assert final.tool_calls[1].result["errorCode"] == "TOOL_NOT_ALLOWED"
    model_turn = sdk.contents[1][1]
    assert model_turn.role == "model"
    assert len(model_turn.parts) == 3  # thought + both function calls, not the first chunk only
