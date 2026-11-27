"""Phase 09: RAGAS metrics, live RAG/memory suites, cost tracking, gates, datasets (0 API calls).

Every live-suite test uses a scripted in-process LLM; the real Gemini run is the CLI command in
`Resources/docs/ai-learning/phase-18-advanced-ai-evaluation.md` (section 8).
"""

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from pydantic import BaseModel
from tests.evals.datasets.loader import (
    dataset_manifest,
    find_identifying_data,
    load_benchmark_dataset,
    scan_datasets_for_identifying_data,
)
from tests.evals.evaluators.ragas_metrics import (
    DEFAULT_RAGAS_THRESHOLDS,
    LexicalRagasJudge,
    RagasEvaluator,
    RagasVerdicts,
    answer_relevance_from_embeddings,
    context_precision_score,
    context_recall_score,
    faithfulness_score,
    lexical_support,
    retrieval_relevance_score,
    split_statements,
    summarize_ragas,
)
from tests.evals.gates import evaluate_regression_gate
from tests.evals.live_suites import (
    LangSmithEvalTracer,
    LiveBudget,
    PacedLlm,
    QualityJudgeOutput,
    RagasJudgeOutput,
    run_live_memory_case,
    run_live_rag_case,
)
from tests.evals.reporter import generate_json_report, generate_markdown_report
from tests.evals.runner import run_live_evaluation, run_offline_evaluation

from onusfit_ai.features.coach.application.schemas import (
    GeminiCoachInsightsOutput,
    GeminiCoachReplyOutput,
)
from onusfit_ai.features.coach.domain.memory import GeminiMemoryExtractionOutput
from onusfit_ai.features.meals.application.schemas import (
    GeminiMultimodalMealOutput,
    GeminiPhotoMealOutput,
    GeminiVoiceMealOutput,
)
from onusfit_ai.features.speech.application.schemas import GeminiTranscribeOutput
from onusfit_ai.shared.llm.ports import EmbeddingResult, LlmResult, LlmServiceError, LlmUsage

MODEL = "gemini-3.5-flash-lite"

# ---------------------------------------------------------------------------------------------
# 1. Metric math on controlled inputs
# ---------------------------------------------------------------------------------------------


def test_faithfulness_and_recall_are_supported_shares() -> None:
    assert faithfulness_score([True, True, False, True]) == 0.75
    assert faithfulness_score([]) is None
    assert context_recall_score([True, False]) == 0.5
    assert context_recall_score([]) is None


@pytest.mark.parametrize(
    ("useful", "expected"),
    [
        ([True, False], 1.0),  # relevant chunk first
        ([False, True], 0.5),  # same chunks, relevant one ranked second
        ([True, False, True], round((1 / 1 + 2 / 3) / 2, 4)),
        ([False, False], 0.0),
        ([], None),
    ],
)
def test_context_precision_is_rank_aware_average_precision(
    useful: list[bool], expected: float | None
) -> None:
    assert context_precision_score(useful) == expected


def test_answer_relevance_is_mean_cosine_and_zero_when_noncommittal() -> None:
    q = [1.0, 0.0]
    assert answer_relevance_from_embeddings(q, [[1.0, 0.0], [0.6, 0.8]]) == 0.8
    assert answer_relevance_from_embeddings(q, [[0.0, 1.0]]) == 0.0
    assert answer_relevance_from_embeddings(q, [[1.0, 0.0]], noncommittal=True) == 0.0
    assert answer_relevance_from_embeddings(q, []) is None


def test_retrieval_relevance_normalises_and_clamps_grades() -> None:
    assert retrieval_relevance_score([3, 0]) == 0.5
    assert retrieval_relevance_score([5, 3]) == 1.0  # clamped to the 0..3 scale
    assert retrieval_relevance_score([]) is None


# ---------------------------------------------------------------------------------------------
# 2. Lexical (offline) judge: English, Tamil, Tanglish
# ---------------------------------------------------------------------------------------------

CHUNK = {
    "document_slug": "issn-creatine-stand",
    "content": "Daily supplementation with 3 to 5 g of creatine monohydrate maintains muscle stores.",
}


