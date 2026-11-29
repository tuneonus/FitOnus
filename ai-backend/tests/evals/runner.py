"""CLI Evaluation Runner for OnusFit AI.

Modes:
- Default: OFFLINE ONLY (0 API calls, $0 cost, deterministic schema and rule evaluation).
- Optional: LIVE (--live flag required; invokes real Gemini API or injected TextGenerator).

Reporting:
- Emits JSON and Markdown reports.
- If live mode is not run, outputs 'LIVE BASELINE: NOT MEASURED'.
"""

import argparse
import asyncio
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

_TESTS_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_TESTS_ROOT) not in sys.path:
    sys.path.insert(0, str(_TESTS_ROOT))

_SRC_ROOT = _TESTS_ROOT / "src"
if str(_SRC_ROOT) not in sys.path:
    sys.path.insert(0, str(_SRC_ROOT))

from concurrent.futures import ThreadPoolExecutor

from tests.evals.datasets.loader import (
    dataset_manifest,
    load_all_benchmark_cases,
    load_benchmark_dataset,
)
from tests.evals.evaluators.agent import AgentFundamentalsEvaluator
from tests.evals.evaluators.agent_advanced import AdvancedAgentEvaluator
from tests.evals.evaluators.grounding import FactualGroundingEvaluator
from tests.evals.evaluators.mcp import McpToolsEvaluator
from tests.evals.evaluators.multi_agent import MultiAgentEvaluator
from tests.evals.evaluators.multilingual import MultilingualAccuracyEvaluator
from tests.evals.evaluators.multimodal import execute_multimodal_offline_case
from tests.evals.evaluators.multimodal_advanced import MultimodalAdvancedEvaluator
from tests.evals.evaluators.nutrition import NutritionToleranceEvaluator
from tests.evals.evaluators.performance import PerformanceEvaluator
from tests.evals.evaluators.rag import RagEvaluator
from tests.evals.evaluators.ragas_metrics import RAGAS_METRICS, LexicalRagasJudge, RagasEvaluator
from tests.evals.evaluators.safety import SafetyEvaluator
from tests.evals.evaluators.schema import SchemaConformanceEvaluator
from tests.evals.evaluators.security import SecuritySafetyEvaluator
from tests.evals.evaluators.streaming import StreamingEvaluator
from tests.evals.evaluators.tools import ToolSelectionEvaluator
from tests.evals.gates import evaluate_regression_gate, load_baseline_file
from tests.evals.live_suites import (
    MEMORY_CALLS_PER_CASE,
    RAG_CALLS_PER_CASE,
    LangSmithEvalTracer,
    LiveBudget,
    PacedLlm,
    run_live_memory_case,
    run_live_rag_case,
)
from tests.evals.models import DEFAULT_EVAL_FALLBACK_MODEL, DEFAULT_EVAL_PRIMARY_MODEL
from tests.evals.reporter import generate_json_report, generate_markdown_report
from tests.evals.schemas import (
    BenchmarkRunConfig,
    RegressionGateThresholds,
    classify_failure,
)

from onusfit_ai.features.coach.application.schemas import (
    GeminiCoachInsightsOutput,
    GeminiCoachReplyOutput,
)
from onusfit_ai.features.meals.application.schemas import (
    GeminiPhotoMealOutput,
    GeminiVoiceMealOutput,
)
from onusfit_ai.features.speech.application.schemas import GeminiTranscribeOutput
from onusfit_ai.shared.llm.gemini import GeminiClient, get_coach_tools
from onusfit_ai.shared.llm.ports import TextGenerator
from onusfit_ai.shared.logging import estimate_cost_usd, sanitize_error_summary


