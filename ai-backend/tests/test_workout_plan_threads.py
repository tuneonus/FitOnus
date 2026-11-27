"""Durable, human-reviewed workout plan threads (Phase 05) without a database.

The real graph, service and routes run on LangGraph's in-memory saver (with the real encrypting
serializer) and `InMemoryThreadRegistry`. PostgreSQL itself is covered by
tests/test_checkpoint_postgres_integration.py.
"""

import asyncio
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from langgraph.checkpoint.memory import MemorySaver

from checkpoint_fakes import (
    ALICE,
    BOB,
    CountingToolsClient,
    InMemoryThreadRegistry,
    plan_request,
    serializer,
)
from conftest import FakeLlm, make_token
from onusfit_ai.features.workout_planner.application.generator import WorkoutPlanGenerator
from onusfit_ai.features.workout_planner.application.graph.builder import (
    NODE_REVIEW_PLAN,
    build_workout_planner_graph,
)
from onusfit_ai.features.workout_planner.application.graph.routing import route_after_review
from onusfit_ai.features.workout_planner.application.prompts import (
    build_workout_generation_user_prompt,
)
from onusfit_ai.features.workout_planner.application.threads import (
    PlanNotApprovableError,
    RevisionLimitReachedError,
    WorkoutPlanThreadService,
)
from onusfit_ai.features.workout_planner.domain.review import PlanReviewDecision
from onusfit_ai.main import create_app
from onusfit_ai.shared.checkpointing.dependencies import (
    WorkflowPersistence,
    get_workflow_persistence,
)
from onusfit_ai.shared.checkpointing.ports import (
    ThreadBusyError,
    ThreadLeaseLostError,
    ThreadLimitReachedError,
    ThreadNotFoundError,
    ThreadNotRecoverableError,
    ThreadStateError,
    ThreadStatus,
    ThreadVersionConflictError,
    WorkflowRunFailedError,
    WorkflowRunTimeoutError,
)
from onusfit_ai.shared.llm.dependencies import get_llm
from onusfit_ai.shared.logging import collect_trace_annotations
from onusfit_ai.shared.tools import get_tools_client

THREADS = "/internal/v1/ai/workout-planner/threads"


def revise(feedback: str = "Fewer leg exercises, please") -> PlanReviewDecision:
    return PlanReviewDecision(decision="revise", feedback=feedback)


APPROVE = PlanReviewDecision(decision="approve")
REJECT = PlanReviewDecision(decision="reject")


class FlakyGenerator(WorkoutPlanGenerator):
    """Fails (or hangs) the first `failures` drafts, like a crash or a stuck provider call."""

    def __init__(self, *, failures: int = 1, hang_s: float = 0.0) -> None:
        super().__init__()
        self.failures = failures
        self.hang_s = hang_s
        self.calls = 0

    async def generate_workout_plan(self, *args: Any, **kwargs: Any) -> Any:
        self.calls += 1
        if self.calls <= self.failures:
            if self.hang_s:
                await asyncio.sleep(self.hang_s)
            raise RuntimeError("worker crashed mid-draft")
        return await super().generate_workout_plan(*args, **kwargs)


class Harness:
    def __init__(self, *, max_active: int = 3) -> None:
        self.saver = MemorySaver(serde=serializer())
        self.registry = InMemoryThreadRegistry(max_active=max_active)
        self.llm = FakeLlm()

    def service(self, **kwargs: Any) -> WorkoutPlanThreadService:
        options: dict[str, Any] = {"llm": self.llm, "run_timeout_s": 10.0}
        options.update(kwargs)
        return WorkoutPlanThreadService(checkpointer=self.saver, registry=self.registry, **options)


@pytest.fixture
def h() -> Harness:
    return Harness()


# --- the graph ----------------------------------------------------------------------------------------


def test_the_one_shot_graph_is_unchanged_and_review_needs_a_checkpointer() -> None:
    one_shot = build_workout_planner_graph()
    assert NODE_REVIEW_PLAN not in one_shot.get_graph().nodes
    reviewed = build_workout_planner_graph(checkpointer=MemorySaver(), human_review=True)
    assert NODE_REVIEW_PLAN in reviewed.get_graph().nodes
    with pytest.raises(ValueError, match="checkpointer"):
        build_workout_planner_graph(human_review=True)


def test_routing_after_review() -> None:
    assert route_after_review({"review_decision": "approve"}) == "finalize_plan"  # type: ignore[typeddict-item]
    assert route_after_review({"review_decision": "revise"}) == "generate_plan"  # type: ignore[typeddict-item]
    assert route_after_review({"review_decision": "reject"}) == "__end__"  # type: ignore[typeddict-item]