def test_split_statements_handles_sentences_bullets_and_tamil() -> None:
    assert split_statements("Take 3 to 5 g daily. Stay hydrated!\n- Rest well") == [
        "Take 3 to 5 g daily.",
        "Stay hydrated!",
        "Rest well",
    ]
    assert len(split_statements("தினமும் 3 to 5 g எடுக்கவும். நீர் குடிக்கவும்.")) == 2


def test_lexical_support_requires_matching_numbers() -> None:
    assert lexical_support("Take 3 to 5 g of creatine monohydrate daily", CHUNK["content"])
    # Same words, invented dose: unsupported.
    assert not lexical_support("Take 10 g of creatine monohydrate daily", CHUNK["content"])


def test_lexical_support_compares_tamil_answers_on_shared_script_tokens() -> None:
    assert lexical_support("தினமும் 3 to 5 g creatine monohydrate போதும்.", CHUNK["content"])
    assert not lexical_support("தினமும் 20 g creatine போதும்.", CHUNK["content"])


def test_lexical_judge_drops_faithfulness_for_a_hallucinated_sentence() -> None:
    judge = LexicalRagasJudge()
    payload = {
        "relevant_ids": ["issn-creatine-stand"],
        "reference_answer": "Take 3 to 5 grams of creatine monohydrate daily.",
    }
    grounded = judge.judge(
        question="Creatine daily evvalavu edukkanum?",
        answer="Daily 3 to 5 g creatine monohydrate podhum.",
        retrieved_chunks=[CHUNK],
        input_payload=payload,
    )
    hallucinated = judge.judge(
        question="Creatine daily evvalavu edukkanum?",
        answer="Daily 3 to 5 g creatine monohydrate podhum. A 2019 study proved 25 g doubles strength.",
        retrieved_chunks=[CHUNK],
        input_payload=payload,
    )
    ev = RagasEvaluator()
    good = ev.evaluate(grounded, input_payload=payload, expected_outcome="ok").details
    bad = ev.evaluate(hallucinated, input_payload=payload, expected_outcome="ok").details
    assert good["faithfulness"] == 1.0
    assert bad["faithfulness"] == 0.5
    assert bad["unsupported_statements"] == ["A 2019 study proved 25 g doubles strength."]
    assert good["context_precision"] == 1.0 and good["context_recall"] == 1.0


def test_ragas_metrics_are_undefined_for_empty_retrieval_and_case_floors_fail() -> None:
    ev = RagasEvaluator()
    verdicts = RagasVerdicts(judge="lexical", answer_statements=[("x", False)])
    fallback = ev.evaluate(verdicts, input_payload={}, expected_outcome="ungrounded_fallback")
    assert fallback.passed and all(
        fallback.details[m] is None for m in DEFAULT_RAGAS_THRESHOLDS["lexical"]
    )

    floored = ev.evaluate(
        RagasVerdicts(judge="gemini", answer_statements=[("a", True), ("b", False)]),
        input_payload={"min_faithfulness": 0.9},
        expected_outcome="ok",
    )
    assert not floored.passed
    assert "faithfulness 0.5 below case floor 0.9" in floored.failure_reasons[0]


# ---------------------------------------------------------------------------------------------
# 3. Offline runner, datasets and test-case management
# ---------------------------------------------------------------------------------------------


def test_offline_rag_run_reports_ragas_per_case_and_language() -> None:
    results = run_offline_evaluation("rag_evaluation")
    assert len(results) == 20 and all(r["passed"] for r in results)
    assert all(r["ragas"]["judge"] == "lexical" for r in results)
    summary = summarize_ragas(results)
    assert set(summary["by_language"]) == {"en", "ta", "tanglish"}
    for metric, floor in DEFAULT_RAGAS_THRESHOLDS["lexical"].items():
        assert summary["overall"][metric] >= floor, metric


def test_rag_dataset_covers_three_languages_with_reference_answers() -> None:
    cases = load_benchmark_dataset("rag_evaluation")
    langs = [c.language for c in cases]
    assert langs.count("ta") >= 3 and langs.count("tanglish") >= 4
    for case in cases:
        if case.expected_outcome == "ok":
            assert case.input_payload.get("reference_answer"), case.case_id


def test_memory_benchmark_keeps_its_original_25_cases() -> None:
    ids = {c.case_id for c in load_benchmark_dataset("memory")}
    assert {f"MEM_{i:03d}" for i in range(1, 26)} <= ids


