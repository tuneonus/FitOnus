"""TypedDict state definitions for LangGraph workout planning workflow."""

import time
from typing import Annotated, Any, Final, TypedDict

from onusfit_ai.features.workout_planner.application.context import AssembledWorkoutContext
from onusfit_ai.features.workout_planner.domain.contracts import (
    ExerciseAlternative,
    ExerciseItemGrounding,
    ExerciseSelection,
    ExperienceLevel,
    PlanValidationResult,
    SingleSessionPlan,
    WarmupCooldown,
    WeeklyWorkoutSchedule,
    WorkoutEnvironment,
    WorkoutGenerationRequest,
    WorkoutGoal,
)
from onusfit_ai.features.workout_planner.domain.review import (
    MAX_PLAN_REVISIONS,
    PlanReviewDecision,
    ReviewDecisionKind,
)


def append_events(left: list[dict[str, Any]], right: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Reducer that appends telemetry events monotonically."""
    return left + right


def append_errors(left: list[str], right: list[str]) -> list[str]:
    """Reducer that appends errors monotonically."""
    return left + right


class WorkoutPlannerGraphState(TypedDict):
    """Execution state for the dedicated Workout Planner LangGraph workflow.

    With a checkpointer (durable, human-reviewed threads) this whole state is persisted after every
    step. LangGraph stores top-level `str`/`int`/`float`/`bool`/`None` values unencrypted, so the
    top-level primitives here are only ids, counters, flags and enum values; anything a member wrote
    (limitations, review feedback) sits inside a model or a list, which is encrypted.
    """

    user_id: str
    trace_id: str
    request: WorkoutGenerationRequest
    goal_interpretation: dict[str, Any]
    context: AssembledWorkoutContext | None
    retrieved_exercises: list[ExerciseItemGrounding]
    generated_plan: WeeklyWorkoutSchedule | None
    validation_result: PlanValidationResult | None
    repair_attempts: int
    max_repairs: int
    is_finalized: bool
    errors: Annotated[list[str], append_errors]
    telemetry_events: Annotated[list[dict[str, Any]], append_events]
    start_time: float
    deadline: float
    # Human review (Phase 05). Unused by the one-shot `/generate` graph, which has no review step.
    review_decision: ReviewDecisionKind | None
    review_feedback: list[str]
    revision_count: int
    max_revisions: int


# Every type that can appear inside a checkpointed planner state. The checkpoint serializer revives
# ONLY these (anything else in a checkpoint is refused): see shared/checkpointing/serde.py.
CHECKPOINT_STATE_TYPES: Final[tuple[type[Any], ...]] = (
    WorkoutGenerationRequest,
    AssembledWorkoutContext,
    ExerciseItemGrounding,
    WeeklyWorkoutSchedule,
    SingleSessionPlan,
    ExerciseSelection,
    ExerciseAlternative,
    WarmupCooldown,
    PlanValidationResult,
    PlanReviewDecision,
    ReviewDecisionKind,
    WorkoutGoal,
    ExperienceLevel,
    WorkoutEnvironment,
)


def create_initial_planner_state(
    request: WorkoutGenerationRequest,
    *,
    trace_id: str,
    max_repairs: int,
    deadline_ms: int,
    max_revisions: int = MAX_PLAN_REVISIONS,
) -> WorkoutPlannerGraphState:
    """The state every planner run starts from (one-shot and durable threads alike)."""
    started = time.time()
    return {
        "user_id": request.user_id,
        "trace_id": trace_id,
        "request": request,
        "goal_interpretation": {},
        "context": None,
        "retrieved_exercises": [],
        "generated_plan": None,
        "validation_result": None,
        "repair_attempts": 0,
        "max_repairs": max_repairs,
        "is_finalized": False,
        "errors": [],
        "telemetry_events": [],
        "start_time": started,
        "deadline": started + (deadline_ms / 1000.0),
        "review_decision": None,
        "review_feedback": [],
        "revision_count": 0,
        "max_revisions": max_revisions,
    }
