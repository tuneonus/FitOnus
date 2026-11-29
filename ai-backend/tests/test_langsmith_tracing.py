"""LangSmith tracing end to end, with no network and no LangSmith account.

A recording HTTP session stands in for LangSmith. What would leave the process is checked twice:
  * as run dicts after redaction (names, nesting, metadata, token usage): via the SDK's public
    `process_buffered_run_ops` hook, which sees each run exactly as it will be serialized;
  * as the raw bytes of every HTTP body the client sent (privacy: no member data, no user id, no
    embedding values, no API key).
The app is the real one (real dependencies, real GeminiClient); only the Gemini SDK is faked.
"""

import asyncio
import copy
import time
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import contextmanager
from dataclasses import replace
from types import SimpleNamespace
from typing import Any

import httpx
import langsmith.client
import langsmith.run_trees
import pytest
import requests
from fastapi.testclient import TestClient
from google.genai import errors as genai_errors

from conftest import load_request, make_token
from onusfit_ai.main import create_app
from onusfit_ai.shared.config.config import get_settings
from onusfit_ai.shared.config.langsmith import LangSmithSettings
from onusfit_ai.shared.langsmith.llm import TracedTextGenerator, trace_gemini_sdk
from onusfit_ai.shared.langsmith.runtime import (
    LangSmithRuntime,
    RedactingLangSmithClient,
    TracingHealth,
    end_run,
    get_langsmith_runtime,
    is_sampled,
    run_context,
    start_root_run,
)
from onusfit_ai.shared.langsmith.setup import setup_langsmith, shutdown_langsmith
from onusfit_ai.shared.llm import dependencies
from onusfit_ai.shared.llm.errors import ModelCooldown
from onusfit_ai.shared.llm.gemini import GeminiClient
from onusfit_ai.shared.llm.ports import LlmServiceError
from onusfit_ai.shared.logging.tracing import start_async_span
from onusfit_ai.shared.tools import InternalToolsClient, get_tools_client

# Fake and low-entropy on purpose: not a real key format, so secret scanners stay quiet.
API_KEY = "lsv2_pt_" + "0" * 40
USER_ID = "11111111-1111-1111-1111-111111111111"  # `sub` of conftest.make_token
PRIMARY = "gemini-3.5-flash-lite"
FALLBACK = "gemini-3.1-flash-lite"
COACH_REPLY = '{"text":"Hello!","followUps":["Next?"],"sources":["Profile"],"medicalNote":false}'
# Strings from tests/fixtures/coach_chat/full.request.json: message, profile, memories.
MEMBER_DATA = (
    "Innaiku leg workout panna mudiyuma",
    "Arun",
    "Mild left knee pain",
    "Vegetarian, no eggs",
    "Fat loss",
)
SETTINGS = LangSmithSettings(
    enabled=True,
    api_key=API_KEY,
    endpoint="https://langsmith.test",
    project="onusfit-ai-test",
    sample_rate=1.0,
    capture_content=False,
    environment="test",
)


# --- a LangSmith that records instead of sending --------------------------------------------------


class RecordingSession(requests.Session):
    """Stands in for LangSmith's HTTP API. Optionally slow or unreachable."""

    def __init__(self, *, fail: bool = False, delay_s: float = 0.0) -> None:
        super().__init__()
        self.fail = fail
        self.delay_s = delay_s
        self.bodies: list[bytes] = []
        self.calls = 0

    def request(self, method: str | bytes, url: str | bytes, *args: Any, **kwargs: Any) -> Any:
        self.calls += 1
        if self.delay_s:
            time.sleep(self.delay_s)
        if self.fail:
            raise requests.ConnectionError("LangSmith unreachable")
        data = kwargs.get("data")
        self.bodies.append(data if isinstance(data, bytes) else str(data or "").encode())
        response = requests.Response()
        response.status_code = 200
        response._content = b"{}"
        response.url = str(url)
        return response


