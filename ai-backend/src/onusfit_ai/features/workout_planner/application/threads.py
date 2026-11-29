"""Durable, human-reviewed workout plan threads (AI Engineering Phase 05).

The one-shot `/generate` route drafts a plan and forgets it. A *thread* drafts a plan, then PAUSES
for the member: the graph state is checkpointed to PostgreSQL and the request ends. Later, possibly
on another instance, the member approves it, rejects it, or asks for a revision; the graph resumes
from its checkpoint with that decision. A run that crashed or timed out can be recovered from its
last checkpoint without repeating the steps that already finished.

Who guarantees what:
  * the registry (shared/checkpointing) owns identity, ownership, version and the run lease;
  * the LangGraph checkpointer owns the graph state (encrypted, see shared/checkpointing/serde.py);
  * this service orders the two: claim the lease, run the graph under a hard time limit, read the
    resulting state, then release the lease with the new status. Results are written back only
    under the lease, so a run that outlived its lease cannot overwrite a newer one.
"""

import asyncio
import logging
import time
import uuid
from dataclasses import dataclass
from typing import Any, Final

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.types import Command

from onusfit_ai.features.workout_planner.application.generator import WorkoutPlanGenerator
from onusfit_ai.features.workout_planner.application.graph.builder import (
    build_workout_planner_graph,
)
from onusfit_ai.features.workout_planner.application.graph.state import (
    create_initial_planner_state,
)
from onusfit_ai.features.workout_planner.application.grounding import ExerciseCatalogIndex
from onusfit_ai.features.workout_planner.domain.contracts import (
    PlanValidationResult,
    WeeklyWorkoutSchedule,
    WorkoutGenerationRequest,
)
from onusfit_ai.features.workout_planner.domain.review import (
    MAX_PLAN_REVISIONS,
    PlanReviewDecision,
    ReviewDecisionKind,
    allowed_decisions,
)
from onusfit_ai.shared.checkpointing.ports import (
    ThreadBusyError,
    ThreadLease,
    ThreadNotFoundError,
    ThreadNotRecoverableError,
    ThreadRecord,
    ThreadStateError,
    ThreadStatus,
    ThreadVersionConflictError,
    WorkflowRunFailedError,
    WorkflowRunTimeoutError,
    WorkflowThreadError,
    WorkflowThreadRegistry,
)
from onusfit_ai.shared.llm.ports import TextGenerator
from onusfit_ai.shared.logging import annotate_trace, log_event

logger = logging.getLogger("onusfit_ai.workout_planner.threads")

WORKFLOW: Final = "workout_plan"
DEFAULT_LIST_LIMIT: Final = 20


class PlanNotApprovableError(WorkflowThreadError):
    """The draft failed the deterministic safety checks: it can only be rejected or revised."""

    code = "PLAN_NOT_APPROVABLE"


class RevisionLimitReachedError(WorkflowThreadError):
    code = "REVISION_LIMIT_REACHED"


@dataclass(frozen=True)
class WorkoutPlanThreadView:
    record: ThreadRecord
    plan: WeeklyWorkoutSchedule | None
    validation: PlanValidationResult | None
    allowed_decisions: list[ReviewDecisionKind]
    max_revisions: int
    last_decision: ReviewDecisionKind | None


def _same_member(state_user_id: object, user_id: str) -> bool:
    try:
        return uuid.UUID(str(state_user_id)) == uuid.UUID(user_id)
    except ValueError:
        return False