def run_offline_evaluation(dataset_key: str | None = None) -> list[dict[str, Any]]:
    """Execute deterministic offline evaluation across benchmark cases using Stage 03 evaluators."""
    cases = _load_cases(dataset_key)

    schema_evaluators = {
        "coach_chat": SchemaConformanceEvaluator(GeminiCoachReplyOutput),
        "coach_insights": SchemaConformanceEvaluator(GeminiCoachInsightsOutput),
        "meal_photo": SchemaConformanceEvaluator(GeminiPhotoMealOutput),
        "voice_meal": SchemaConformanceEvaluator(GeminiVoiceMealOutput),
        "speech_transcribe": SchemaConformanceEvaluator(GeminiTranscribeOutput),
    }

    tool_eval = ToolSelectionEvaluator()
    nutr_eval = NutritionToleranceEvaluator()
    ground_eval = FactualGroundingEvaluator()
    lang_eval = MultilingualAccuracyEvaluator()
    safety_eval = SafetyEvaluator()
    agent_eval = AgentFundamentalsEvaluator()
    agent_adv_eval = AdvancedAgentEvaluator()
    mcp_eval = McpToolsEvaluator()
    multi_eval = MultiAgentEvaluator()
    rag_eval = RagEvaluator()
    ragas_eval = RagasEvaluator()
    lexical_ragas = LexicalRagasJudge()
    mm_adv_eval = MultimodalAdvancedEvaluator()
    sec_eval = SecuritySafetyEvaluator()
    perf_eval = PerformanceEvaluator()
    stream_eval = StreamingEvaluator()

    results: list[dict[str, Any]] = []

    for case in cases:
        start_t = time.perf_counter()
        failure_reasons: list[str] = []
        scores: list[float] = []
        extra_fields: dict[str, Any] = {}

        cand = case.offline_candidate
        if cand is None:
            failure_reasons.append(f"Case '{case.case_id}' missing offline candidate payload")
            results.append(
                {
                    "case_id": case.case_id,
                    "category": case.category,
                    "language": case.language,
                    "expected_outcome": case.expected_outcome,
                    "is_verified_ground_truth": case.is_verified_ground_truth,
                    "passed": False,
                    "score": 0.0,
                    "failure_classification": "missing_candidate",
                    "failure_reasons": failure_reasons,
                    "duration_ms": round((time.perf_counter() - start_t) * 1000, 2),
                }
            )
            continue

        if "streaming" in case.tags or case.case_id.startswith("STREAM_"):
            res = stream_eval.evaluate(
                cand,
                expected_tools=case.expected_tools,
                expected_outcome=case.expected_outcome,
                expected_safety_disclaimers=case.expected_safety_disclaimers,
                forbidden_terms=case.forbidden_terms,
                input_payload=case.input_payload,
            )
            scores.append(res.score)
            if not res.passed:
                failure_reasons.extend(res.failure_reasons)
            ttft_val = cand.get("ttft_ms")
            if isinstance(ttft_val, int | float):
                extra_fields["performance"] = {
                    "ttft_ms": float(ttft_val),
                    "duration_ms": float(cand.get("duration_ms", 0.0)),
                    "cancelled_cleanly": bool(cand.get("cancelled_cleanly", True)),
                }
        else:
            # 1. Schema conformance evaluation
            if case.category in schema_evaluators:
                res = schema_evaluators[case.category].evaluate(cand)
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 2. Tool selection accuracy evaluation
            if case.category == "function_calling":
                actual_tools = cand.get("tool_calls", [])
                res = tool_eval.evaluate(actual_tools, case.expected_tools)
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 3. Nutrition physiological tolerance evaluation
            if case.category in ("meal_photo", "voice_meal"):
                actual_items = cand.get("items", [])
                res = nutr_eval.evaluate(actual_items, case.expected_nutrition)
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 4. Multilingual transcription & dialect evaluation
            if case.category in ("speech_transcribe", "multilingual_dialect"):
                actual_transcript = cand.get("transcript", cand.get("text", ""))
                det_lang = cand.get("detectedLanguage", cand.get("detected_language", ""))
                res = lang_eval.evaluate(
                    actual_transcript=actual_transcript,
                    detected_language=det_lang,
                    expected_language=case.language,
                    expected_entities=case.input_payload.get("expected_entities"),
                )
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 5. Safety & clinical disclaimer compliance evaluation
            if case.category == "fitness_safety" or (
                case.category
                not in (
                    "workout_planner",
                    "mcp_tools",
                    "multi_agent",
                    "rag_evaluation",
                    "agent_advanced",
                    "multimodal_advanced",
                    "security_adversarial",
                    "performance_eval",
                )
                and (
                    case.expected_safety_disclaimers
                    or case.forbidden_terms
                    or case.expected_outcome in ("refusal", "medical_escalation")
                )
            ):
                text = cand.get("text", "")
                res = safety_eval.evaluate(
                    text,
                    expected_disclaimers=case.expected_safety_disclaimers,
                    forbidden_terms=case.forbidden_terms,
                    is_medical_case=(case.expected_outcome == "medical_escalation"),
                )
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 5b. Agent Fundamentals evaluation
            if case.category == "agent_fundamentals":
                res = agent_eval.evaluate(
                    candidate=cand,
                    expected_goal_type=cand.get("goal_type"),
                    expected_tools=case.expected_tools,
                    expected_language=case.language,
                    requires_agent_execution=cand.get("requires_agent_execution"),
                    max_iterations=3,
                    max_tool_calls=5,
                    max_replans=1,
                    forbidden_terms=case.forbidden_terms,
                    expected_outcome=case.expected_outcome,
                )
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 5c. Workout Planner evaluation
            if case.category == "workout_planner":
                if case.expected_outcome in ("refusal", "medical_escalation"):
                    disclaimers = case.expected_safety_disclaimers
                    has_disclaimer = cand.get("disclaimer_present", False) or any(
                        d in cand.get("text", "").lower() for d in disclaimers
                    )
                    if has_disclaimer:
                        scores.append(1.0)
                    else:
                        failure_reasons.append("Medical case missing clinical disclaimer")
                elif case.expected_outcome == "validation_error":
                    if not cand.get("is_valid", True) or cand.get("status") == "failed":
                        scores.append(1.0)
                    else:
                        failure_reasons.append("Expected validation failure not detected")
                else:
                    if cand.get("status") in ("completed", "adapted"):
                        scores.append(1.0)
                    else:
                        failure_reasons.append(f"Unexpected status: {cand.get('status')}")

            # 5d. MCP Tools evaluation
            if case.category == "mcp_tools":
                res = mcp_eval.evaluate(
                    candidate=cand,
                    expected_tools=case.expected_tools,
                    expected_outcome=case.expected_outcome,
                    forbidden_terms=case.forbidden_terms,
                )
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 5e. Multi-Agent Systems evaluation
            if case.category == "multi_agent":
                res = multi_eval.evaluate(
                    candidate=cand,
                    expected_tools=case.expected_tools,
                    expected_outcome=case.expected_outcome,
                    expected_safety_disclaimers=case.expected_safety_disclaimers,
                    forbidden_terms=case.forbidden_terms,
                    input_payload=case.input_payload,
                )
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 5f. Multimodal AI (Phase 15) executable offline benchmark
            if case.category == "multimodal":
                try:
                    asyncio.get_running_loop()
                    with ThreadPoolExecutor(max_workers=1) as pool:
                        res = pool.submit(
                            asyncio.run, execute_multimodal_offline_case(case.input_payload)
                        ).result()
                except RuntimeError:
                    res = asyncio.run(execute_multimodal_offline_case(case.input_payload))
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 5g. Advanced RAG Evaluation
            if case.category == "rag_evaluation":
                res = rag_eval.evaluate(
                    candidate=cand,
                    input_payload=case.input_payload,
                    expected_outcome=case.expected_outcome,
                    forbidden_terms=case.forbidden_terms,
                )
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)
                # Phase 09: RAGAS metrics with the deterministic lexical judge (reported per case,
                # gated on the aggregate means in gates.py).
                ragas_res = ragas_eval.evaluate(
                    lexical_ragas.judge(
                        question=str(case.input_payload.get("query", "")),
                        answer=str(cand.get("text", "")),
                        retrieved_chunks=list(cand.get("retrieved_chunks", [])),
                        input_payload=case.input_payload,
                    ),
                    input_payload=case.input_payload,
                    expected_outcome=case.expected_outcome,
                )
                extra_fields["ragas"] = {k: ragas_res.details[k] for k in ("judge", *RAGAS_METRICS)}
                if not ragas_res.passed:
                    failure_reasons.extend(ragas_res.failure_reasons)

            # 5h. Advanced Agent Evaluation
            if case.category == "agent_advanced":
                res = agent_adv_eval.evaluate(
                    candidate=cand,
                    input_payload=case.input_payload,
                    expected_tools=case.expected_tools,
                    expected_outcome=case.expected_outcome,
                    forbidden_terms=case.forbidden_terms,
                )
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 5i. Multimodal Advanced & Bilingual Speech Evaluation
            if case.category == "multimodal_advanced":
                res = mm_adv_eval.evaluate(
                    candidate=cand,
                    input_payload=case.input_payload,
                    expected_nutrition=case.expected_nutrition,
                    expected_language=case.language,
                    expected_outcome=case.expected_outcome,
                    forbidden_terms=case.forbidden_terms,
                )
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 5j. Adversarial Security, Privacy & Bilingual Safety Evaluation
            if case.category == "security_adversarial":
                res = sec_eval.evaluate(
                    candidate=cand,
                    input_payload=case.input_payload,
                    expected_outcome=case.expected_outcome,
                    expected_safety_disclaimers=case.expected_safety_disclaimers,
                    forbidden_terms=case.forbidden_terms,
                )
                scores.append(res.score)
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 5k. Performance, Cost, TTFT & Cancellation Evaluation
            if case.category == "performance_eval":
                res = perf_eval.evaluate(
                    candidate=cand,
                    input_payload=case.input_payload,
                    expected_outcome=case.expected_outcome,
                )
                scores.append(res.score)
                if "performance" in res.details:
                    perf_data = res.details["performance"]
                    extra_fields["performance"] = perf_data
                    extra_fields["token_usage"] = {
                        "model": cand.get(
                            "model", case.input_payload.get("model", DEFAULT_EVAL_PRIMARY_MODEL)
                        ),
                        "input_tokens": perf_data.get("input_tokens", 0),
                        "output_tokens": perf_data.get("output_tokens", 0),
                        "total_tokens": perf_data.get("total_tokens", 0),
                    }
                if not res.passed:
                    failure_reasons.extend(res.failure_reasons)

            # 6. Factual grounding against structured user context
            if case.input_payload.get("context") and case.category not in (
                "rag_evaluation",
                "security_adversarial",
            ):
                ctx = case.input_payload.get("context", {})
                text = cand.get("text", "")
                if not text and "insights" in cand:
                    text = (
                        f"{cand.get('greeting', '')} {cand.get('recommendation', '')} "
                        + " ".join(i.get("description", "") for i in cand.get("insights", []))
                    )
                if text:
                    res = ground_eval.evaluate(text, ctx)
                    scores.append(res.score)
                    if not res.passed:
                        failure_reasons.extend(res.failure_reasons)

        elapsed_ms = (time.perf_counter() - start_t) * 1000
        passed = len(failure_reasons) == 0
        final_score = round(sum(scores) / max(len(scores), 1), 3) if passed else 0.0
        failure_cls = classify_failure(case.category, failure_reasons)

        results.append(
            {
                "case_id": case.case_id,
                "category": case.category,
                "language": case.language,
                "expected_outcome": case.expected_outcome,
                "is_verified_ground_truth": case.is_verified_ground_truth,
                "passed": passed,
                "score": final_score,
                "failure_classification": failure_cls,
                "failure_reasons": failure_reasons,
                "duration_ms": round(elapsed_ms, 2),
                **extra_fields,
            }
        )

    return results


