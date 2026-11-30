"""Application entry point: `uvicorn onusfit_ai.main:app`."""

import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from onusfit_ai import __version__
from onusfit_ai.features.coach.presentation import router as coach_router
from onusfit_ai.features.knowledge.presentation import router as knowledge_router
from onusfit_ai.features.mcp.application.a2a import A2AMediator
from onusfit_ai.features.mcp.dependencies import get_mcp_config
from onusfit_ai.features.mcp.presentation import router as mcp_router
from onusfit_ai.features.mcp.presentation.server import get_fitonus_mcp_server
from onusfit_ai.features.meals.application.multimodal import analyze_multimodal_meal
from onusfit_ai.features.meals.domain.multimodal import (
    AnalyzeMultimodalMealRequest,
    MultimodalContextHint,
)
from onusfit_ai.features.meals.presentation import router as meals_router
from onusfit_ai.features.speech.presentation import router as speech_router
from onusfit_ai.features.workout_planner.application.context import AssembledWorkoutContext
from onusfit_ai.features.workout_planner.application.generator import WorkoutPlanGenerator
from onusfit_ai.features.workout_planner.application.graph.state import CHECKPOINT_STATE_TYPES
from onusfit_ai.features.workout_planner.domain.contracts import (
    ExperienceLevel,
    WeeklyWorkoutSchedule,
    WorkoutAdaptationRequest,
    WorkoutEnvironment,
    WorkoutGenerationRequest,
    WorkoutGoal,
)
from onusfit_ai.features.workout_planner.domain.safety import WorkoutSafetyValidator
from onusfit_ai.features.workout_planner.presentation import router as workout_planner_router
from onusfit_ai.features.workout_planner.presentation import (
    threads_router as workout_plan_threads_router,
)
from onusfit_ai.shared.checkpointing.runtime import (
    start_checkpoint_runtime,
    stop_checkpoint_runtime,
)
from onusfit_ai.shared.config import Settings, configuration_problems, get_settings, is_production
from onusfit_ai.shared.config.checkpointing import checkpoint_problems, read_checkpoint_settings
from onusfit_ai.shared.contracts.brand import PRODUCT_NAME
from onusfit_ai.shared.contracts.common import AudioInput, ImageInput, ModelSelection
from onusfit_ai.shared.errors import register_error_handlers
from onusfit_ai.shared.health import router as health_router
from onusfit_ai.shared.health import set_shutting_down
from onusfit_ai.shared.langsmith.middleware import LangSmithTracingMiddleware
from onusfit_ai.shared.langsmith.setup import setup_langsmith_from_env, shutdown_langsmith
from onusfit_ai.shared.logging import configure_logging, log_event
from onusfit_ai.shared.observability import RequestObservabilityMiddleware
from onusfit_ai.shared.observability.router import router as observability_router
from onusfit_ai.shared.request_limits import MAX_REQUEST_BODY_BYTES, RequestBodyLimitMiddleware
from onusfit_ai.shared.tools import (
    close_shared_http_client,
    set_multi_agent_providers,
    set_shared_mcp_server,
)

logger = logging.getLogger("onusfit_ai.main")


