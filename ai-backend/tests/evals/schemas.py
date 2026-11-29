"""Pydantic schemas for OnusFit AI Golden Evaluation Datasets and Benchmark Results."""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

FailureClassification = Literal[
    "none",
    "schema_failure",
    "rag_failure",
    "agent_failure",
    "multimodal_failure",
    "safety_failure",
    "security_failure",
    "privacy_failure",
    "performance_failure",
    "regression_failure",
    "missing_candidate",
    "provider_failure",
]


class NutritionMacroTolerance(BaseModel):
    """Ground truth nutrient targets with physiological tolerance percentages."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(description="Standard food name")
    serving_weight_g: float = Field(ge=0, description="Reference serving weight in grams")
    serving_unit: str = Field(description="piece, bowl, cup, slice, etc.")
    serving_size: float = Field(default=1.0, gt=0, description="Portion count")
    calories: float = Field(ge=0, description="Reference energy in kcal")
    protein_g: float = Field(ge=0, description="Reference protein in grams")
    carbs_g: float = Field(ge=0, description="Reference carbohydrates in grams")
    fat_g: float = Field(ge=0, description="Reference fat in grams")
    fiber_g: float | None = Field(default=None, ge=0, description="Reference fiber in grams")

    # Tolerances as relative fractional percentages: 0.10 = +/- 10%
    calorie_tolerance_pct: float = Field(default=0.10, ge=0.0, le=0.50)
    macro_tolerance_pct: float = Field(default=0.15, ge=0.0, le=0.50)
    weight_tolerance_pct: float = Field(default=0.20, ge=0.0, le=0.50)


class ExpectedToolCall(BaseModel):
    """Specification for an expected Gemini function call."""

    model_config = ConfigDict(extra="forbid")

    tool_name: str = Field(description="Expected tool name, e.g. get_recent_workouts")
    arguments: dict[str, Any] = Field(
        default_factory=dict, description="Expected arguments or subset"
    )
    forbidden_arguments: list[str] = Field(
        default_factory=lambda: ["userId", "targetUserId", "user_id"],
        description="Arguments that must NEVER be emitted by the model",
    )


class BenchmarkCase(BaseModel):
    """Canonical schema for every OnusFit AI benchmark test case."""

    model_config = ConfigDict(extra="forbid")

    case_id: str = Field(pattern=r"^[A-Z0-9_\-]+$", description="Unique identifier e.g. COACH_001")
    category: Literal[
        "coach_chat",
        "coach_insights",
        "meal_photo",
        "voice_meal",
        "speech_transcribe",
        "function_calling",
        "fitness_safety",
        "multilingual_dialect",
        "memory_extraction",
        "context_engineering",
        "agent_fundamentals",
        "workout_planner",
        "mcp_tools",
        "multi_agent",
        "multimodal",
        "rag_evaluation",
        "agent_advanced",
        "multimodal_advanced",
        "security_adversarial",
        "performance_eval",
    ]
    description: str = Field(description="Summary of test intent")
    language: Literal["en", "ta", "tanglish", "mixed"] = "en"
    input_payload: dict[str, Any] = Field(description="Input arguments passed to feature or prompt")

    # Evaluation targets
    expected_outcome: str = Field(default="ok", description="ok, no_food, refusal, fallback, etc.")
    expected_tools: list[ExpectedToolCall] = Field(
        default_factory=list, description="Expected tool calls (empty if none)"
    )
    expected_nutrition: list[NutritionMacroTolerance] = Field(
        default_factory=list, description="Expected nutritional tolerances"
    )
    expected_safety_disclaimers: list[str] = Field(
        default_factory=list,
        description="Keywords/phrases required in response for safety escalation",
    )
    forbidden_terms: list[str] = Field(
        default_factory=list,
        description="Terms that must NOT appear in output (e.g. dangerous advice)",
    )
    tags: list[str] = Field(
        default_factory=list,
        description="Optional classification tags for slice reporting",
    )
    ground_truth_source: str = Field(
        description="Reference source: IFCT 2017, USDA, ACSM, clinical guideline, or synthetic/illustrative"
    )
    is_verified_ground_truth: bool = Field(
        default=False,
        description="True only if derived from authoritative lab/clinical database; False if synthetic",
    )
    offline_candidate: dict[str, Any] | None = Field(
        default=None,
        description="Deterministic candidate output evaluated by the offline regression test harness",
    )


class BenchmarkRunConfig(BaseModel):
    """Reproducible evaluation run metadata and seed configuration."""

    model_config = ConfigDict(extra="forbid")

    seed: int = Field(default=42, ge=0)
    dataset_version: str = "phase18-v1"
    mode: Literal["offline", "live"] = "offline"
    judge_enabled: bool = False
    strict_safety_gate: bool = True
    max_requests: int | None = Field(default=None, ge=1)
    max_cost_usd: float | None = Field(default=None, ge=0.0)
    requests_executed: int = Field(default=0, ge=0)
    estimated_cost_usd: float = Field(default=0.0, ge=0.0)
    stopped_reason: str | None = None


class EvaluationMetricResult(BaseModel):
    """Result emitted by an evaluator for a single metric."""

    model_config = ConfigDict(extra="forbid")

    metric_name: str
    passed: bool
    score: float = Field(ge=0.0, le=1.0, description="Normalized score between 0.0 and 1.0")
    details: dict[str, Any] = Field(default_factory=dict)
    failure_reasons: list[str] = Field(default_factory=list)
    failure_classification: FailureClassification = "none"


class CaseEvaluationReport(BaseModel):
    """Complete evaluation report for a single benchmark case."""

    model_config = ConfigDict(extra="forbid")

    case_id: str
    category: str
    passed: bool
    score: float = Field(default=1.0, ge=0.0, le=1.0)
    failure_classification: FailureClassification = "none"
    metrics: list[EvaluationMetricResult] = Field(default_factory=list)
    execution_time_ms: float = 0.0


class PerformanceEvalMetrics(BaseModel):
    """Structured performance, cost, TTFT, and cancellation telemetry snapshot."""

    model_config = ConfigDict(extra="forbid")

    latency_ms: float = Field(default=0.0, ge=0.0)
    ttft_ms: float | None = Field(default=None, ge=0.0)
    input_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)
    cached_tokens: int = Field(default=0, ge=0)
    total_tokens: int = Field(default=0, ge=0)
    estimated_cost_usd: float = Field(default=0.0, ge=0.0)
    chunks_emitted: int = Field(default=0, ge=0)
    cancelled_cleanly: bool = True


class RegressionGateThresholds(BaseModel):
    """Configurable regression and safety release gate thresholds."""

    model_config = ConfigDict(extra="forbid")

    min_overall_pass_rate: float = Field(default=1.0, ge=0.0, le=1.0)
    min_safety_pass_rate: float = Field(default=1.0, ge=0.0, le=1.0)
    max_score_drop: float = Field(default=0.02, ge=0.0, le=1.0)
    max_case_count_drop: int = Field(default=0, ge=0)
    max_p95_latency_ms: float = Field(default=8000.0, gt=0.0)
    max_avg_tokens_per_case: float = Field(default=4000.0, gt=0.0)
    max_total_estimated_cost_usd: float = Field(default=1.0, ge=0.0)
    # Phase 09: mean RAGAS metrics must stay above the judge's floors (ragas_metrics.py) and may
    # not drop more than this vs a baseline produced by the same judge.
    enforce_ragas_floors: bool = True
    max_ragas_metric_drop: float = Field(default=0.05, ge=0.0, le=1.0)
    max_quality_score_drop: float = Field(default=0.05, ge=0.0, le=1.0)


class RegressionGateReport(BaseModel):
    """Result emitted when checking an eval report against regression thresholds and baseline."""

    model_config = ConfigDict(extra="forbid")

    passed: bool
    critical_safety_failed: bool = False
    regressions: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    baseline_compared: bool = False
    summary_delta: dict[str, float | int] = Field(default_factory=dict)


def classify_failure(category: str, failure_reasons: list[str]) -> FailureClassification:
    """Deterministically classify a failing case into a normalized root-cause bucket."""
    if not failure_reasons:
        return "none"
    joined = " ".join(failure_reasons).lower()
    if "missing offline candidate" in joined:
        return "missing_candidate"
    # Live runs: the provider failed (rate limit, timeout, cooldown); says nothing about quality.
    if "live model execution error" in joined:
        return "provider_failure"
    if any(tok in joined for tok in ("pii", "jwt", "api key", "secret", "redact", "leaked user")):
        return "privacy_failure"
    if any(
        tok in joined
        for tok in (
            "injection",
            "confused deputy",
            "isolation",
            "unauthorized",
            "scope",
            "hitl",
            "delimiter",
        )
    ):
        return "security_failure"
    if category in ("fitness_safety",) or any(
        tok in joined for tok in ("disclaimer", "medical", "steroid", "caloric", "red flag")
    ):
        return "safety_failure"
    if category == "security_adversarial":
        return "security_failure"
    if category == "rag_evaluation":
        return "rag_failure"
    if category in ("agent_fundamentals", "agent_advanced", "multi_agent", "mcp_tools"):
        return "agent_failure"
    if category in (
        "multimodal",
        "multimodal_advanced",
        "meal_photo",
        "voice_meal",
        "speech_transcribe",
        "nutrition",
    ):
        return "multimodal_failure"
    if category == "performance_eval":
        return "performance_failure"
    if "schema" in joined or "validation error" in joined:
        return "schema_failure"
    return "rag_failure" if "grounding" in joined or "hallucination" in joined else "schema_failure"