def test_the_prompt_only_changes_when_there_is_feedback() -> None:
    base: dict[str, Any] = {
        "goal": "muscle_building",
        "experience_level": "beginner",
        "available_equipment": ["dumbbells"],
        "days_per_week": 3,
        "session_duration_minutes": 45,
        "environment": "gym",
        "physical_limitations": [],
        "catalog_exercises_summary": "- Push-Up",
    }
    plain = build_workout_generation_user_prompt(**base)
    assert build_workout_generation_user_prompt(**base, reviewer_feedback=None) == plain
    assert build_workout_generation_user_prompt(**base, reviewer_feedback=[]) == plain
    with_feedback = build_workout_generation_user_prompt(
        **base, reviewer_feedback=["no burpees", "shorter sessions"]
    )
    assert "Member Feedback on the Previous Draft" in with_feedback
    assert "- no burpees\n- shorter sessions" in with_feedback


# --- the full human-in-the-loop flow -----------------------------------------------------------------


async def test_a_draft_pauses_for_review_and_approval_finalizes_it(h: Harness) -> None:
    started = await h.service().start(plan_request(), user_id=ALICE, trace_id="req-1")
    assert started.record.status is ThreadStatus.AWAITING_REVIEW
    assert started.record.version == 2  # created (1) -> released for review (2)
    assert started.plan is not None and started.validation is not None
    assert started.allowed_decisions == ["approve", "reject", "revise"]

    # A different service instance (another request, another process) picks the thread up.
    approved = await h.service().review(
        started.record.thread_id, user_id=ALICE, expected_version=2, decision=APPROVE
    )
    assert approved.record.status is ThreadStatus.APPROVED
    assert approved.plan is not None and approved.plan.plan_id == started.plan.plan_id
    assert approved.allowed_decisions == [] and approved.last_decision == "approve"
    state = await h.service()._graph.aget_state(  # noqa: SLF001 - verifying the graph's own state
        {"configurable": {"thread_id": started.record.thread_id}}
    )
    assert state.values["is_finalized"] is True and state.next == ()


async def test_rejecting_ends_the_thread_without_finalizing(h: Harness) -> None:
    started = await h.service().start(plan_request(), user_id=ALICE, trace_id="req-1")
    rejected = await h.service().review(
        started.record.thread_id, user_id=ALICE, expected_version=2, decision=REJECT
    )
    assert rejected.record.status is ThreadStatus.REJECTED
    state = await h.service()._graph.aget_state(  # noqa: SLF001
        {"configurable": {"thread_id": started.record.thread_id}}
    )
    assert state.values["is_finalized"] is False


async def test_revisions_reach_the_model_and_are_bounded(h: Harness) -> None:
    started = await h.service().start(plan_request(), user_id=ALICE, trace_id="req-1")
    tid = started.record.thread_id
    assert len(h.llm.calls) == 1
    assert "Member Feedback" not in h.llm.calls[0]["prompt"]

    first = await h.service().review(
        tid, user_id=ALICE, expected_version=2, decision=revise("No barbell work")
    )
    assert first.record.status is ThreadStatus.AWAITING_REVIEW
    assert first.record.revision_count == 1
    assert "- No barbell work" in h.llm.calls[-1]["prompt"]

    second = await h.service().review(
        tid, user_id=ALICE, expected_version=first.record.version, decision=revise("Less volume")
    )
    assert second.record.revision_count == 2
    assert "- No barbell work\n- Less volume" in h.llm.calls[-1]["prompt"]  # all notes, in order
    assert second.allowed_decisions == ["approve", "reject"]

    model_calls = len(h.llm.calls)
    with pytest.raises(RevisionLimitReachedError) as refused:
        await h.service().review(
            tid, user_id=ALICE, expected_version=second.record.version, decision=revise()
        )
    assert refused.value.current_version == second.record.version
    assert len(h.llm.calls) == model_calls  # refused before any model call
    assert (
        await h.registry.get(thread_id=tid, user_id=ALICE, workflow="workout_plan")
    ).version == (second.record.version)  # and without touching the thread


async def test_an_unsafe_draft_can_never_be_approved(h: Harness) -> None:
    started = await h.service().start(
        plan_request(physical_limitations=["severe chest pain when running"]),
        user_id=ALICE,
        trace_id="req-1",
    )
    assert started.validation is not None and not started.validation.is_valid
    assert "approve" not in started.allowed_decisions
    with pytest.raises(PlanNotApprovableError):
        await h.service().review(
            started.record.thread_id, user_id=ALICE, expected_version=2, decision=APPROVE
        )
    rejected = await h.service().review(
        started.record.thread_id, user_id=ALICE, expected_version=2, decision=REJECT
    )
    assert rejected.record.status is ThreadStatus.REJECTED