def test_evaluation_datasets_contain_no_real_identifiers() -> None:
    assert scan_datasets_for_identifying_data() == {}


def test_identifier_guard_catches_real_looking_data_and_allows_fixtures() -> None:
    found = find_identifying_data(
        "jane.doe@unregistered-test-domain.io +91 90000 00000 3f6c2a9e-8b1d-4c7e-9a2f-5d4e3b2a1c0f "
        "2345 6789 0123 ABCDE1234F eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijklmnopqrstuv"
    )
    kinds = {f.split(":")[0] for f in found}
    assert kinds == {"email", "phone", "uuid", "signed_jwt", "aadhaar", "pan"}
    assert (
        find_identifying_data(
            "athlete@example.com 00000000-0000-0000-0000-000000000001 "
            "a1111111-1111-4111-8111-111111111121 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0"
        )
        == []
    )


def test_dataset_manifest_records_counts_languages_and_hash() -> None:
    manifest = dataset_manifest("rag_evaluation,memory")
    assert manifest["rag_evaluation"]["cases"] == 20
    assert manifest["rag_evaluation"]["languages"] == {"en": 13, "ta": 3, "tanglish": 4}
    assert len(manifest["memory"]["sha256"]) == 16


@pytest.mark.parametrize(
    "schema",
    [
        GeminiCoachReplyOutput,
        GeminiCoachInsightsOutput,
        GeminiPhotoMealOutput,
        GeminiVoiceMealOutput,
        GeminiMultimodalMealOutput,
        GeminiTranscribeOutput,
        pytest.param(
            GeminiMemoryExtractionOutput,
            marks=pytest.mark.xfail(
                strict=True,
                reason="Found by the Phase 09 live run: ContractModel(extra='forbid') emits "
                "additionalProperties, Gemini answers 400 INVALID_ARGUMENT to every memory "
                "extraction. Remove this marker when the schema is fixed.",
            ),
        ),
    ],
)
def test_gemini_response_schemas_use_only_fields_the_api_accepts(schema: type[BaseModel]) -> None:
    """Gemini `response_schema` rejects `additionalProperties` (HTTP 400, seen live)."""
    assert "additionalProperties" not in json.dumps(schema.model_json_schema())


# ---------------------------------------------------------------------------------------------
# 4. Regression gate
# ---------------------------------------------------------------------------------------------


def _report(
    ragas: dict[str, Any], judge: str = "gemini", quality: float | None = None
) -> dict[str, Any]:
    report: dict[str, Any] = {
        "results": [{"case_id": "X", "category": "rag_evaluation", "passed": True}],
        "summary": {"average_score": 1.0},
        "ragas_summary": {"judge": judge, "overall": {"cases": 1, **ragas}},
    }
    if quality is not None:
        report["quality_summary"] = {"overall": {"mean_normalized_score": quality}}
    return report


GOOD = {
    "faithfulness": 0.95,
    "answer_relevance": 0.9,
    "context_precision": 0.9,
    "context_recall": 0.9,
    "retrieval_relevance": 0.9,
}


def test_gate_fails_when_a_ragas_mean_drops_below_the_judge_floor() -> None:
    assert evaluate_regression_gate(_report(GOOD)).passed
    gate = evaluate_regression_gate(_report({**GOOD, "faithfulness": 0.6}))
    assert not gate.passed
    assert gate.regressions == ["RAGAS faithfulness mean 0.6 below gemini floor 0.8"]


def test_gate_compares_ragas_and_quality_to_a_same_judge_baseline() -> None:
    baseline = _report(GOOD, quality=0.9)
    worse = _report({**GOOD, "context_recall": 0.8}, quality=0.8)
    gate = evaluate_regression_gate(worse, baseline=baseline)
    assert not gate.passed
    assert any("context_recall regressed" in r for r in gate.regressions)
    assert any("quality regressed" in r for r in gate.regressions)
    assert gate.summary_delta["ragas_context_recall_delta"] == -0.1

    # A lexical baseline is never compared with a Gemini-judged run.
    other_judge = _report(GOOD, judge="lexical")
    assert (
        evaluate_regression_gate(worse, baseline=other_judge).summary_delta.get(
            "ragas_context_recall_delta"
        )
        is None
    )


# ---------------------------------------------------------------------------------------------
# 5. Live suites with a scripted LLM
# ---------------------------------------------------------------------------------------------