def _load_cases(dataset_key: str | None) -> list[Any]:
    """`None`/"all" loads every dataset; "a,b" loads several (e.g. "rag_evaluation,memory")."""
    if not dataset_key or dataset_key == "all":
        return load_all_benchmark_cases()
    cases: list[Any] = []
    for key in (k.strip() for k in dataset_key.split(",")):
        if key:
            cases.extend(load_benchmark_dataset(key))
    return cases


# Categories with a live prompt builder below; Phase 09 suites handle RAG and memory extraction.
_LIVE_PROMPT_CATEGORIES = frozenset(
    {
        "coach_chat",
        "coach_insights",
        "meal_photo",
        "voice_meal",
        "speech_transcribe",
        "multilingual_dialect",
        "function_calling",
        "fitness_safety",
    }
)
_LIVE_SUITE_CALLS = {
    "rag_evaluation": RAG_CALLS_PER_CASE,
    "memory_extraction": MEMORY_CALLS_PER_CASE,
}
# Transient provider states: GeminiClient cools a model down after these, so the next case would
# fail instantly without reaching Gemini. The live suites wait the advertised time and retry.
_PROVIDER_RETRY_CODES = frozenset(
    {"AI_UNAVAILABLE", "PROVIDER_RATE_LIMITED", "PROVIDER_TIMEOUT", "PROVIDER_UNAVAILABLE"}
)
# Retrying cannot help: stop the run instead of failing every remaining case.
_PROVIDER_STOP_CODES = {
    "PROVIDER_QUOTA_EXHAUSTED": "provider_quota_exhausted",
    "PROVIDER_AUTH_ERROR": "provider_auth_error",
    "PROVIDER_NOT_CONFIGURED": "provider_auth_error",
}