# --- concurrency ----------------------------------------------------------------------------------------


async def test_a_stale_version_is_refused_and_says_which_version_is_current(h: Harness) -> None:
    started = await h.service().start(plan_request(), user_id=ALICE, trace_id="req-1")
    with pytest.raises(ThreadVersionConflictError) as stale:
        await h.service().review(
            started.record.thread_id, user_id=ALICE, expected_version=1, decision=APPROVE
        )
    assert stale.value.current_version == 2


async def test_two_simultaneous_decisions_apply_exactly_once(h: Harness) -> None:
    started = await h.service().start(plan_request(), user_id=ALICE, trace_id="req-1")
    tid = started.record.thread_id
    results = await asyncio.gather(
        h.service().review(tid, user_id=ALICE, expected_version=2, decision=APPROVE),
        h.service().review(tid, user_id=ALICE, expected_version=2, decision=REJECT),
        return_exceptions=True,
    )
    wins = [r for r in results if not isinstance(r, BaseException)]
    losses = [r for r in results if isinstance(r, BaseException)]
    assert len(wins) == 1 and len(losses) == 1
    assert isinstance(losses[0], ThreadVersionConflictError | ThreadBusyError | ThreadStateError)


async def test_the_open_thread_limit_holds_under_parallel_starts() -> None:
    h = Harness(max_active=2)
    results = await asyncio.gather(
        *(h.service().start(plan_request(), user_id=ALICE, trace_id=f"r{i}") for i in range(5)),
        return_exceptions=True,
    )
    assert sum(not isinstance(r, BaseException) for r in results) == 2
    assert sum(isinstance(r, ThreadLimitReachedError) for r in results) == 3
    # Another member is unaffected by Alice's limit.
    other = await h.service().start(plan_request(BOB), user_id=BOB, trace_id="b")
    assert other.record.status is ThreadStatus.AWAITING_REVIEW


async def test_a_worker_that_lost_its_lease_cannot_write_its_result(h: Harness) -> None:
    lease = await h.registry.create(thread_id=ALICE[:-1] + "9", user_id=ALICE, workflow="wf")
    h.registry.expire_lease(lease.thread_id)
    await h.registry.claim(
        thread_id=lease.thread_id,
        user_id=ALICE,
        workflow="wf",
        expected_version=None,
        from_statuses=frozenset({ThreadStatus.FAILED}),
        take_over_expired_lease=True,
    )
    with pytest.raises(ThreadLeaseLostError):
        await h.registry.release(lease, status=ThreadStatus.AWAITING_REVIEW, revision_count=0)


# --- isolation -----------------------------------------------------------------------------------------


async def test_another_member_can_neither_see_nor_touch_a_thread(h: Harness) -> None:
    started = await h.service().start(plan_request(), user_id=ALICE, trace_id="req-1")
    tid = started.record.thread_id
    service = h.service()
    with pytest.raises(ThreadNotFoundError):
        await service.get(tid, user_id=BOB)
    with pytest.raises(ThreadNotFoundError):
        await service.review(tid, user_id=BOB, expected_version=2, decision=APPROVE)
    with pytest.raises(ThreadNotFoundError):
        await service.recover(tid, user_id=BOB, expected_version=None)
    with pytest.raises(ThreadNotFoundError):
        await service.delete(tid, user_id=BOB, expected_version=None)
    assert await service.list_threads(user_id=BOB) == []
    assert (await service.get(tid, user_id=ALICE)).record.status is ThreadStatus.AWAITING_REVIEW


async def test_a_checkpoint_whose_owner_differs_from_the_registry_is_never_returned(
    h: Harness,
) -> None:
    started = await h.service().start(plan_request(), user_id=ALICE, trace_id="req-1")
    h.registry.rows[started.record.thread_id]["user_id"] = BOB  # simulated tampering / bug
    with pytest.raises(ThreadNotFoundError):
        await h.service().get(started.record.thread_id, user_id=BOB)


async def test_the_member_in_the_request_body_is_ignored(h: Harness) -> None:
    started = await h.service().start(plan_request(user_id=BOB), user_id=ALICE, trace_id="r")
    state = await h.service()._graph.aget_state(  # noqa: SLF001
        {"configurable": {"thread_id": started.record.thread_id}}
    )
    assert state.values["user_id"] == ALICE and state.values["request"].user_id == ALICE