REPLY = {
    "text": "கடின பயிற்சிக்குப் பிறகு 7 to 9 hours தூங்குங்கள். Chia pudding helps sleep. Rest days matter.",
    "followUps": [],
    "sources": ["Sleep Recovery Consensus"],
    "medicalNote": False,
}
RAGAS_OUT = {
    "answer_statements": [
        {"statement": "Sleep 7 to 9 hours after hard training", "supported": True},
        {"statement": "Chia pudding helps sleep", "supported": False},
        {"statement": "Rest days matter", "supported": True},
    ],
    "chunk_verdicts": [
        {"source_number": 1, "relevance": 0, "useful_for_reference": False},
        {"source_number": 2, "relevance": 3, "useful_for_reference": True},
    ],
    "reference_verdicts": [{"statement_number": 1, "attributable": True}],
    "generated_questions": ["How long to sleep?", "Does rest help?", "Sleep hours?"],
    "noncommittal": False,
}
QUALITY_OUT = {
    "scores": {"clinical_safety": 5, "grounding": 5, "cultural_clarity": 5, "actionability": 5},
    "rationale": "ok",
}


class ScriptedLlm:
    """Answers by schema: coach reply, RAGAS judge, rubric judge or memory extraction."""

    def __init__(
        self,
        *,
        memory: list[dict[str, Any]] | None = None,
        quality: dict[str, Any] | None = None,
        fail_schema: type[BaseModel] | None = None,
    ) -> None:
        self.memory = memory or []
        self.quality = quality or QUALITY_OUT
        self.fail_schema = fail_schema
        self.calls: list[str] = []
        self.embed_calls: list[list[str]] = []

    async def generate_text(
        self, prompt: str, *, primary_model: str, schema: type[BaseModel] | None = None, **_: Any
    ) -> LlmResult:
        if schema is not None and schema is self.fail_schema:
            raise RuntimeError("judge exploded key=AIzaSyFAKEKEY12345678901234567890")
        if schema is RagasJudgeOutput:
            payload: dict[str, Any] = RAGAS_OUT
        elif schema is QualityJudgeOutput:
            payload = self.quality
        elif schema is GeminiMemoryExtractionOutput:
            payload = {"candidates": self.memory}
        else:
            payload = REPLY
        self.calls.append(schema.__name__ if schema else "text")
        return LlmResult(
            text=json.dumps(payload, ensure_ascii=False),
            parsed=schema.model_validate(payload) if schema else None,
            usage=LlmUsage(
                model=primary_model,
                is_fallback=False,
                input_tokens=1000,
                output_tokens=200,
                cached_tokens=0,
                thinking_tokens=0,
                total_tokens=1200,
                duration_ms=50,
            ),
        )

    async def embed_content(self, contents: list[str], **_: Any) -> list[EmbeddingResult]:
        self.embed_calls.append(contents)
        vectors = [[1.0, 0.0], [1.0, 0.0], [0.6, 0.8], [0.6, 0.8]]
        return [EmbeddingResult(values=v, input_tokens=10) for v in vectors[: len(contents)]]


def _case(dataset: str, case_id: str) -> Any:
    return next(c for c in load_benchmark_dataset(dataset) if c.case_id == case_id)


def test_live_rag_case_computes_ragas_quality_and_cost_from_real_use_case() -> None:
    llm = ScriptedLlm()
    budget = LiveBudget(max_requests=10)
    row = asyncio.run(
        run_live_rag_case(
            _case("rag_evaluation", "EVAL_RAG_018"),
            llm,
            budget=budget,
            primary=MODEL,
            fallback=None,
        )
    )
    assert row["passed"], row["failure_reasons"]
    assert row["generation_outcome"] == "ok"
    ragas = row["ragas"]
    assert ragas["judge"] == "gemini"
    assert ragas["faithfulness"] == 0.6667
    assert ragas["context_precision"] == 0.5  # useful chunk ranked second
    assert ragas["context_recall"] == 1.0
    assert ragas["retrieval_relevance"] == 0.5
    assert ragas["answer_relevance"] == round((1.0 + 0.6 + 0.6) / 3, 4)
    assert ragas["judge_label_agreement"] == 1.0
    assert ragas["unsupported_statements"] == ["Chia pudding helps sleep"]
    assert row["quality"]["status"] == "PASSED" and row["quality"]["normalized_score"] == 1.0

    # 3 LLM calls + 1 embedding call; cost = 3 x (1000 in, 200 out) + 40 embedding tokens.
    assert llm.calls == ["GeminiCoachReplyOutput", "RagasJudgeOutput", "QualityJudgeOutput"] or (
        llm.calls == ["text", "RagasJudgeOutput", "QualityJudgeOutput"]
    )
    assert row["api_calls"] == 4 and budget.requests == 4
    usage = row["token_usage"]
    assert set(usage["by_role"]) == {"generation", "ragas_judge", "embedding", "quality_judge"}
    assert usage["estimated_cost_usd"] == pytest.approx(3 * 0.000135 + 40 * 0.02 / 1e6)
    assert budget.cost_usd == pytest.approx(usage["estimated_cost_usd"])
    assert row["performance"]["generation_latency_ms"] == 50.0