class Recorder:
    def __init__(self, session: RecordingSession) -> None:
        self.session = session
        self.ops: list[dict[str, Any]] = []
        self.runtime: LangSmithRuntime | None = None

    def client_factory(self, settings: LangSmithSettings, health: TracingHealth) -> Any:
        def capture(batch: Any) -> Any:
            self.ops.extend(copy.deepcopy(dict(op)) for op in batch)
            return batch

        return RedactingLangSmithClient(
            capture_content=settings.capture_content,
            api_key=API_KEY,
            api_url="https://langsmith.test",
            session=self.session,
            info={"version": "0.0"},  # skip the /info request
            process_buffered_run_ops=capture,
            run_ops_buffer_size=1,
            tracing_error_callback=lambda exc: health.record("export", exc),
        )

    def flush(self) -> None:
        assert self.runtime is not None
        self.runtime.client.flush(timeout=5)

    def runs(self) -> list[dict[str, Any]]:
        """Each run once (its post and patch merged), in creation order."""
        self.flush()
        merged: dict[str, dict[str, Any]] = {}
        for op in self.ops:
            current = merged.setdefault(str(op["id"]), {})
            current.update({k: v for k, v in op.items() if v is not None})
        return list(merged.values())

    def named(self, name: str) -> list[dict[str, Any]]:
        return [run for run in self.runs() if run["name"] == name]

    def one(self, name: str) -> dict[str, Any]:
        found = self.named(name)
        assert len(found) == 1, [run["name"] for run in self.runs()]
        return found[0]

    def raw(self) -> bytes:
        self.flush()
        return b"".join(self.session.bodies)


def metadata(run: dict[str, Any]) -> dict[str, Any]:
    return dict((run.get("extra") or {}).get("metadata") or {})


@pytest.fixture
def tracing() -> Iterator[Callable[..., Recorder]]:
    """Turn LangSmith on with a recording client: `tracing()` or `tracing(sample_rate=0.0, ...)`."""

    def start(session: RecordingSession | None = None, **overrides: Any) -> Recorder:
        recorder = Recorder(session or RecordingSession())
        dependencies._shared.clear()
        recorder.runtime = setup_langsmith(
            replace(SETTINGS, **overrides), client_factory=recorder.client_factory
        )
        return recorder

    yield start
    asyncio.run(shutdown_langsmith(timeout_s=2))
    dependencies._shared.clear()


# --- a fake Gemini SDK ------------------------------------------------------------------------------


def gemini_response(text: str = COACH_REPLY, *, function_calls: list[Any] | None = None) -> Any:
    part = SimpleNamespace(text=text, thought=False, function_call=None, inline_data=None)
    candidate = SimpleNamespace(
        content=SimpleNamespace(role="model", parts=[part]),
        finish_reason=SimpleNamespace(name="STOP"),
    )
    meta = SimpleNamespace(
        prompt_token_count=120,
        candidates_token_count=30,
        cached_content_token_count=20,
        thoughts_token_count=10,
        total_token_count=160,
    )
    return SimpleNamespace(
        text=text, candidates=[candidate], usage_metadata=meta, function_calls=function_calls
    )


def stream_chunk(text: str, *, final: bool = False) -> Any:
    part = SimpleNamespace(text=text, thought=False, function_call=None)
    candidate = SimpleNamespace(
        content=SimpleNamespace(role="model", parts=[part]),
        finish_reason="STOP" if final else None,
    )
    meta = SimpleNamespace(
        prompt_token_count=40,
        candidates_token_count=6,
        cached_content_token_count=0,
        thoughts_token_count=0,
        total_token_count=46,
    )
    return SimpleNamespace(candidates=[candidate], usage_metadata=meta if final else None)


def rate_limited() -> genai_errors.ClientError:
    return genai_errors.ClientError(
        429, {"error": {"code": 429, "message": "slow down", "status": "RESOURCE_EXHAUSTED"}}
    )


