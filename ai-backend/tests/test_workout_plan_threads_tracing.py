"""LangSmith for durable workout plan threads (Phase 05 x Phase 04), with no network.

Each HTTP request of a thread (start, revise, approve) is its own LangSmith trace; the root run of
every one carries the same `thread_id`, so LangSmith's Threads view shows the whole human-in-the-loop
conversation together. Uses the recording client from tests/test_langsmith_tracing.py.
"""

import asyncio
from collections.abc import Iterator
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient
from langgraph.checkpoint.memory import MemorySaver

from checkpoint_fakes import ALICE, InMemoryThreadRegistry, plan_request, serializer
from conftest import FakeLlm, make_token
from onusfit_ai.main import create_app
from onusfit_ai.shared.checkpointing.dependencies import (
    WorkflowPersistence,
    get_workflow_persistence,
)
from onusfit_ai.shared.langsmith.setup import setup_langsmith, shutdown_langsmith
from onusfit_ai.shared.llm.dependencies import get_llm
from onusfit_ai.shared.tools import get_tools_client
from test_langsmith_tracing import SETTINGS, Recorder, RecordingSession, metadata

THREADS = "/internal/v1/ai/workout-planner/threads"
CANARY_LIMITATION = "CANARY-TRACE-LIMITATION-2c9e"
CANARY_FEEDBACK = "CANARY-TRACE-FEEDBACK-5d1f"


@pytest.fixture
def recorder() -> Iterator[Recorder]:
    rec = Recorder(RecordingSession())
    rec.runtime = setup_langsmith(replace(SETTINGS), client_factory=rec.client_factory)
    yield rec
    asyncio.run(shutdown_langsmith(timeout_s=2))


def headers(n: int) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {make_token(scope='ai:workout:plan', sub=ALICE)}",
        "X-Correlation-Id": f"corr-thread-000{n}",
        "X-Request-Id": f"req-thread-000{n}",
    }


def test_every_request_of_a_thread_is_grouped_and_no_member_data_leaves(
    recorder: Recorder,
) -> None:
    llm = FakeLlm()
    persistence = WorkflowPersistence(
        checkpointer=MemorySaver(serde=serializer()),
        registry=InMemoryThreadRegistry(),
        run_timeout_s=10.0,
    )
    app = create_app()
    app.dependency_overrides[get_llm] = lambda: llm
    app.dependency_overrides[get_tools_client] = lambda: None
    app.dependency_overrides[get_workflow_persistence] = lambda: persistence
    client = TestClient(app)

    body = plan_request(physical_limitations=[CANARY_LIMITATION]).model_dump(mode="json")
    started = client.post(f"{THREADS}/start", json=body, headers=headers(1)).json()
    tid = started["thread_id"]
    revised = client.post(
        f"{THREADS}/review",
        json={
            "thread_id": tid,
            "expected_version": 2,
            "decision": "revise",
            "feedback": CANARY_FEEDBACK,
        },
        headers=headers(2),
    ).json()
    approved = client.post(
        f"{THREADS}/review",
        json={"thread_id": tid, "expected_version": revised["version"], "decision": "approve"},
        headers=headers(3),
    )
    assert approved.json()["status"] == "approved"

    roots = recorder.named("workout_planner")
    assert [
        (
            metadata(r)["thread_id"],
            metadata(r)["workflow"],
            metadata(r)["workflowAction"],
            metadata(r)["threadStatus"],
        )
        for r in roots
    ] == [
        (tid, "workout_plan", "start", "awaiting_review"),
        (tid, "workout_plan", "review_revise", "awaiting_review"),
        (tid, "workout_plan", "review_approve", "approved"),
    ]
    assert [metadata(r)["correlationId"] for r in roots] == [
        "corr-thread-0001",
        "corr-thread-0002",
        "corr-thread-0003",
    ]

    # LangGraph's own runs nest under each request and carry the same thread id.
    graph_runs = [r for r in recorder.runs() if metadata(r).get("ls_integration") == "langgraph"]
    assert {r["trace_id"] for r in graph_runs} == {r["id"] for r in roots}
    assert {metadata(r).get("thread_id") for r in graph_runs} == {tid}
    assert any(metadata(r).get("langgraph_node") == "review_plan" for r in graph_runs)

    raw = recorder.raw()
    for text in (CANARY_LIMITATION, CANARY_FEEDBACK, ALICE):
        assert text.encode() not in raw, text