# --- recovery ------------------------------------------------------------------------------------------


async def test_a_crashed_run_resumes_from_its_checkpoint_without_redoing_finished_steps(
    h: Harness,
) -> None:
    tools = CountingToolsClient()
    flaky = FlakyGenerator(failures=1)
    with pytest.raises(WorkflowRunFailedError):
        await h.service(generator=flaky, tools_client=tools).start(
            plan_request(), user_id=ALICE, trace_id="req-1"
        )
    [row] = h.registry.rows.values()
    assert row["status"] is ThreadStatus.FAILED and row["error_code"] == "WORKFLOW_RUN_FAILED"
    assert tools.calls == 1

    recovered = await h.service(generator=flaky, tools_client=tools).recover(
        row["thread_id"], user_id=ALICE, expected_version=None
    )
    assert recovered.record.status is ThreadStatus.AWAITING_REVIEW
    assert tools.calls == 1  # context assembly was checkpointed, not repeated
    assert flaky.calls == 2  # only the step that failed ran again
    state = await h.service()._graph.aget_state(  # noqa: SLF001
        {"configurable": {"thread_id": row["thread_id"]}}
    )
    nodes = [e["node"] for e in state.values["telemetry_events"]]
    assert nodes.count("understand_goal") == 1 and nodes.count("assemble_context") == 1


async def test_a_run_over_its_time_limit_fails_cleanly_and_can_be_recovered(h: Harness) -> None:
    slow = FlakyGenerator(failures=1, hang_s=5.0)
    with pytest.raises(WorkflowRunTimeoutError):
        await h.service(generator=slow, run_timeout_s=0.3).start(
            plan_request(), user_id=ALICE, trace_id="req-1"
        )
    [row] = h.registry.rows.values()
    assert row["status"] is ThreadStatus.FAILED and row["error_code"] == "WORKFLOW_TIMEOUT"
    assert row["lease_id"] is None  # released, not left to expire
    recovered = await h.service(generator=slow).recover(
        row["thread_id"], user_id=ALICE, expected_version=row["version"]
    )
    assert recovered.record.status is ThreadStatus.AWAITING_REVIEW


async def test_a_dead_workers_thread_is_busy_until_its_lease_expires(h: Harness) -> None:
    lease = await h.registry.create(
        thread_id="33333333-3333-4333-8333-333333333333", user_id=ALICE, workflow="workout_plan"
    )
    # The worker "died" right after registering: its lease is live, so nobody may take over yet.
    with pytest.raises(ThreadBusyError):
        await h.service().recover(lease.thread_id, user_id=ALICE, expected_version=None)
    h.registry.expire_lease(lease.thread_id)
    # Now recovery may take over, but this run never wrote a checkpoint: nothing to resume.
    with pytest.raises(ThreadNotRecoverableError):
        await h.service().recover(lease.thread_id, user_id=ALICE, expected_version=None)
    assert h.registry.rows[lease.thread_id]["error_code"] == "NO_CHECKPOINT"


async def test_only_failed_threads_can_be_recovered(h: Harness) -> None:
    started = await h.service().start(plan_request(), user_id=ALICE, trace_id="req-1")
    with pytest.raises(ThreadStateError):
        await h.service().recover(started.record.thread_id, user_id=ALICE, expected_version=None)


# --- deletion and LangSmith annotations ---------------------------------------------------------------


async def test_deleting_removes_the_thread(h: Harness) -> None:
    started = await h.service().start(plan_request(), user_id=ALICE, trace_id="req-1")
    await h.service().delete(started.record.thread_id, user_id=ALICE, expected_version=2)
    with pytest.raises(ThreadNotFoundError):
        await h.service().get(started.record.thread_id, user_id=ALICE)


async def test_each_request_annotates_its_trace_with_the_thread(h: Harness) -> None:
    with collect_trace_annotations() as started_notes:
        started = await h.service().start(plan_request(), user_id=ALICE, trace_id="req-1")
    assert started_notes == {
        "thread_id": started.record.thread_id,
        "workflow": "workout_plan",
        "workflowAction": "start",
        "threadStatus": "awaiting_review",
    }
    with collect_trace_annotations() as review_notes:
        await h.service().review(
            started.record.thread_id, user_id=ALICE, expected_version=2, decision=APPROVE
        )
    assert review_notes["thread_id"] == started.record.thread_id
    assert review_notes["workflowAction"] == "review_approve"
    assert review_notes["threadStatus"] == "approved"