class FakeModels:
    def __init__(self, plan: dict[str, Any]) -> None:
        self.plan = plan
        self.calls: list[str] = []

    async def generate_content(self, *, model: str, contents: Any, config: Any = None) -> Any:
        self.calls.append(model)
        outcome = self.plan[model]
        if isinstance(outcome, list):  # one answer per call, in order
            outcome = outcome.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome

    async def generate_content_stream(
        self, *, model: str, contents: Any, config: Any = None
    ) -> AsyncIterator[Any]:
        self.calls.append(model)

        async def chunks() -> AsyncIterator[Any]:
            for chunk in self.plan[model]:
                yield chunk

        return chunks()

    async def embed_content(self, *, model: str, contents: Any, config: Any = None) -> Any:
        self.calls.append(model)
        values = [0.123456789] + [0.0] * 767
        return SimpleNamespace(
            embeddings=[
                SimpleNamespace(values=values, statistics=SimpleNamespace(token_count=9))
                for _ in contents
            ]
        )


class FakeSdk:
    def __init__(self, plan: dict[str, Any] | None = None) -> None:
        self.models = FakeModels(plan or {PRIMARY: gemini_response()})
        self.aio = SimpleNamespace(models=self.models)


# What the fake Node tool API answers: member data that must never reach LangSmith.
TOOL_REPLY = {"data": {"workouts": [{"name": "Leg Day", "notes": "Mild left knee pain"}]}}


def node_tools() -> InternalToolsClient:
    """The real tools client (and its real `tools.http.*` spans) over an in-memory Node API."""
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=TOOL_REPLY))
    return InternalToolsClient(
        "http://node.test",
        "test-secret-test-secret-test-secret-123",
        http_client=httpx.AsyncClient(transport=transport),
    )


@pytest.fixture
def app_with_sdk(monkeypatch: pytest.MonkeyPatch) -> Callable[..., TestClient]:
    """The real app and dependencies; `google.genai.Client(...)` returns the fake SDK."""

    def build(sdk: FakeSdk) -> TestClient:
        monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
        monkeypatch.setattr(dependencies.genai, "Client", lambda api_key: sdk)
        dependencies._shared.clear()
        app = create_app()
        app.dependency_overrides[get_tools_client] = node_tools
        return TestClient(app)  # no `with`: the lifespan would re-read the LangSmith env

    return build


def chat(client: TestClient, body: dict[str, Any] | None = None) -> Any:
    return client.post(
        "/internal/v1/ai/coach/chat",
        json=body or load_request("full"),
        headers={
            "Authorization": f"Bearer {make_token()}",
            "X-Correlation-Id": "corr-langsmith-0001",
            "X-Request-Id": "req-langsmith-0001",
        },
    )


@contextmanager
def traced_request(runtime: LangSmithRuntime | None, name: str = "coach_chat") -> Iterator[Any]:
    """What the middleware does for a sampled request, for tests below the HTTP layer."""
    assert runtime is not None
    root = start_root_run(runtime, name, inputs={"path": "/test"}, metadata={}, tags=[])
    with run_context(parent=root, enabled=True, runtime=runtime):
        yield root
    end_run(root, outputs={"httpStatus": 200})


def assert_no_member_data(raw: bytes) -> None:
    for text in (*MEMBER_DATA, USER_ID, API_KEY):
        assert text.encode() not in raw, text


# --- sampling ---------------------------------------------------------------------------------------


def test_sampling_is_all_or_nothing_at_the_bounds_and_deterministic_per_request() -> None:
    assert is_sampled(1.0, "any") and is_sampled(1.0, None)
    assert not is_sampled(0.0, "any") and not is_sampled(0.0, None)
    decisions = {is_sampled(0.5, "corr-123") for _ in range(20)}
    assert len(decisions) == 1  # the same correlation id always gets the same answer


def test_sampling_rate_is_respected_across_requests() -> None:
    sampled = sum(is_sampled(0.1, f"corr-{i}") for i in range(20_000))
    assert 1_700 < sampled < 2_300  # 10 % +- 1.5 points


# --- one trace per AI request -----------------------------------------------------------------------


