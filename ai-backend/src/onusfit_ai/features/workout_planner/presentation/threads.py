"""Internal endpoints for durable, human-reviewed workout plan threads (AI Engineering Phase 05).

Called only by the Node API, with the same `ai:workout:plan` service token as `/generate`. The
member is ALWAYS the token's verified subject; no body field can name another member. Thread ids
travel in the body (fixed paths keep per-feature logs and LangSmith root runs exact).

    POST /threads/start    draft a plan and pause for review          (may call the model)
    POST /threads/get      the thread, its current draft and allowed decisions
    POST /threads/list     the member's threads (newest first, no plans)
    POST /threads/review   approve | reject | revise (with feedback)   (revise calls the model)
    POST /threads/recover  continue a failed run from its last checkpoint
    POST /threads/delete   delete the thread and every checkpoint of it

Answers 503 `CHECKPOINTER_UNAVAILABLE` when checkpointing is off or its database is unusable.
"""

import uuid
from datetime import datetime
from typing import Self

from fastapi import APIRouter, Depends, Header
from pydantic import BaseModel, ConfigDict, Field, model_validator

from onusfit_ai.features.workout_planner.application.threads import (
    WORKFLOW,
    WorkoutPlanThreadService,
    WorkoutPlanThreadView,
)
from onusfit_ai.features.workout_planner.domain.contracts import (
    PlanValidationResult,
    WeeklyWorkoutSchedule,
    WorkoutGenerationRequest,
)
from onusfit_ai.features.workout_planner.domain.review import (
    MAX_FEEDBACK_CHARS,
    PlanReviewDecision,
    ReviewDecisionKind,
)
from onusfit_ai.features.workout_planner.presentation.routes import require_workout_plan_scope
from onusfit_ai.shared.auth import ServiceClaims
from onusfit_ai.shared.checkpointing.dependencies import (
    WorkflowPersistence,
    get_workflow_persistence,
)
from onusfit_ai.shared.checkpointing.ports import ThreadRecord, ThreadStatus
from onusfit_ai.shared.llm.dependencies import get_llm
from onusfit_ai.shared.llm.ports import TextGenerator
from onusfit_ai.shared.tools import InternalToolsClient, get_tools_client

router = APIRouter(prefix="/internal/v1/ai/workout-planner/threads", tags=["workout-planner"])

_THREAD_ID = Field(min_length=36, max_length=36, description="Thread id (UUID) from /threads/start")


class ThreadRefPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    thread_id: str = _THREAD_ID


class ListThreadsPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=20, ge=1, le=50)


class ReviewThreadPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    thread_id: str = _THREAD_ID
    expected_version: int = Field(ge=1, description="The `version` the member was shown")
    decision: ReviewDecisionKind
    feedback: str | None = Field(default=None, max_length=MAX_FEEDBACK_CHARS)

    @model_validator(mode="after")
    def _consistent_decision(self) -> Self:
        # The domain rules (revise needs feedback) run while the BODY is validated, so a bad
        # combination is the usual 422, never an error inside the handler.
        self.to_decision()
        return self

    def to_decision(self) -> PlanReviewDecision:
        return PlanReviewDecision(decision=self.decision, feedback=self.feedback)


class ThreadVersionPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    thread_id: str = _THREAD_ID
    expected_version: int | None = Field(default=None, ge=1)


class WorkoutPlanThreadSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    thread_id: str
    workflow: str
    status: ThreadStatus
    version: int
    revision_count: int
    error_code: str | None
    created_at: datetime
    updated_at: datetime
    expires_at: datetime


class WorkoutPlanThreadResponse(WorkoutPlanThreadSummary):
    max_revisions: int
    allowed_decisions: list[ReviewDecisionKind]
    last_decision: ReviewDecisionKind | None
    plan: WeeklyWorkoutSchedule | None
    validation: PlanValidationResult | None
    trace_id: str


class ListWorkoutPlanThreadsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    threads: list[WorkoutPlanThreadSummary]


class DeleteWorkoutPlanThreadResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    deleted: bool


def _summary(record: ThreadRecord) -> WorkoutPlanThreadSummary:
    return WorkoutPlanThreadSummary(
        thread_id=record.thread_id,
        workflow=record.workflow,
        status=record.status,
        version=record.version,
        revision_count=record.revision_count,
        error_code=record.error_code,
        created_at=record.created_at,
        updated_at=record.updated_at,
        expires_at=record.expires_at,
    )