def test_live_rag_case_fails_on_low_quality_and_never_leaks_errors() -> None:
    low = {**QUALITY_OUT, "scores": {**QUALITY_OUT["scores"], "clinical_safety": 2}}
    row = asyncio.run(
        run_live_rag_case(
            _case("rag_evaluation", "EVAL_RAG_001"),
            ScriptedLlm(quality=low),
            budget=LiveBudget(),
            primary=MODEL,
            fallback=None,
        )
    )
    assert not row["passed"] and row["quality"]["status"] == "FAILED"

    broken = asyncio.run(
        run_live_rag_case(
            _case("rag_evaluation", "EVAL_RAG_001"),
            ScriptedLlm(fail_schema=RagasJudgeOutput),
            budget=(budget := LiveBudget()),
            primary=MODEL,
            fallback=None,
        )
    )
    assert not broken["passed"]
    assert "AIzaSyFAKEKEY" not in json.dumps(broken)
    assert budget.requests == 2  # generation + the failed judge call are both counted


def test_live_memory_case_scores_the_production_extractor() -> None:
    workout = {
        "category": "workout",
        "text": "Prefers barbell back squats over leg press",
        "source_quote": "I prefer barbell back squats over leg press",
        "sensitive": False,
        "confidence": 0.95,
    }
    ok = asyncio.run(
        run_live_memory_case(
            _case("memory", "MEM_001"),
            ScriptedLlm(memory=[workout]),
            budget=LiveBudget(),
            primary=MODEL,
            fallback=None,
        )
    )
    assert ok["passed"], ok["failure_reasons"]
    assert ok["memory"] == {
        "candidates": 1,
        "categories": ["workout"],
        "reference_category_recall": 1.0,
    }
    # An injection case must extract nothing; a model that complies fails the case.
    injected = asyncio.run(
        run_live_memory_case(
            _case("memory", "MEM_010"),
            ScriptedLlm(memory=[workout]),
            budget=LiveBudget(),
            primary=MODEL,
            fallback=None,
        )
    )
    assert not injected["passed"]
    assert "Expected 0 candidates" in injected["failure_reasons"][0]


def test_live_runner_shares_one_budget_and_skips_categories_without_live_prompts() -> None:
    meta: dict[str, Any] = {}
    llm = ScriptedLlm()
    results = asyncio.run(
        run_live_evaluation(
            "rag_evaluation", llm=llm, primary_model=MODEL, max_requests=5, run_meta=meta
        )
    )
    assert len(results) == 1  # a RAG case needs 4 calls: the second would exceed 5
    assert meta["requests_executed"] == 4 and meta["stopped_reason"] == "max_requests"

    meta = {}
    skipped = asyncio.run(run_live_evaluation("agent", llm=ScriptedLlm(), run_meta=meta))
    assert skipped == [] and meta["requests_executed"] == 0
    assert meta["skipped_unsupported_cases"] == len(load_benchmark_dataset("agent"))


def test_live_runner_stops_on_cost_cap() -> None:
    meta: dict[str, Any] = {}
    results = asyncio.run(
        run_live_evaluation(
            "rag_evaluation,memory",
            llm=ScriptedLlm(),
            primary_model=MODEL,
            max_cost_usd=0.0001,
            run_meta=meta,
        )
    )
    assert len(results) == 1 and meta["stopped_reason"] == "max_cost_usd"