class _WorkoutPlannerPortAdapter:
    """Composition-root adapter bridging Coach WorkoutAgent to Phase 11 WorkoutPlanner."""

    def __init__(self) -> None:
        self._generator = WorkoutPlanGenerator()

    async def generate_preview_plan(
        self,
        *,
        user_id: str,
        goal: str,
        experience_level: str,
        available_equipment: list[str],
        days_per_week: int,
        session_duration_minutes: int,
        physical_limitations: list[str],
        language: str,
        recent_performance: dict[str, float],
        rag_context: list[str],
    ) -> dict[str, object]:
        try:
            goal_enum = WorkoutGoal(goal)
        except ValueError:
            goal_enum = WorkoutGoal.GENERAL_FITNESS
        try:
            level_enum = ExperienceLevel(experience_level)
        except ValueError:
            level_enum = ExperienceLevel.INTERMEDIATE

        req = WorkoutGenerationRequest(
            user_id=user_id,
            goal=goal_enum,
            experience_level=level_enum,
            available_equipment=available_equipment or ["bodyweight"],
            days_per_week=max(1, min(7, days_per_week)),
            session_duration_minutes=max(15, min(120, session_duration_minutes)),
            physical_limitations=list(physical_limitations),
            language=language,
            rag_context=list(rag_context),
            recent_performance=dict(recent_performance),
        )
        ctx = AssembledWorkoutContext(
            user_id=user_id,
            goal=req.goal,
            experience_level=req.experience_level,
            available_equipment=req.available_equipment,
            days_per_week=req.days_per_week,
            session_duration_minutes=req.session_duration_minutes,
            environment=WorkoutEnvironment.HOME
            if req.available_equipment == ["bodyweight"]
            else WorkoutEnvironment.GYM,
            physical_limitations=req.physical_limitations,
            target_muscles=[],
            preferred_exercises=[],
            excluded_exercises=[],
            language=req.language,
            rag_knowledge_excerpts=req.rag_context,
        )
        plan, val = await self._generator.generate_workout_plan(req, ctx, llm=None)
        return {
            "preview_only": True,
            "plan": plan.model_dump(),
            "validation": val.model_dump(),
        }

    async def adapt_preview_plan(
        self,
        *,
        user_id: str,
        current_plan: dict[str, object],
        feedback: str,
        recovery_score: float | None,
        reduced_duration_minutes: int | None,
        new_equipment: list[str] | None,
        language: str,
    ) -> dict[str, object]:
        parsed_plan = WeeklyWorkoutSchedule.model_validate(current_plan)
        req = WorkoutAdaptationRequest(
            user_id=user_id,
            current_plan=parsed_plan,
            user_feedback=feedback,
            recovery_score=recovery_score,
            reduced_duration_minutes=reduced_duration_minutes,
            new_equipment=new_equipment,
            difficulty_feedback="too_hard"
            if (recovery_score is not None and recovery_score < 45)
            else None,
            language=language,
        )
        adapted, val = self._generator.adapt_workout_plan(req, llm=None)
        return {
            "preview_only": True,
            "plan": adapted.model_dump(),
            "validation": val.model_dump(),
        }

    def check_medical_red_flags(
        self, limitations: list[str], user_notes: str | None = None
    ) -> list[str]:
        return WorkoutSafetyValidator.check_medical_red_flags(limitations, user_notes)


class _MultimodalMealPortAdapter:
    """Composition-root adapter bridging Coach NutritionAgent to Phase 15 multimodal workflow."""

    async def analyze_meal_attachment(
        self,
        *,
        user_id: str,
        transcript: str | None,
        image_mime_type: str | None,
        image_base64: str | None,
        audio_mime_type: str | None,
        audio_base64: str | None,
        diet_type: str | None,
        model_primary: str,
        model_fallback: str | None,
        deadline_ms: int,
        trace_id: str,
        llm: object,
    ) -> dict[str, object]:
        img = (
            ImageInput(mime_type=image_mime_type, base64=image_base64)
            if image_mime_type and image_base64
            else None
        )
        aud = (
            AudioInput(mime_type=audio_mime_type, base64=audio_base64)
            if audio_mime_type and audio_base64
            else None
        )
        hint = MultimodalContextHint(dietary_goal=diet_type) if diet_type else None
        req = AnalyzeMultimodalMealRequest(
            image=img,
            audio=aud,
            transcript=transcript,
            context=hint,
            model=ModelSelection(primary=model_primary, fallback=model_fallback),
            deadline_ms=max(1000, min(30_000, deadline_ms)),
        )
        res = await analyze_multimodal_meal(
            req,
            llm,  # type: ignore[arg-type]
            trace_id=trace_id,
            user_id=user_id,
            record_llm_metrics=False,
        )
        return res.model_dump(by_alias=True)