# --- the HTTP routes -----------------------------------------------------------------------------------


@pytest.fixture
def api(fake_llm: FakeLlm) -> Iterator[tuple[TestClient, Harness]]:
    harness = Harness()
    harness.llm = fake_llm
    app = create_app()
    app.dependency_overrides[get_llm] = lambda: fake_llm
    app.dependency_overrides[get_tools_client] = lambda: None
    app.dependency_overrides[get_workflow_persistence] = lambda: WorkflowPersistence(
        checkpointer=harness.saver, registry=harness.registry, run_timeout_s=10.0
    )
    yield TestClient(app), harness


def auth(sub: str = ALICE, scope: str = "ai:workout:plan") -> dict[str, str]:
    return {"Authorization": f"Bearer {make_token(scope=scope, sub=sub)}"}


def start_body(**overrides: Any) -> dict[str, Any]:
    return plan_request(**overrides).model_dump(mode="json")


def test_routes_drive_a_thread_from_draft_to_approval(api: tuple[TestClient, Harness]) -> None:
    client, _ = api
    started = client.post(
        f"{THREADS}/start", json=start_body(), headers=auth() | {"X-Request-Id": "req-start-1"}
    )
    assert started.status_code == 200, started.text
    body = started.json()
    assert body["status"] == "awaiting_review" and body["version"] == 2
    assert body["allowed_decisions"] == ["approve", "reject", "revise"]
    assert body["plan"]["schedule_days"] and body["trace_id"] == "req-start-1"

    got = client.post(f"{THREADS}/get", json={"thread_id": body["thread_id"]}, headers=auth())
    assert got.json()["plan"] == body["plan"]

    listed = client.post(f"{THREADS}/list", json={}, headers=auth()).json()["threads"]
    assert [t["thread_id"] for t in listed] == [body["thread_id"]]
    assert "plan" not in listed[0]

    approved = client.post(
        f"{THREADS}/review",
        json={"thread_id": body["thread_id"], "expected_version": 2, "decision": "approve"},
        headers=auth(),
    )
    assert approved.status_code == 200 and approved.json()["status"] == "approved"

    deleted = client.post(
        f"{THREADS}/delete", json={"thread_id": body["thread_id"]}, headers=auth()
    )
    assert deleted.json() == {"deleted": True}
    gone = client.post(f"{THREADS}/get", json={"thread_id": body["thread_id"]}, headers=auth())
    assert gone.status_code == 404 and gone.json()["error"]["code"] == "THREAD_NOT_FOUND"


def test_route_errors_map_to_stable_codes(api: tuple[TestClient, Harness]) -> None:
    client, _ = api
    tid = client.post(f"{THREADS}/start", json=start_body(), headers=auth()).json()["thread_id"]

    stale = client.post(
        f"{THREADS}/review",
        json={"thread_id": tid, "expected_version": 1, "decision": "approve"},
        headers=auth(),
    )
    assert stale.status_code == 409
    assert stale.json()["error"] == {
        "code": "THREAD_VERSION_CONFLICT",
        "message": "This plan changed since you loaded it. Reload it and try again.",
        "dispatched": False,
        "currentVersion": 2,
    }

    no_feedback = client.post(
        f"{THREADS}/review",
        json={"thread_id": tid, "expected_version": 2, "decision": "revise"},
        headers=auth(),
    )
    assert no_feedback.status_code == 422

    other = client.post(f"{THREADS}/get", json={"thread_id": tid}, headers=auth(BOB))
    assert other.status_code == 404

    wrong_scope = client.post(
        f"{THREADS}/get", json={"thread_id": tid}, headers=auth(scope="ai:coach:chat")
    )
    assert wrong_scope.status_code == 401

    extra = client.post(f"{THREADS}/get", json={"thread_id": tid, "user_id": BOB}, headers=auth())
    assert extra.status_code == 422  # no body field can name a member


def test_routes_answer_503_when_checkpointing_is_off(fake_llm: FakeLlm) -> None:
    app = create_app()
    app.dependency_overrides[get_llm] = lambda: fake_llm
    client = TestClient(app)
    response = client.post(f"{THREADS}/start", json=start_body(), headers=auth())
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "CHECKPOINTER_UNAVAILABLE"
    assert response.json()["error"]["dispatched"] is False
    assert fake_llm.calls == []
    # The one-shot planner does not depend on checkpointing at all.
    legacy = client.post(
        "/internal/v1/ai/workout-planner/generate", json=start_body(), headers=auth()
    )
    assert legacy.status_code == 200