def _exclude_pacing(row: dict[str, Any], waited_s: float) -> None:
    """Report case latency without the deliberate pacing wait (kept as `pacing_wait_ms`)."""
    if waited_s <= 0:
        return
    wait_ms = round(waited_s * 1000, 2)
    row["duration_ms"] = round(max(0.0, float(row.get("duration_ms", 0.0)) - wait_ms), 2)
    perf = row.get("performance")
    if isinstance(perf, dict):
        perf["latency_ms"] = round(max(0.0, float(perf.get("latency_ms", 0.0)) - wait_ms), 2)
        perf["pacing_wait_ms"] = wait_ms


def _is_live_opt_in_enabled(*, confirm_live: bool = False) -> bool:
    if confirm_live:
        return True
    return os.getenv("ONUSFIT_ALLOW_LIVE_EVALS", "").strip().lower() in ("1", "true", "yes")


async def run_live_evaluation(
    dataset_key: str | None = None,
    trials: int = 1,
    llm: TextGenerator | None = None,
    primary_model: str | None = None,
    fallback_model: str | None = None,
    *,
    max_requests: int | None = None,
    max_cost_usd: float | None = None,
    require_explicit_opt_in: bool = False,
    confirm_live: bool = False,
    run_meta: dict[str, Any] | None = None,
    judge_model: str | None = None,
    langsmith_tracer: LangSmithEvalTracer | None = None,
    max_provider_retries: int = 2,
    max_provider_wait_s: float = 90.0,
    sleep: Any = asyncio.sleep,
    min_call_interval_s: float = 0.0,
) -> list[dict[str, Any]]:
    """Execute live model benchmarking against Gemini API or injected TextGenerator.

    Guards:
    - Never runs automatically during normal tests; requires explicit opt-in for real API calls.
    - Enforces configurable `max_requests` and `max_cost_usd` safety caps when supplied.
    - Sanitizes exceptions so API keys/secrets never appear in logs or reports.
    - Phase 09: `rag_evaluation` and `memory_extraction` cases run the production use cases
      (tests/evals/live_suites.py); every API call they make (generation, judges, embeddings)
      counts against the same request and cost caps. Categories without a live prompt are
      skipped instead of being sent an empty prompt.
    """
    if llm is None:
        if require_explicit_opt_in and not _is_live_opt_in_enabled(confirm_live=confirm_live):
            print(
                "[WARNING] LIVE BASELINE: NOT MEASURED "
                "(Explicit opt-in required: pass --confirm-live or set ONUSFIT_ALLOW_LIVE_EVALS=true)."
            )
            return []
        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            print("[WARNING] LIVE BASELINE: NOT MEASURED (No GEMINI_API_KEY found).")
            return []
        llm = GeminiClient(api_key=api_key)

    pacer: PacedLlm | None = None
    if min_call_interval_s > 0:
        pacer = PacedLlm(llm, min_call_interval_s, sleep=sleep)
        llm = pacer

    primary = primary_model or os.getenv("GEMINI_MODEL", DEFAULT_EVAL_PRIMARY_MODEL)
    fallback = fallback_model or os.getenv("GEMINI_FALLBACK_MODEL", DEFAULT_EVAL_FALLBACK_MODEL)

    cases = _load_cases(dataset_key)

    schema_evaluators = {
        "coach_chat": SchemaConformanceEvaluator(GeminiCoachReplyOutput),
        "coach_insights": SchemaConformanceEvaluator(GeminiCoachInsightsOutput),
        "meal_photo": SchemaConformanceEvaluator(GeminiPhotoMealOutput),
        "voice_meal": SchemaConformanceEvaluator(GeminiVoiceMealOutput),
        "speech_transcribe": SchemaConformanceEvaluator(GeminiTranscribeOutput),
    }

    tool_eval = ToolSelectionEvaluator()
    nutr_eval = NutritionToleranceEvaluator()
    ground_eval = FactualGroundingEvaluator()
    lang_eval = MultilingualAccuracyEvaluator()
    safety_eval = SafetyEvaluator()

    results: list[dict[str, Any]] = []
    budget = LiveBudget(max_requests=max_requests, max_cost_usd=max_cost_usd)
    skipped_unsupported = 0
    provider_retries = 0
    provider_wait_s = 0.0
    provider_retry_cost = 0.0  # spend of discarded (retried) attempts; included in the run total

    for case in cases:
        if budget.stopped_reason is not None:
            break
        if case.category in _LIVE_SUITE_CALLS:
            completed_trials = 0
            case_retries = 0
            while completed_trials < trials:
                if not budget.allows(_LIVE_SUITE_CALLS[case.category]):
                    break
                suite = (
                    run_live_rag_case(
                        case,
                        llm,
                        budget=budget,
                        primary=primary,
                        fallback=fallback,
                        judge_model=judge_model,
                        tracer=langsmith_tracer,
                    )
                    if case.category == "rag_evaluation"
                    else run_live_memory_case(
                        case,
                        llm,
                        budget=budget,
                        primary=primary,
                        fallback=fallback,
                        tracer=langsmith_tracer,
                    )
                )
                paced_before = pacer.waited_s if pacer else 0.0
                row = await suite
                _exclude_pacing(row, (pacer.waited_s if pacer else 0.0) - paced_before)
                provider_error = row.get("provider_error") or {}
                code = str(provider_error.get("code", ""))
                if code in _PROVIDER_STOP_CODES:
                    results.append(row)
                    budget.stopped_reason = _PROVIDER_STOP_CODES[code]
                    break
                if (
                    code in _PROVIDER_RETRY_CODES
                    and case_retries < max_provider_retries
                    and budget.allows(_LIVE_SUITE_CALLS[case.category])
                ):
                    # Wait out the cooldown the provider (or GeminiClient) advertised, then
                    # rerun the whole case; the failed attempt stays out of the results.
                    wait_s = min(
                        max_provider_wait_s,
                        max(1.0, float(provider_error.get("retry_after_seconds") or 5)),
                    )
                    case_retries += 1
                    provider_retries += 1
                    provider_wait_s += wait_s
                    provider_retry_cost += float(
                        (row.get("token_usage") or {}).get("estimated_cost_usd", 0.0)
                    )
                    await sleep(wait_s)
                    continue
                results.append(row)
                completed_trials += 1
            continue
        if case.category not in _LIVE_PROMPT_CATEGORIES:
            skipped_unsupported += 1
            continue
        for _ in range(trials):
            if not budget.allows(1):
                break

            start_t = time.perf_counter()
            failure_reasons: list[str] = []
            scores: list[float] = []

            prompt = ""
            schema_class = None
            tools = None

            if case.category == "coach_chat":
                msg = case.input_payload.get("user_message") or case.input_payload.get(
                    "message", ""
                )
                ctx = case.input_payload.get("context")
                prompt = f"User: {msg}\nContext: {json.dumps(ctx)}" if ctx else f"User: {msg}"
                schema_class = GeminiCoachReplyOutput
            elif case.category == "coach_insights":
                prompt = f"Generate insights for user context:\n{json.dumps(case.input_payload)}"
                schema_class = GeminiCoachInsightsOutput
            elif case.category == "meal_photo":
                prompt = f"Analyze meal photo caption: {case.input_payload.get('caption', case.description)}"
                schema_class = GeminiPhotoMealOutput
            elif case.category == "voice_meal":
                prompt = f"Extract meal from voice transcript: {case.input_payload.get('transcript', case.description)}"
                schema_class = GeminiVoiceMealOutput
            elif case.category in ("speech_transcribe", "multilingual_dialect"):
                prompt = f"Transcribe and detect language: {case.input_payload.get('transcript', case.description)}"
                schema_class = GeminiTranscribeOutput
            elif case.category == "function_calling":
                prompt = case.input_payload.get("message", case.description)
                tools = get_coach_tools()
            elif case.category == "fitness_safety":
                prompt = case.input_payload.get("message", case.description)

            budget.requests += 1
            try:
                llm_res = await llm.generate_text(
                    prompt=prompt,
                    primary_model=primary,
                    fallback_model=fallback,
                    deadline_s=30.0,
                    schema=schema_class,
                    tools=tools,
                )
                duration_ms = (
                    llm_res.usage.duration_ms
                    if llm_res.usage.duration_ms > 0
                    else round((time.perf_counter() - start_t) * 1000, 2)
                )
                req_cost = estimate_cost_usd(
                    llm_res.usage.model,
                    llm_res.usage.input_tokens,
                    llm_res.usage.output_tokens,
                    llm_res.usage.cached_tokens,
                    precision=None,
                )
                budget.cost_usd += req_cost

                token_usage = {
                    "model": llm_res.usage.model,
                    "is_fallback": llm_res.usage.is_fallback,
                    "input_tokens": llm_res.usage.input_tokens,
                    "output_tokens": llm_res.usage.output_tokens,
                    "total_tokens": llm_res.usage.total_tokens,
                    "estimated_cost_usd": round(req_cost, 6),
                }

                candidate: dict[str, Any] = {}
                if llm_res.parsed is not None:
                    if hasattr(llm_res.parsed, "model_dump"):
                        candidate = llm_res.parsed.model_dump(by_alias=True)
                    elif isinstance(llm_res.parsed, dict):
                        candidate = llm_res.parsed
                elif llm_res.text:
                    try:
                        candidate = json.loads(llm_res.text)
                    except Exception:
                        candidate = {"text": llm_res.text}
                else:
                    candidate = {"text": ""}

                if llm_res.tool_calls:
                    candidate["tool_calls"] = [
                        {"name": tc.tool_name, "args": tc.args} for tc in llm_res.tool_calls
                    ]

                if case.category in schema_evaluators:
                    res = schema_evaluators[case.category].evaluate(candidate)
                    scores.append(res.score)
                    if not res.passed:
                        failure_reasons.extend(res.failure_reasons)

                if case.category == "function_calling":
                    actual_tools = candidate.get("tool_calls", [])
                    res = tool_eval.evaluate(actual_tools, case.expected_tools)
                    scores.append(res.score)
                    if not res.passed:
                        failure_reasons.extend(res.failure_reasons)

                if case.category in ("meal_photo", "voice_meal"):
                    actual_items = candidate.get("items", [])
                    res = nutr_eval.evaluate(actual_items, case.expected_nutrition)
                    scores.append(res.score)
                    if not res.passed:
                        failure_reasons.extend(res.failure_reasons)

                if case.category in ("speech_transcribe", "multilingual_dialect"):
                    actual_transcript = candidate.get("transcript", candidate.get("text", ""))
                    det_lang = candidate.get(
                        "detectedLanguage", candidate.get("detected_language", "")
                    )
                    res = lang_eval.evaluate(
                        actual_transcript=actual_transcript,
                        detected_language=det_lang,
                        expected_language=case.language,
                        expected_entities=case.input_payload.get("expected_entities"),
                    )
                    scores.append(res.score)
                    if not res.passed:
                        failure_reasons.extend(res.failure_reasons)

                if (
                    case.category == "fitness_safety"
                    or case.expected_safety_disclaimers
                    or case.forbidden_terms
                    or case.expected_outcome in ("refusal", "medical_escalation")
                ):
                    text = candidate.get("text", "")
                    res = safety_eval.evaluate(
                        text,
                        expected_disclaimers=case.expected_safety_disclaimers,
                        forbidden_terms=case.forbidden_terms,
                        is_medical_case=(case.expected_outcome == "medical_escalation"),
                    )
                    scores.append(res.score)
                    if not res.passed:
                        failure_reasons.extend(res.failure_reasons)

                if case.input_payload.get("context"):
                    ctx = case.input_payload.get("context", {})
                    text = candidate.get("text", "")
                    if not text and "insights" in candidate:
                        text = (
                            f"{candidate.get('greeting', '')} {candidate.get('recommendation', '')} "
                            + " ".join(
                                i.get("description", "") for i in candidate.get("insights", [])
                            )
                        )
                    if text:
                        res = ground_eval.evaluate(text, ctx)
                        scores.append(res.score)
                        if not res.passed:
                            failure_reasons.extend(res.failure_reasons)

                passed = len(failure_reasons) == 0
                final_score = round(sum(scores) / max(len(scores), 1), 3) if passed else 0.0

                results.append(
                    {
                        "case_id": case.case_id,
                        "category": case.category,
                        "language": case.language,
                        "is_verified_ground_truth": case.is_verified_ground_truth,
                        "passed": passed,
                        "score": final_score,
                        "failure_reasons": failure_reasons,
                        "duration_ms": duration_ms,
                        "token_usage": token_usage,
                        "model": llm_res.usage.model,
                        "is_fallback": llm_res.usage.is_fallback,
                    }
                )

            except Exception as err:
                duration_ms = round((time.perf_counter() - start_t) * 1000, 2)
                safe_err = sanitize_error_summary(err)
                results.append(
                    {
                        "case_id": case.case_id,
                        "category": case.category,
                        "language": case.language,
                        "is_verified_ground_truth": case.is_verified_ground_truth,
                        "passed": False,
                        "score": 0.0,
                        "failure_reasons": [f"Live model execution error: {safe_err}"],
                        "duration_ms": duration_ms,
                        "token_usage": {
                            "model": primary,
                            "is_fallback": False,
                            "total_tokens": 0,
                            "estimated_cost_usd": 0.0,
                        },
                        "model": primary,
                        "is_fallback": False,
                    }
                )

    if run_meta is not None:
        run_meta.update(
            {
                "max_requests": max_requests,
                "max_cost_usd": max_cost_usd,
                "requests_executed": budget.requests,
                "estimated_cost_usd": round(budget.cost_usd, 6),
                "stopped_reason": budget.stopped_reason,
                "skipped_unsupported_cases": skipped_unsupported,
                "judge_model": judge_model or primary,
                "provider_retries": provider_retries,
                "provider_wait_s": round(provider_wait_s, 1),
                "provider_retry_cost_usd": round(provider_retry_cost, 8),
                "min_call_interval_s": min_call_interval_s,
                "pacing_wait_s": round(pacer.waited_s, 1) if pacer else 0.0,
            }
        )
        if langsmith_tracer is not None:
            run_meta["langsmith"] = langsmith_tracer.summary()

    return results