def run_startup_checks() -> None:
    """Validate the environment and start logging; raise RuntimeError if it must not start.

    Production refuses to start with a bad configuration, so a broken deploy shows up as a failed
    deploy instead of a healthy-looking service that answers 503 to everything. An unparsable
    setting is fatal everywhere (every request would fail). Messages name variables only; values
    (secrets, keys) are never printed.
    """
    try:
        settings: Settings | None = get_settings()
    except ValueError:
        settings = None
    configure_logging(
        settings.log_level if settings else "INFO", settings.log_format if settings else "json"
    )

    problems = configuration_problems()
    fatal = settings is None or is_production(settings)
    if problems and fatal:
        for problem in problems:
            log_event(
                logger,
                "config.invalid",
                level=logging.ERROR,
                message=f"invalid configuration: {problem}",
            )
        raise RuntimeError("Invalid configuration: " + "; ".join(problems))
    for problem in problems:  # development: keep going, but say what will not work
        log_event(
            logger, "config.warning", level=logging.WARNING, message=f"configuration: {problem}"
        )
    if settings:
        log_event(
            logger,
            "service.starting",
            message="starting onusfit-ai-backend",
            version=__version__,
            environment=settings.environment,
            logFormat=settings.log_format,
            geminiKeyConfigured=bool(settings.gemini_api_key),  # presence only, never the value
            serviceSecretConfigured=bool(settings.service_jwt_secret),
        )
        # After the checks above: an unsafe LangSmith setup has already stopped a production start;
        # elsewhere any LangSmith problem leaves tracing off.
        setup_langsmith_from_env(os.environ, environment=settings.environment)


async def start_checkpointing() -> None:
    """Open the workflow checkpoint store when it is enabled and correctly configured (Phase 05).

    Never connects at startup: the pool opens lazily and the schema is verified on first use, so an
    unreachable checkpoint database never stops the rest of the AI service from serving.
    """
    try:
        settings = get_settings()
    except ValueError:
        return
    if checkpoint_problems(os.environ, environment=settings.environment):
        return  # production already refused to start; development logged the problem as a warning
    await start_checkpoint_runtime(
        read_checkpoint_settings(os.environ, environment=settings.environment),
        allowed_types=CHECKPOINT_STATE_TYPES,
        production=is_production(settings),
    )


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Runs when uvicorn starts the app (a plain `TestClient(app)` does not run it)."""
    set_shutting_down(False)
    run_startup_checks()
    await start_checkpointing()
    try:
        yield
    finally:
        set_shutting_down(True)
        await shutdown_langsmith()  # bounded: sends queued traces for at most a few seconds
        await stop_checkpoint_runtime()
        await close_shared_http_client()


def create_app() -> FastAPI:
    """Create and configure the FastAPI application instance.

    Wires error handlers, observability middleware, and mounts feature routers.
    API documentation endpoints (Swagger/ReDoc) are disabled because this is a private
    internal service invoked exclusively by the Node.js backend.
    """
    app = FastAPI(
        title=f"{PRODUCT_NAME} AI Backend",
        version=__version__,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )
    register_error_handlers(app)
    # Middleware added last is outermost: the body limit sits inside observability, so a refused
    # request is still logged with its correlation ids. LangSmith is innermost: it reads the ids the
    # observability middleware binds, and never traces a request the body limit refused.
    app.add_middleware(LangSmithTracingMiddleware)
    app.add_middleware(RequestBodyLimitMiddleware, max_bytes=MAX_REQUEST_BODY_BYTES)
    # Observability middleware wraps requests to bind correlation IDs into contextvars for logging.
    app.add_middleware(RequestObservabilityMiddleware)

    # Mount modular feature routers
    app.include_router(health_router)
    app.include_router(observability_router)
    app.include_router(coach_router)
    app.include_router(meals_router)
    app.include_router(speech_router)
    app.include_router(knowledge_router)
    app.include_router(workout_planner_router)
    app.include_router(workout_plan_threads_router)
    app.include_router(mcp_router)

    # Wire in-process MCP server and Phase 13 multi-agent providers. The server is built from the
    # environment settings (timeouts, limits); its data tools use the request-bound tools client.
    try:
        mcp_config = get_mcp_config(get_settings())
    except ValueError:
        mcp_config = None  # a malformed setting is reported by the startup checks in `lifespan`
    mcp_srv = get_fitonus_mcp_server(config=mcp_config)
    set_shared_mcp_server(mcp_srv)
    set_multi_agent_providers(
        a2a_factory=A2AMediator,
        workout_planner_factory=_WorkoutPlannerPortAdapter,
        multimodal_meal_factory=_MultimodalMealPortAdapter,
    )

    return app


app = create_app()