class WorkoutPlanThreadService:
    def __init__(
        self,
        *,
        checkpointer: BaseCheckpointSaver[Any],
        registry: WorkflowThreadRegistry,
        llm: TextGenerator | None,
        run_timeout_s: float,
        tools_client: Any | None = None,
        catalog_index: ExerciseCatalogIndex | None = None,
        generator: WorkoutPlanGenerator | None = None,
        max_repairs: int = 2,
        max_revisions: int = MAX_PLAN_REVISIONS,
    ) -> None:
        self._registry = registry
        self._run_timeout_s = run_timeout_s
        self._max_repairs = max_repairs
        self._max_revisions = max_revisions
        index = catalog_index or ExerciseCatalogIndex()
        self._graph: Any = build_workout_planner_graph(
            llm=llm,
            tools_client=tools_client,
            catalog_index=index,
            generator=generator or WorkoutPlanGenerator(catalog_index=index),
            checkpointer=checkpointer,
            human_review=True,
        )

    @staticmethod
    def _config(thread_id: str) -> RunnableConfig:
        # Only the thread id goes into `configurable`: LangGraph copies primitive configurable and
        # metadata values into each checkpoint's (unencrypted) metadata, so no member id goes here.
        return RunnableConfig(
            configurable={"thread_id": thread_id},
            metadata={"workflow": WORKFLOW},
        )

    # --- queries ---------------------------------------------------------------------------------

    async def get(self, thread_id: str, *, user_id: str) -> WorkoutPlanThreadView:
        record = await self._registry.get(thread_id=thread_id, user_id=user_id, workflow=WORKFLOW)
        annotate_trace(thread_id=record.thread_id, workflow=WORKFLOW, workflowAction="get")
        values = await self._values(record.thread_id, user_id)
        return self._view(record, values)

    async def list_threads(
        self, *, user_id: str, limit: int = DEFAULT_LIST_LIMIT
    ) -> list[ThreadRecord]:
        annotate_trace(workflow=WORKFLOW, workflowAction="list")
        return await self._registry.list_for_user(user_id=user_id, workflow=WORKFLOW, limit=limit)

    # --- commands --------------------------------------------------------------------------------

    async def start(
        self, request: WorkoutGenerationRequest, *, user_id: str, trace_id: str
    ) -> WorkoutPlanThreadView:
        thread_id = str(uuid.uuid4())  # server-generated: a client can never choose or guess one
        lease = await self._registry.create(thread_id=thread_id, user_id=user_id, workflow=WORKFLOW)
        annotate_trace(thread_id=thread_id, workflow=WORKFLOW, workflowAction="start")
        initial = create_initial_planner_state(
            request.model_copy(update={"user_id": user_id}),
            trace_id=trace_id,
            max_repairs=self._max_repairs,
            deadline_ms=int(self._run_timeout_s * 1000),
            max_revisions=self._max_revisions,
        )
        return await self._run(lease, initial, user_id=user_id, action="start")

    async def review(
        self,
        thread_id: str,
        *,
        user_id: str,
        expected_version: int,
        decision: PlanReviewDecision,
    ) -> WorkoutPlanThreadView:
        record = await self._registry.get(thread_id=thread_id, user_id=user_id, workflow=WORKFLOW)
        annotate_trace(
            thread_id=record.thread_id,
            workflow=WORKFLOW,
            workflowAction=f"review_{decision.decision.value}",
        )
        if record.status is ThreadStatus.RUNNING and record.lease_active:
            raise ThreadBusyError(
                "This plan is being updated by another request. Try again shortly.",
                current_version=record.version,
            )
        if record.version != expected_version:
            raise ThreadVersionConflictError(
                "This plan changed since you loaded it. Reload it and try again.",
                current_version=record.version,
            )
        if record.status is not ThreadStatus.AWAITING_REVIEW:
            raise ThreadStateError(
                f"This plan cannot be reviewed while it is {record.status.value}.",
                current_version=record.version,
            )
        # Checked against the state read at `expected_version`. The claim below only succeeds at
        # that same version, and state only changes under a claim, so the check cannot go stale.
        values = await self._values(record.thread_id, user_id)
        allowed = allowed_decisions(
            values.get("validation_result"),
            revision_count=int(values.get("revision_count", 0)),
            max_revisions=int(values.get("max_revisions", self._max_revisions)),
        )
        if decision.decision not in allowed:
            if decision.decision is ReviewDecisionKind.APPROVE:
                raise PlanNotApprovableError(
                    "This draft did not pass the safety checks, so it cannot be approved. "
                    "Reject it or ask for a revision.",
                    current_version=record.version,
                )
            raise RevisionLimitReachedError(
                "This draft cannot be revised again. Approve or reject it.",
                current_version=record.version,
            )
        lease = await self._registry.claim(
            thread_id=record.thread_id,
            user_id=user_id,
            workflow=WORKFLOW,
            expected_version=expected_version,
            from_statuses=frozenset({ThreadStatus.AWAITING_REVIEW}),
            take_over_expired_lease=False,
        )
        resume: Command[Any] = Command(resume=decision.model_dump(mode="json"))
        return await self._run(
            lease, resume, user_id=user_id, action=f"review_{decision.decision.value}"
        )

    async def recover(
        self, thread_id: str, *, user_id: str, expected_version: int | None
    ) -> WorkoutPlanThreadView:
        """Continue a failed run, or one whose worker died (expired lease), from its checkpoint."""
        lease = await self._registry.claim(
            thread_id=thread_id,
            user_id=user_id,
            workflow=WORKFLOW,
            expected_version=expected_version,
            from_statuses=frozenset({ThreadStatus.FAILED}),
            take_over_expired_lease=True,
        )
        annotate_trace(thread_id=lease.thread_id, workflow=WORKFLOW, workflowAction="recover")
        snapshot = await self._graph.aget_state(self._config(lease.thread_id))
        if not snapshot.values:
            # The run died before its first checkpoint: there is nothing to resume from, and the
            # request itself was never stored anywhere else. The member starts a new draft.
            await self._release_quietly(lease, ThreadStatus.FAILED, error_code="NO_CHECKPOINT")
            raise ThreadNotRecoverableError(
                "This draft has no saved progress to recover. Start a new plan."
            )
        # `None` input = continue from the latest checkpoint; finished steps are not run again.
        return await self._run(lease, None, user_id=user_id, action="recover")

    async def delete(self, thread_id: str, *, user_id: str, expected_version: int | None) -> None:
        annotate_trace(workflow=WORKFLOW, workflowAction="delete")
        await self._registry.delete(
            thread_id=thread_id,
            user_id=user_id,
            workflow=WORKFLOW,
            expected_version=expected_version,
        )

    # --- internals -------------------------------------------------------------------------------

    async def _values(self, thread_id: str, user_id: str) -> dict[str, Any]:
        snapshot = await self._graph.aget_state(self._config(thread_id))
        values: dict[str, Any] = dict(snapshot.values or {})
        if values and not _same_member(values.get("user_id"), user_id):
            # The registry already filtered by owner; a mismatch here means tampering or a bug.
            log_event(
                logger,
                "workflow.thread.owner_mismatch",
                level=logging.ERROR,
                message="checkpoint owner does not match the thread owner",
                threadId=thread_id,
            )
            raise ThreadNotFoundError("Workflow thread not found.")
        return values

    async def _run(
        self, lease: ThreadLease, graph_input: Any, *, user_id: str, action: str
    ) -> WorkoutPlanThreadView:
        config = self._config(lease.thread_id)
        started = time.perf_counter()
        try:
            # A hard limit, shorter than the lease: a run can never outlive its lease, so no second
            # worker can take the thread over while this one is still writing checkpoints.
            async with asyncio.timeout(self._run_timeout_s):
                # durability="sync": each step's checkpoint is committed before the next step
                # starts, so a crash loses at most the step that was running.
                await self._graph.ainvoke(graph_input, config=config, durability="sync")
                snapshot = await self._graph.aget_state(config)
        except TimeoutError:
            await self._release_quietly(lease, ThreadStatus.FAILED, error_code="WORKFLOW_TIMEOUT")
            self._log(lease.thread_id, action, "timeout", started)
            raise WorkflowRunTimeoutError(
                "Drafting the plan took too long. It was saved and can be recovered."
            ) from None
        except Exception as exc:
            await self._release_quietly(
                lease, ThreadStatus.FAILED, error_code="WORKFLOW_RUN_FAILED"
            )
            self._log(lease.thread_id, action, "failed", started, errorType=type(exc).__name__)
            raise WorkflowRunFailedError(
                "Drafting the plan failed. It was saved and can be recovered."
            ) from None

        values: dict[str, Any] = dict(snapshot.values or {})
        if not _same_member(values.get("user_id"), user_id):
            await self._release_quietly(lease, ThreadStatus.FAILED, error_code="OWNER_MISMATCH")
            raise ThreadNotFoundError("Workflow thread not found.")
        decision = values.get("review_decision")
        if snapshot.interrupts:
            status = ThreadStatus.AWAITING_REVIEW
        elif not snapshot.next and decision == ReviewDecisionKind.APPROVE:
            status = ThreadStatus.APPROVED
        elif not snapshot.next and decision == ReviewDecisionKind.REJECT:
            status = ThreadStatus.REJECTED
        else:
            # Ended without a pause and without a decision: never report that as a finished plan.
            await self._release_quietly(lease, ThreadStatus.FAILED, error_code="UNEXPECTED_END")
            self._log(lease.thread_id, action, "unexpected_end", started)
            raise WorkflowRunFailedError("Drafting the plan ended unexpectedly.")

        record = await self._registry.release(
            lease, status=status, revision_count=int(values.get("revision_count", 0))
        )
        annotate_trace(threadStatus=status.value)
        self._log(lease.thread_id, action, status.value, started, version=record.version)
        return self._view(record, values)

    async def _release_quietly(
        self, lease: ThreadLease, status: ThreadStatus, *, error_code: str
    ) -> None:
        """Mark a run as failed without hiding the error that ended it."""
        try:
            await self._registry.release(
                lease,
                status=status,
                revision_count=lease.record.revision_count,
                error_code=error_code,
            )
        except Exception as exc:  # noqa: BLE001 - the lease simply expires; recovery takes over
            log_event(
                logger,
                "workflow.thread.release_failed",
                level=logging.WARNING,
                message="could not record the failed run; its lease will expire",
                threadId=lease.thread_id,
                errorType=type(exc).__name__,
            )

    def _view(self, record: ThreadRecord, values: dict[str, Any]) -> WorkoutPlanThreadView:
        validation = values.get("validation_result")
        decision = values.get("review_decision")
        allowed = (
            allowed_decisions(
                validation,
                revision_count=int(values.get("revision_count", 0)),
                max_revisions=int(values.get("max_revisions", self._max_revisions)),
            )
            if record.status is ThreadStatus.AWAITING_REVIEW
            else []
        )
        return WorkoutPlanThreadView(
            record=record,
            plan=values.get("generated_plan"),
            validation=validation,
            allowed_decisions=allowed,
            max_revisions=int(values.get("max_revisions", self._max_revisions)),
            last_decision=ReviewDecisionKind(decision) if decision else None,
        )

    @staticmethod
    def _log(thread_id: str, action: str, outcome: str, started: float, **fields: Any) -> None:
        log_event(
            logger,
            "workflow.thread.run",
            level=logging.INFO if outcome in {s.value for s in ThreadStatus} else logging.WARNING,
            message="workout plan thread run finished",
            threadId=thread_id,
            workflow=WORKFLOW,
            action=action,
            outcome=outcome,
            durationMs=round((time.perf_counter() - started) * 1000),
            **fields,
        )