def test_coach_chat_trace_has_request_generation_and_provider_runs(
    tracing: Callable[..., Recorder], app_with_sdk: Callable[..., TestClient]
) -> None:
    recorder = tracing()
    sdk = FakeSdk()

    response = chat(app_with_sdk(sdk))

    assert response.status_code == 200, response.text
    root = recorder.one("coach_chat")
    generation = recorder.one("gemini.generate_text")
    attempt = recorder.one("gemini.generate_content")
    assert root.get("parent_run_id") is None
    assert generation["parent_run_id"] == root["id"]
    assert attempt["parent_run_id"] == generation["id"]
    assert {r["trace_id"] for r in recorder.runs()} == {root["id"]}
    assert root["session_name"] == "onusfit-ai-test"

    # The root joins the trace to the logs, and holds no member data.
    root_meta = metadata(root)
    assert root_meta["correlationId"] == "corr-langsmith-0001"
    assert root_meta["aiRequestId"] == "req-langsmith-0001"
    assert root_meta["feature"] == "coach_chat"
    assert root_meta["sampleRate"] == 1.0
    assert root["outputs"] == {"httpStatus": 200}
    assert "error" not in root

    # The provider run carries what LangSmith needs for latency, tokens and cost.
    assert attempt["run_type"] == "llm"
    assert metadata(attempt)["ls_model_name"] == PRIMARY
    assert metadata(attempt)["ls_provider"] == "google_genai"
    assert attempt["outputs"]["usage_metadata"] == {
        "input_tokens": 120,
        "output_tokens": 40,  # candidates + thinking tokens
        "total_tokens": 160,
        "input_token_details": {"cache_read": 20},
        "output_token_details": {"reasoning": 10},
    }
    assert attempt["outputs"]["finishReason"] == "STOP"
    assert generation["outputs"]["modelUsed"] == PRIMARY
    assert generation["outputs"]["fallbackUsed"] is False
    assert generation["inputs"]["primaryModel"] == PRIMARY
    assert generation["inputs"]["promptChars"] > 0

    # Prompt and reply are described, never sent.
    assert attempt["inputs"]["textChars"] > 0
    assert "text" not in attempt["inputs"]
    assert_no_member_data(recorder.raw())


def test_fallback_shows_the_failed_attempt_and_the_one_that_answered(
    tracing: Callable[..., Recorder], app_with_sdk: Callable[..., TestClient]
) -> None:
    recorder = tracing()
    sdk = FakeSdk({PRIMARY: rate_limited(), FALLBACK: gemini_response()})

    assert chat(app_with_sdk(sdk)).status_code == 200
    assert sdk.models.calls == [PRIMARY, FALLBACK]

    failed, answered = recorder.named("gemini.generate_content")
    assert metadata(failed)["ls_model_name"] == PRIMARY
    assert failed["error"] == "ClientError"  # class only, never the provider's message
    assert metadata(failed)["errorCategory"] == "gemini_rate_limited"
    assert metadata(answered)["ls_model_name"] == FALLBACK
    assert "error" not in answered
    generation = recorder.one("gemini.generate_text")
    assert generation["outputs"]["modelUsed"] == FALLBACK
    assert generation["outputs"]["fallbackUsed"] is True
    assert b"slow down" not in recorder.raw()