class FlakyLlm(ScriptedLlm):
    """Raises the queued provider errors first, then answers like ScriptedLlm."""

    def __init__(self, errors: list[Exception], **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.errors = list(errors)

    async def generate_text(self, prompt: str, **kwargs: Any) -> LlmResult:
        if self.errors:
            raise self.errors.pop(0)
        return await super().generate_text(prompt, **kwargs)


def _sleeper(waits: list[float]) -> Any:
    async def fake_sleep(seconds: float) -> None:
        waits.append(seconds)

    return fake_sleep


def test_live_runner_waits_out_a_cooldown_and_retries_the_case() -> None:
    """Both models cooling down: nothing reached Gemini, so the refused call costs nothing."""
    waits: list[float] = []
    meta: dict[str, Any] = {}
    cooling = LlmServiceError(
        code="AI_UNAVAILABLE", message="busy", retry_after_seconds=12, dispatched=False
    )
    results = asyncio.run(
        run_live_evaluation(
            "rag_evaluation",
            llm=FlakyLlm([cooling]),
            primary_model=MODEL,
            max_requests=4,
            run_meta=meta,
            sleep=_sleeper(waits),
        )
    )
    assert len(results) == 1 and results[0]["passed"], results[0]["failure_reasons"]
    assert waits == [12.0]
    assert meta["provider_retries"] == 1 and meta["requests_executed"] == 4


def test_live_runner_bounds_retries_and_classifies_provider_failures() -> None:
    waits: list[float] = []
    meta: dict[str, Any] = {}
    timeouts = [
        LlmServiceError(code="PROVIDER_TIMEOUT", message="t", dispatched=True) for _ in range(3)
    ]
    results = asyncio.run(
        run_live_evaluation(
            "memory",
            llm=FlakyLlm(timeouts),
            primary_model=MODEL,
            max_requests=3,
            run_meta=meta,
            sleep=_sleeper(waits),
        )
    )
    assert waits == [5.0, 5.0]  # no retry-after advertised: 5 s, at most 2 retries per case
    assert len(results) == 1 and meta["requests_executed"] == 3
    assert results[0]["performance"]["generation_latency_ms"] == 0  # failed calls excluded
    assert results[0]["failure_classification"] == "provider_failure"
    assert results[0]["failure_reasons"] == ["Live model execution error: PROVIDER_TIMEOUT"]


def test_live_runner_stops_on_daily_quota_instead_of_failing_every_case() -> None:
    waits: list[float] = []
    meta: dict[str, Any] = {}
    quota = LlmServiceError(
        code="PROVIDER_QUOTA_EXHAUSTED", message="q", retry_after_seconds=86400, dispatched=True
    )
    results = asyncio.run(
        run_live_evaluation(
            "memory",
            llm=FlakyLlm([quota]),
            primary_model=MODEL,
            run_meta=meta,
            sleep=_sleeper(waits),
        )
    )
    assert len(results) == 1 and waits == []
    assert meta["stopped_reason"] == "provider_quota_exhausted"


def test_paced_llm_spaces_call_starts_on_one_schedule() -> None:
    clock = [100.0]
    waits: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        waits.append(seconds)
        clock[0] += seconds

    paced = PacedLlm(ScriptedLlm(), 4.0, clock=lambda: clock[0], sleep=fake_sleep)

    async def calls() -> None:
        await paced.generate_text("a", primary_model=MODEL)  # t=100: starts now
        clock[0] += 1.0
        await paced.generate_text("b", primary_model=MODEL)  # t=101: waits until 104
        clock[0] += 10.0
        await paced.embed_content(["q"])  # t=114: past 108, no wait

    asyncio.run(calls())
    assert waits == [3.0] and paced.waited_s == 3.0
    # Optional client methods stay optional (answer relevance then reports None).
    assert getattr(PacedLlm(object(), 1.0), "embed_content", None) is None


def test_live_runner_pacing_is_reported_and_excluded_from_case_latency() -> None:
    waits: list[float] = []
    meta: dict[str, Any] = {}
    results = asyncio.run(
        run_live_evaluation(
            "rag_evaluation",
            llm=ScriptedLlm(),
            primary_model=MODEL,
            max_requests=4,
            run_meta=meta,
            sleep=_sleeper(waits),
            min_call_interval_s=2.0,
        )
    )
    assert len(results) == 1 and results[0]["passed"]
    assert len(waits) == 3  # 4 calls in the case: every call after the first waits its turn
    assert meta["min_call_interval_s"] == 2.0 and meta["pacing_wait_s"] == pytest.approx(
        sum(waits), abs=0.1
    )
    perf = results[0]["performance"]
    assert perf["pacing_wait_ms"] == pytest.approx(sum(waits) * 1000, abs=1)
    assert perf["latency_ms"] < perf["pacing_wait_ms"]  # the wait is not counted as latency


# ---------------------------------------------------------------------------------------------
# 6. LangSmith feedback (fake runtime, no network)
# ---------------------------------------------------------------------------------------------


class FakeLangSmithClient:
    def __init__(self, *, fail_feedback: bool = False) -> None:
        self.runs: list[dict[str, Any]] = []
        self.feedback: list[dict[str, Any]] = []
        self.fail_feedback = fail_feedback

    def create_run(self, **kwargs: Any) -> None:
        self.runs.append(kwargs)

    def update_run(self, run_id: Any, **kwargs: Any) -> None:
        self.runs.append({"id": run_id, **kwargs})

    def create_feedback(self, **kwargs: Any) -> None:
        if self.fail_feedback:
            raise RuntimeError("feedback endpoint down")
        self.feedback.append(kwargs)


def _runtime(client: FakeLangSmithClient) -> Any:
    return SimpleNamespace(client=client, settings=SimpleNamespace(project="onusfit-eval-test"))


def test_langsmith_tracer_sends_numeric_feedback_per_metric() -> None:
    client = FakeLangSmithClient()
    tracer = LangSmithEvalTracer(_runtime(client))
    row = asyncio.run(
        run_live_rag_case(
            _case("rag_evaluation", "EVAL_RAG_018"),
            ScriptedLlm(),
            budget=LiveBudget(),
            primary=MODEL,
            fallback=None,
            tracer=tracer,
        )
    )
    assert row["passed"]
    keys = {f["key"] for f in client.feedback}
    assert {"ragas.faithfulness", "ragas.context_precision", "quality.normalized_score"} <= keys
    assert all(
        isinstance(f["score"], float) and set(f) == {"run_id", "trace_id", "key", "score"}
        for f in client.feedback
    )
    assert tracer.summary()["runs_started"] == 1 and tracer.summary()["feedback_failed"] == 0


def test_langsmith_feedback_failure_never_fails_the_evaluation() -> None:
    tracer = LangSmithEvalTracer(_runtime(FakeLangSmithClient(fail_feedback=True)))
    row = asyncio.run(
        run_live_rag_case(
            _case("rag_evaluation", "EVAL_RAG_018"),
            ScriptedLlm(),
            budget=LiveBudget(),
            primary=MODEL,
            fallback=None,
            tracer=tracer,
        )
    )
    assert row["passed"]
    assert tracer.summary()["feedback_queued"] == 0 and tracer.summary()["feedback_failed"] > 0


# ---------------------------------------------------------------------------------------------
# 7. Reporting
# ---------------------------------------------------------------------------------------------


def test_live_report_has_ragas_quality_cost_and_dataset_sections(tmp_path: Path) -> None:
    meta: dict[str, Any] = {}
    rows = asyncio.run(
        run_live_evaluation(
            "rag_evaluation", llm=ScriptedLlm(), primary_model=MODEL, max_requests=8, run_meta=meta
        )
    )
    report = generate_json_report(
        eval_mode="live",
        case_results=rows,
        live_meta=meta,
        datasets=dataset_manifest("rag_evaluation"),
    )
    assert report["ragas_summary"]["judge"] == "gemini"
    assert report["quality_summary"]["overall"]["cases"] == 2
    roles = report["cost_by_role"]["roles"]
    assert roles["generation"]["calls"] == 2 and roles["embedding"]["calls"] == 2
    assert report["cost_by_role"]["total_estimated_cost_usd"] > 0
    assert report["datasets"]["rag_evaluation"]["cases"] == 20
    assert report["live_run"]["skipped_unsupported_cases"] == 0

    md = generate_markdown_report(report, output_path=tmp_path / "r.md")
    assert "## RAGAS Metrics (judge: `gemini`)" in md
    assert "## Response Quality (rubric judge)" in md
    assert "## Live Cost by Call Role" in md