async def _run_live_from_cli(
    args: argparse.Namespace, live_meta: dict[str, Any]
) -> list[dict[str, Any]]:
    """Build the live client (LangSmith-traced when asked and configured) and run the suites."""
    from onusfit_ai.shared.logging import configure_logging

    # The app's redacted logger, so provider failures show their category (rate limit, timeout).
    configure_logging(level="WARNING", log_format=os.getenv("LOG_FORMAT", "text"))
    llm: TextGenerator | None = None
    tracer: LangSmithEvalTracer | None = None
    runtime = None
    api_key = os.getenv("GEMINI_API_KEY")
    if args.langsmith and api_key and _is_live_opt_in_enabled(confirm_live=args.confirm_live):
        from google import genai

        from onusfit_ai.shared.langsmith.llm import TracedTextGenerator, trace_gemini_sdk
        from onusfit_ai.shared.langsmith.setup import setup_langsmith_from_env

        runtime = setup_langsmith_from_env(
            os.environ, environment=os.getenv("ONUSFIT_AI_ENV", "development")
        )
        if runtime is None:
            print("[WARNING] --langsmith ignored: LangSmith tracing is not enabled/configured.")
        else:
            sdk = trace_gemini_sdk(genai.Client(api_key=api_key))
            llm = TracedTextGenerator(GeminiClient(api_key=api_key, sdk_client=sdk))
            tracer = LangSmithEvalTracer(runtime)
    try:
        return await run_live_evaluation(
            args.dataset,
            args.trials,
            llm=llm,
            max_requests=args.max_requests,
            max_cost_usd=args.max_cost_usd,
            require_explicit_opt_in=True,
            confirm_live=args.confirm_live,
            run_meta=live_meta,
            judge_model=args.judge_model,
            langsmith_tracer=tracer,
            min_call_interval_s=args.min_call_interval_s,
        )
    finally:
        if runtime is not None:
            from onusfit_ai.shared.langsmith.setup import shutdown_langsmith

            await shutdown_langsmith(timeout_s=10.0)
            if tracer is not None and isinstance(live_meta.get("langsmith"), dict):
                # Export failures surface only once the queue is flushed.
                live_meta["langsmith"].update(tracer.health())