def _response(view: WorkoutPlanThreadView, trace_id: str) -> WorkoutPlanThreadResponse:
    return WorkoutPlanThreadResponse(
        **_summary(view.record).model_dump(),
        max_revisions=view.max_revisions,
        allowed_decisions=view.allowed_decisions,
        last_decision=view.last_decision,
        plan=view.plan,
        validation=view.validation,
        trace_id=trace_id,
    )


def _trace_id(x_request_id: str | None, claims: ServiceClaims) -> str:
    return x_request_id or claims.request_id or str(uuid.uuid4())


def _service(
    persistence: WorkflowPersistence,
    llm: TextGenerator | None = None,
    tools_client: InternalToolsClient | None = None,
) -> WorkoutPlanThreadService:
    return WorkoutPlanThreadService(
        checkpointer=persistence.checkpointer,
        registry=persistence.registry,
        llm=llm,
        tools_client=tools_client,
        run_timeout_s=persistence.run_timeout_s,
    )


@router.post("/start", response_model=WorkoutPlanThreadResponse)
async def start_thread(
    body: WorkoutGenerationRequest,
    claims: ServiceClaims = Depends(require_workout_plan_scope),
    persistence: WorkflowPersistence = Depends(get_workflow_persistence),
    llm: TextGenerator = Depends(get_llm),
    tools_client: InternalToolsClient = Depends(get_tools_client),
    x_request_id: str | None = Header(default=None),
) -> WorkoutPlanThreadResponse:
    trace_id = _trace_id(x_request_id, claims)
    bound = body.model_copy(update={"user_id": claims.user_id})
    view = await _service(persistence, llm, tools_client).start(
        bound, user_id=claims.user_id, trace_id=trace_id
    )
    return _response(view, trace_id)


@router.post("/get", response_model=WorkoutPlanThreadResponse)
async def get_thread(
    body: ThreadRefPayload,
    claims: ServiceClaims = Depends(require_workout_plan_scope),
    persistence: WorkflowPersistence = Depends(get_workflow_persistence),
    x_request_id: str | None = Header(default=None),
) -> WorkoutPlanThreadResponse:
    view = await _service(persistence).get(body.thread_id, user_id=claims.user_id)
    return _response(view, _trace_id(x_request_id, claims))


@router.post("/list", response_model=ListWorkoutPlanThreadsResponse)
async def list_threads(
    body: ListThreadsPayload,
    claims: ServiceClaims = Depends(require_workout_plan_scope),
    persistence: WorkflowPersistence = Depends(get_workflow_persistence),
) -> ListWorkoutPlanThreadsResponse:
    records = await _service(persistence).list_threads(user_id=claims.user_id, limit=body.limit)
    return ListWorkoutPlanThreadsResponse(threads=[_summary(r) for r in records])


@router.post("/review", response_model=WorkoutPlanThreadResponse)
async def review_thread(
    body: ReviewThreadPayload,
    claims: ServiceClaims = Depends(require_workout_plan_scope),
    persistence: WorkflowPersistence = Depends(get_workflow_persistence),
    llm: TextGenerator = Depends(get_llm),
    tools_client: InternalToolsClient = Depends(get_tools_client),
    x_request_id: str | None = Header(default=None),
) -> WorkoutPlanThreadResponse:
    view = await _service(persistence, llm, tools_client).review(
        body.thread_id,
        user_id=claims.user_id,
        expected_version=body.expected_version,
        decision=body.to_decision(),
    )
    return _response(view, _trace_id(x_request_id, claims))


@router.post("/recover", response_model=WorkoutPlanThreadResponse)
async def recover_thread(
    body: ThreadVersionPayload,
    claims: ServiceClaims = Depends(require_workout_plan_scope),
    persistence: WorkflowPersistence = Depends(get_workflow_persistence),
    llm: TextGenerator = Depends(get_llm),
    tools_client: InternalToolsClient = Depends(get_tools_client),
    x_request_id: str | None = Header(default=None),
) -> WorkoutPlanThreadResponse:
    view = await _service(persistence, llm, tools_client).recover(
        body.thread_id, user_id=claims.user_id, expected_version=body.expected_version
    )
    return _response(view, _trace_id(x_request_id, claims))


@router.post("/delete", response_model=DeleteWorkoutPlanThreadResponse)
async def delete_thread(
    body: ThreadVersionPayload,
    claims: ServiceClaims = Depends(require_workout_plan_scope),
    persistence: WorkflowPersistence = Depends(get_workflow_persistence),
) -> DeleteWorkoutPlanThreadResponse:
    await _service(persistence).delete(
        body.thread_id, user_id=claims.user_id, expected_version=body.expected_version
    )
    return DeleteWorkoutPlanThreadResponse(deleted=True)


__all__ = ["WORKFLOW", "router"]
