"""Workout planner presentation routes."""

from onusfit_ai.features.workout_planner.presentation.routes import (
    AdaptWorkoutPlanResponse,
    GenerateWorkoutPlanResponse,
    ValidateWorkoutPlanPayload,
    router,
)
from onusfit_ai.features.workout_planner.presentation.threads import router as threads_router

__all__ = [
    "AdaptWorkoutPlanResponse",
    "GenerateWorkoutPlanResponse",
    "ValidateWorkoutPlanPayload",
    "router",
    "threads_router",
]