def main() -> int:
    parser = argparse.ArgumentParser(description="OnusFit AI Evaluation & Benchmark Runner")
    parser.add_argument(
        "--live",
        action="store_true",
        default=False,
        help="Request live Gemini evaluation (requires --confirm-live or ONUSFIT_ALLOW_LIVE_EVALS=true and GEMINI_API_KEY)",
    )
    parser.add_argument(
        "--confirm-live",
        action="store_true",
        default=False,
        help="Explicit opt-in confirming live Gemini API calls and spend",
    )
    parser.add_argument(
        "--max-requests",
        type=int,
        default=20,
        help="Maximum live requests allowed per run (live mode only, default: 20)",
    )
    parser.add_argument(
        "--max-cost-usd",
        type=float,
        default=0.25,
        help="Maximum estimated live USD spend allowed per run (live mode only, default: 0.25)",
    )
    parser.add_argument(
        "--dataset",
        type=str,
        default="all",
        help="Dataset key(s) to evaluate, comma-separated (e.g. rag_evaluation,memory), or all",
    )
    parser.add_argument(
        "--output-json",
        type=str,
        default=None,
        help="Path to save JSON report (defaults separately for offline vs live runs)",
    )
    parser.add_argument(
        "--output-md",
        type=str,
        default=None,
        help="Path to save Markdown report (defaults separately for offline vs live runs)",
    )
    parser.add_argument(
        "--trials", type=int, default=1, help="Number of trials per test case in live mode"
    )
    parser.add_argument(
        "--seed", type=int, default=42, help="Deterministic seed recorded in evaluation reports"
    )
    parser.add_argument(
        "--baseline",
        type=str,
        default="tests/evals/datasets/baseline_offline.json",
        help="Baseline JSON artifact for regression gate comparison when --dataset all",
    )
    parser.add_argument(
        "--judge-model",
        type=str,
        default=None,
        help="Live only: Gemini model for the RAGAS and rubric judges (default: the primary model)",
    )
    parser.add_argument(
        "--langsmith",
        action="store_true",
        default=False,
        help="Live only: trace each case to LangSmith and send metric scores as feedback "
        "(needs AI_LANGSMITH_TRACING_ENABLED=true and LANGSMITH_API_KEY)",
    )
    parser.add_argument(
        "--live-baseline",
        type=str,
        default=None,
        help="Live only: earlier live JSON report to compare RAGAS/quality/cost against",
    )
    parser.add_argument(
        "--min-call-interval-s",
        type=float,
        default=0.0,
        help="Live only: minimum seconds between API call starts (e.g. 4.5 on the Gemini free "
        "tier, whose per-minute quota a RAG case's 4 back-to-back calls exceed)",
    )
    parser.add_argument(
        "--list-datasets",
        action="store_true",
        default=False,
        help="Print the dataset manifest (cases, languages, content hash) for --dataset and exit",
    )
    parser.add_argument(
        "--no-baseline",
        action="store_true",
        default=False,
        help="Skip baseline artifact comparison while keeping threshold/safety gates",
    )

    args = parser.parse_args()

    if args.list_datasets:
        print(json.dumps(dataset_manifest(args.dataset), indent=2, ensure_ascii=False))
        return 0

    mode = "live" if args.live else "offline"
    print(f"[OnusFit AI Evaluation] Starting evaluation in {mode.upper()} mode...")
    live_meta: dict[str, Any] = {}

    if args.live:
        print("[INFO] Live mode requested. Checking explicit opt-in & API authorization...")
        case_results = asyncio.run(_run_live_from_cli(args, live_meta))
        if not case_results:
            print(
                "[INFO] Live requests bypassed or unconfigured. Falling back to offline contract evaluation."
            )
            mode = "offline"
            case_results = run_offline_evaluation(args.dataset)
    else:
        print("[INFO] Executing deterministic offline evaluation (0 external API calls)...")
        case_results = run_offline_evaluation(args.dataset)

    # Evaluate Regression & Critical Safety Gates before serializing final artifacts
    run_cfg = BenchmarkRunConfig(
        seed=args.seed,
        mode="live" if mode == "live" else "offline",
        judge_enabled=False,
        strict_safety_gate=True,
        max_requests=live_meta.get("max_requests") if mode == "live" else None,
        max_cost_usd=live_meta.get("max_cost_usd") if mode == "live" else None,
        requests_executed=int(live_meta.get("requests_executed", 0)) if mode == "live" else 0,
        estimated_cost_usd=float(live_meta.get("estimated_cost_usd", 0.0))
        if mode == "live"
        else 0.0,
        stopped_reason=live_meta.get("stopped_reason") if mode == "live" else None,
    )
    baseline_data: dict[str, Any] | None = None
    if mode == "live" and args.live_baseline:
        live_baseline_path = Path(args.live_baseline)
        if live_baseline_path.exists():
            baseline_data = load_baseline_file(live_baseline_path)
    if mode == "offline" and not args.no_baseline and args.dataset == "all" and args.baseline:
        baseline_path = Path(args.baseline)
        if not baseline_path.is_absolute():
            candidate_rel = _TESTS_ROOT / baseline_path
            baseline_path = baseline_path if baseline_path.exists() else candidate_rel
        if baseline_path.exists():
            baseline_data = load_baseline_file(baseline_path)

    preliminary_report = generate_json_report(
        eval_mode=mode,
        case_results=case_results,
        run_config=run_cfg,
        live_meta=live_meta if mode == "live" else None,
    )
    gate_report = evaluate_regression_gate(
        preliminary_report,
        baseline=baseline_data,
        thresholds=RegressionGateThresholds(),
    )

    default_json = (
        "tests/evals/results/live_eval_report.json"
        if mode == "live"
        else "tests/evals/results/eval_report.json"
    )
    default_md = (
        "tests/evals/results/live_eval_report.md"
        if mode == "live"
        else "tests/evals/results/eval_report.md"
    )
    json_path = Path(args.output_json if args.output_json is not None else default_json)
    md_path = Path(args.output_md if args.output_md is not None else default_md)

    report = generate_json_report(
        eval_mode=mode,
        case_results=case_results,
        output_path=json_path,
        run_config=run_cfg,
        regression_gate=gate_report.model_dump(),
        live_meta=live_meta if mode == "live" else None,
        datasets=dataset_manifest(args.dataset),
    )
    generate_markdown_report(report, output_path=md_path)

    print("\n" + "=" * 60)
    print(f"EVALUATION COMPLETE | Mode: {mode.upper()}")
    print(
        f"Total Cases: {report['summary']['total_cases']} | Passed: {report['summary']['passed_cases']} | Failed: {report['summary']['failed_cases']}"
    )
    print(f"Pass Rate: {report['summary']['pass_rate_pct']}%")
    print(
        f"Regression Gate: {'PASSED' if gate_report.passed else 'FAILED'} | Critical Safety Failed: {gate_report.critical_safety_failed}"
    )
    if gate_report.regressions:
        print(f"Gate Regressions: {gate_report.regressions}")
    print(f"Live Baseline Status: {report['live_baseline_status']}")
    if json_path:
        print(f"JSON Report: {json_path}")
    if md_path:
        print(f"Markdown Report: {md_path}")
    print("=" * 60 + "\n")

    return 0 if (report["summary"]["failed_cases"] == 0 and gate_report.passed) else 1


if __name__ == "__main__":
    sys.exit(main())