def test_function_calling_traces_each_turn_and_the_tool_between_them(
    tracing: Callable[..., Recorder],
    app_with_sdk: Callable[..., TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AI_COACH_CHAT_TOOLS", "true")
    recorder = tracing()
    call = SimpleNamespace(name="get_recent_workouts", args={"days": 7})
    asks_for_tool = gemini_response("", function_calls=[call])
    asks_for_tool.candidates[0].content.parts = [SimpleNamespace(function_call=call, text=None)]
    sdk = FakeSdk({PRIMARY: [asks_for_tool, gemini_response()]})

    assert chat(app_with_sdk(sdk)).status_code == 200

    generation = recorder.one("gemini.generate_text")
    first, second = recorder.named("gemini.generate_content")
    tool = recorder.one("tools.http.get_recent_workouts")
    assert {first["parent_run_id"], second["parent_run_id"], tool["parent_run_id"]} == {
        generation["id"]
    }
    assert first["outputs"]["functionCalls"] == ["get_recent_workouts"]  # name only, no args
    assert second["inputs"]["functionResponses"] == 1
    assert tool["run_type"] == "tool"
    assert tool["outputs"]["httpStatus"] == 200
    assert generation["outputs"]["toolNames"] == ["get_recent_workouts"]
    raw = recorder.raw()
    assert b"Leg Day" not in raw  # the tool's answer reached Gemini, never LangSmith
    assert_no_member_data(raw)


async def test_both_models_cooling_down_is_traced_without_a_provider_run(
    tracing: Callable[..., Recorder],
) -> None:
    recorder = tracing()
    cooldown = ModelCooldown(time.monotonic)
    cooldown.record_failure(PRIMARY, 30)
    cooldown.record_failure(FALLBACK, 30)
    llm = TracedTextGenerator(
        GeminiClient("k", sdk_client=trace_gemini_sdk(FakeSdk()), cooldown=cooldown)
    )

    with traced_request(recorder.runtime), pytest.raises(LlmServiceError):
        await llm.generate_text("hi", primary_model=PRIMARY, fallback_model=FALLBACK, deadline_s=10)

    generation = recorder.one("gemini.generate_text")
    assert generation["error"] == "LlmServiceError:AI_UNAVAILABLE"
    assert metadata(generation)["errorCode"] == "AI_UNAVAILABLE"
    assert metadata(generation)["dispatched"] is False
    assert recorder.named("gemini.generate_content") == []  # nothing reached Gemini


def test_langgraph_runs_nest_under_the_request_with_state_redacted(
    tracing: Callable[..., Recorder],
    app_with_sdk: Callable[..., TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("COACH_AGENT_ENABLED", "true")
    monkeypatch.setenv("AI_COACH_CHAT_TOOLS", "true")  # the agent runs only with a tool handler
    recorder = tracing()

    assert chat(app_with_sdk(FakeSdk())).status_code == 200

    runs = recorder.runs()
    root = recorder.one("coach_chat")
    graph_runs = [r for r in runs if metadata(r).get("ls_integration") == "langgraph"]
    assert graph_runs, [r["name"] for r in runs]
    assert {r["trace_id"] for r in runs} == {root["id"]}
    nodes = [r for r in graph_runs if "langgraph_node" in metadata(r)]
    assert nodes
    for run in graph_runs:
        # LangGraph copies `configurable` into metadata; only allow-listed keys survive.
        assert set(metadata(run)) <= {
            *(k for k in metadata(run) if k.startswith(("ls_", "langgraph_"))),
            "thread_id",
            "correlationId",
            "aiRequestId",
            "traceId",
            "feature",
            "environment",
            "service",
            "sampleRate",
            "usage_metadata",
            "revision_id",
        }
        for value in (run.get("inputs") or {}).values():
            assert isinstance(value, str | int | float | bool | list | dict | type(None))
    assert_no_member_data(recorder.raw())


async def test_streaming_records_chunks_first_chunk_latency_and_usage(
    tracing: Callable[..., Recorder],
) -> None:
    recorder = tracing()
    plan = {PRIMARY: [stream_chunk("Keep "), stream_chunk("going!", final=True)]}
    traced = TracedTextGenerator(GeminiClient("k", sdk_client=trace_gemini_sdk(FakeSdk(plan))))
    plain = GeminiClient("k", sdk_client=FakeSdk(plan))

    async def collect(llm: Any) -> list[Any]:
        return [
            chunk
            async for chunk in llm.generate_text_stream(
                "hi", primary_model=PRIMARY, fallback_model=None, deadline_s=10
            )
        ]

    with traced_request(recorder.runtime):
        traced_chunks = await collect(traced)
    plain_chunks = await collect(plain)

    # Tracing changes nothing the caller sees.
    assert [c.text_delta for c in traced_chunks] == [c.text_delta for c in plain_chunks]
    assert traced_chunks[-1].usage == plain_chunks[-1].usage or (
        traced_chunks[-1].usage is not None
        and traced_chunks[-1].usage.total_tokens == plain_chunks[-1].usage.total_tokens
    )
    provider = recorder.one("gemini.generate_content_stream")
    assert provider["run_type"] == "llm"
    assert provider["outputs"]["chunkCount"] == 2
    assert provider["outputs"]["firstChunkMs"] is not None
    assert provider["outputs"]["usage_metadata"]["total_tokens"] == 46
    generation = recorder.one("gemini.generate_text_stream")
    assert provider["parent_run_id"] == generation["id"]
    assert generation["outputs"]["modelUsed"] == PRIMARY
    assert b"Keep " not in recorder.raw() and b"going!" not in recorder.raw()


def test_sse_endpoint_streams_unchanged_and_traces_the_stream(
    tracing: Callable[..., Recorder],
    app_with_sdk: Callable[..., TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AI_COACH_STREAMING_ENABLED", "true")
    recorder = tracing()
    chunks = [
        stream_chunk("Keep up "),
        stream_chunk("the strong "),
        stream_chunk("training!", final=True),
    ]
    client = app_with_sdk(FakeSdk({PRIMARY: chunks}))

    response = client.post(
        "/internal/v1/ai/coach/chat/stream",
        json=load_request("full"),
        headers={"Authorization": f"Bearer {make_token()}", "X-Correlation-Id": "corr-sse-00001"},
    )

    assert response.status_code == 200
    assert "Keep up " in response.text and "training!" in response.text  # the member gets it all
    root = recorder.one("coach_chat")
    assert root["inputs"]["path"] == "/internal/v1/ai/coach/chat/stream"
    assert root["outputs"] == {"httpStatus": 200}
    generation = recorder.one("gemini.generate_text_stream")
    provider = recorder.one("gemini.generate_content_stream")
    assert provider["parent_run_id"] == generation["id"]
    assert provider["outputs"]["chunkCount"] == 3
    assert {r["trace_id"] for r in recorder.runs()} == {root["id"]}
    raw = recorder.raw()
    assert b"Keep up" not in raw and b"strong" not in raw
    assert_no_member_data(raw)


async def test_a_stream_closed_early_still_ends_its_runs(
    tracing: Callable[..., Recorder],
) -> None:
    recorder = tracing()
    plan = {PRIMARY: [stream_chunk("a"), stream_chunk("b"), stream_chunk("c", final=True)]}
    llm = TracedTextGenerator(GeminiClient("k", sdk_client=trace_gemini_sdk(FakeSdk(plan))))

    with traced_request(recorder.runtime):
        stream = llm.generate_text_stream(
            "hi", primary_model=PRIMARY, fallback_model=None, deadline_s=10
        )
        async for _ in stream:
            break
        await stream.aclose()  # type: ignore[attr-defined]

    generation = recorder.one("gemini.generate_text_stream")
    assert generation["error"] == "stream_closed_by_consumer"
    assert "end_time" in recorder.one("gemini.generate_content_stream")


def test_embedding_runs_never_carry_vectors(
    tracing: Callable[..., Recorder], app_with_sdk: Callable[..., TestClient]
) -> None:
    recorder = tracing()
    client = app_with_sdk(FakeSdk())

    response = client.post(
        "/internal/v1/ai/embed",
        headers={"Authorization": f"Bearer {make_token(scope='ai:embed')}"},
        json={
            "texts": ["knee pain after squats", "protein for vegetarians"],
            "model": "gemini-embedding-001",
            "dimensions": 768,
            "taskType": "RETRIEVAL_QUERY",
        },
    )

    assert response.status_code == 200, response.text
    run = recorder.one("gemini.embed_content")
    assert run["run_type"] == "embedding"
    assert run["parent_run_id"] == recorder.one("knowledge_embed")["id"]
    assert run["inputs"]["inputCount"] == 2
    assert run["inputs"]["taskType"] == "RETRIEVAL_QUERY"
    assert run["outputs"] == {"embeddingCount": 2, "dimensions": 768, "inputTokens": 18}
    raw = recorder.raw()
    assert b"0.123456789" not in raw
    assert b"knee pain" not in raw


# --- tool, retriever and agent runs from the in-house spans ------------------------------------------


async def test_tool_spans_become_tool_runs_and_nest_what_runs_inside_them(
    tracing: Callable[..., Recorder],
) -> None:
    recorder = tracing()
    sdk = trace_gemini_sdk(FakeSdk())

    with traced_request(recorder.runtime) as root:
        async with start_async_span(
            "tools.http.get_recent_workouts",
            attributes={"tool": "get_recent_workouts", "endpoint": "/internal/v1/tools/x"},
        ) as span:
            span.set_attribute("httpStatus", 200)
            await sdk.aio.models.generate_content(model=PRIMARY, contents="x", config=None)
        async with start_async_span(
            "tools.http.retrieve_fitness_knowledge", attributes={"tool": "x"}
        ):
            pass
        async with start_async_span("agent.tool.get_recent_workouts"):
            pass  # recorded after the fact by domain telemetry: not a real tool run

    tool = recorder.one("tools.http.get_recent_workouts")
    assert tool["run_type"] == "tool"
    assert tool["parent_run_id"] == root.id
    assert tool["outputs"] == {
        "status": "ok",
        "tool": "get_recent_workouts",
        "endpoint": "/internal/v1/tools/x",
        "httpStatus": 200,
    }
    assert recorder.one("gemini.generate_content")["parent_run_id"] == tool["id"]
    assert recorder.one("tools.http.retrieve_fitness_knowledge")["run_type"] == "retriever"
    assert recorder.named("agent.tool.get_recent_workouts") == []


async def test_a_failing_tool_span_is_an_error_run_without_the_exception_text(
    tracing: Callable[..., Recorder],
) -> None:
    recorder = tracing()

    with traced_request(recorder.runtime), pytest.raises(ValueError):
        async with start_async_span("mcp.orchestrator.get_weight_trend"):
            raise ValueError("member said: Mild left knee pain")

    run = recorder.one("mcp.orchestrator.get_weight_trend")
    assert run["error"] == "ValueError"
    assert run["outputs"]["status"] == "error"
    assert_no_member_data(recorder.raw())


# --- what is NOT traced -----------------------------------------------------------------------------


def test_unsampled_requests_create_no_runs_even_with_the_sdk_global_switch(
    tracing: Callable[..., Recorder],
    app_with_sdk: Callable[..., TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Any run created by ANY LangSmith client (ours or a default one) is recorded here.
    created: list[str] = []
    original = langsmith.client.Client.create_run

    def spy(self: Any, name: str, *args: Any, **kwargs: Any) -> None:
        created.append(name)
        original(self, name, *args, **kwargs)

    monkeypatch.setattr(langsmith.client.Client, "create_run", spy)
    monkeypatch.setenv("LANGSMITH_TRACING", "true")
    monkeypatch.setenv("COACH_AGENT_ENABLED", "true")  # LangGraph would auto-trace if allowed
    monkeypatch.setenv("AI_COACH_CHAT_TOOLS", "true")
    recorder = tracing(sample_rate=0.0)

    assert chat(app_with_sdk(FakeSdk())).status_code == 200
    assert created == []
    assert recorder.runs() == []


def test_with_tracing_off_the_sdk_global_switch_still_traces_nothing(
    app_with_sdk: Callable[..., TestClient], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Found in live verification: FitOnus tracing off + LANGSMITH_TRACING=true made LangGraph
    # trace graph states through the SDK's default, unredacted client.
    sent: list[str] = []

    def record_create(self: Any, name: str, *args: Any, **kwargs: Any) -> None:
        sent.append(f"create:{name}")  # recorded, never sent

    def record_update(self: Any, run_id: Any, **kwargs: Any) -> None:
        sent.append("update")

    monkeypatch.setattr(langsmith.client.Client, "create_run", record_create)
    monkeypatch.setattr(langsmith.client.Client, "update_run", record_update)
    monkeypatch.setenv("LANGSMITH_TRACING", "true")
    monkeypatch.setenv("COACH_AGENT_ENABLED", "true")
    monkeypatch.setenv("AI_COACH_CHAT_TOOLS", "true")
    assert get_langsmith_runtime() is None

    assert chat(app_with_sdk(FakeSdk())).status_code == 200
    assert sent == []


def test_health_checks_are_never_traced(
    tracing: Callable[..., Recorder], app_with_sdk: Callable[..., TestClient]
) -> None:
    recorder = tracing()
    assert app_with_sdk(FakeSdk()).get("/health/live").status_code == 200
    assert recorder.runs() == []


async def test_nothing_is_traced_outside_a_request(tracing: Callable[..., Recorder]) -> None:
    recorder = tracing()
    sdk = trace_gemini_sdk(FakeSdk())

    await sdk.aio.models.generate_content(model=PRIMARY, contents="x", config=None)
    async with start_async_span("tools.http.get_recent_workouts"):
        pass

    assert recorder.runs() == []


def test_with_tracing_off_the_llm_wiring_is_unchanged() -> None:
    assert get_langsmith_runtime() is None
    dependencies._shared.clear()
    llm = dependencies.get_llm(get_settings())
    assert type(llm) is GeminiClient
    assert llm._sdk is None  # still created lazily by GeminiClient, exactly as before


async def test_tracing_does_not_change_the_result(tracing: Callable[..., Recorder]) -> None:
    recorder = tracing()
    plan = {PRIMARY: gemini_response()}
    traced = TracedTextGenerator(GeminiClient("k", sdk_client=trace_gemini_sdk(FakeSdk(plan))))
    plain = GeminiClient("k", sdk_client=FakeSdk(plan))
    kwargs: dict[str, Any] = {"primary_model": PRIMARY, "fallback_model": None, "deadline_s": 10}

    with traced_request(recorder.runtime):
        with_tracing = await traced.generate_text("hi", **kwargs)
    without = await plain.generate_text("hi", **kwargs)

    assert with_tracing.text == without.text
    assert with_tracing.finish_reason == without.finish_reason
    assert with_tracing.usage.total_tokens == without.usage.total_tokens
    assert with_tracing.usage.model == without.usage.model


# --- failures in the tracing pipeline never reach the member ----------------------------------------


def test_an_unreachable_langsmith_does_not_affect_requests_or_shutdown(
    tracing: Callable[..., Recorder], app_with_sdk: Callable[..., TestClient]
) -> None:
    recorder = tracing(session=RecordingSession(fail=True))

    assert chat(app_with_sdk(FakeSdk())).status_code == 200

    runtime = recorder.runtime
    assert runtime is not None
    started = time.perf_counter()
    asyncio.run(shutdown_langsmith(timeout_s=2))
    assert time.perf_counter() - started < 3
    assert runtime.health.export_failures >= 1


def test_a_slow_langsmith_cannot_stall_shutdown(
    tracing: Callable[..., Recorder], app_with_sdk: Callable[..., TestClient]
) -> None:
    tracing(session=RecordingSession(delay_s=5))

    assert chat(app_with_sdk(FakeSdk())).status_code == 200

    started = time.perf_counter()
    asyncio.run(shutdown_langsmith(timeout_s=0.3))
    assert time.perf_counter() - started < 2


def test_a_tracing_bug_never_fails_the_request(
    tracing: Callable[..., Recorder],
    app_with_sdk: Callable[..., TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorder = tracing()

    def broken(self: Any, *args: Any, **kwargs: Any) -> None:
        raise RuntimeError("tracing bug")

    monkeypatch.setattr(langsmith.run_trees.RunTree, "post", broken)
    monkeypatch.setattr(langsmith.run_trees.RunTree, "patch", broken)

    response = chat(app_with_sdk(FakeSdk()))

    assert response.status_code == 200, response.text
    assert recorder.runtime is not None
    assert recorder.runtime.health.internal_failures >= 1


# --- development-only content capture ---------------------------------------------------------------


def test_content_capture_sends_scrubbed_text_only_when_enabled(
    tracing: Callable[..., Recorder], app_with_sdk: Callable[..., TestClient]
) -> None:
    recorder = tracing(capture_content=True, environment="development")
    body = load_request("full")
    body["message"] = "Leg day today? Mail me at arun.k@example.com"

    assert chat(app_with_sdk(FakeSdk()), body).status_code == 200

    raw = recorder.raw()
    assert b"Leg day today?" in raw  # the prompt is visible for debugging...
    assert b"arun.k@example.com" not in raw  # ...with identifiers scrubbed
    assert b"[redacted-email]" in raw
    assert USER_ID.encode() not in raw
    assert API_KEY.encode() not in raw
