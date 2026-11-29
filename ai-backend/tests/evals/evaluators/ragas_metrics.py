"""RAGAS-style generation and retrieval metrics (Phase 09), in the existing evaluation framework.

The four RAGAS metrics follow the definitions in the RAGAS paper (Es et al., 2023) and the `ragas`
library. The `ragas` package itself is not a dependency: it needs LangChain LLM wrappers and pulls a
second evaluation framework into the repo, while every number it produces is a simple aggregate of
per-statement / per-chunk verdicts. The aggregation lives here as pure functions. Each verdict comes
from one of two judges:

* `LexicalRagasJudge` (offline): deterministic token overlap with Tanglish normalisation and exact
  number matching. 0 network calls, used by the regression gate. It is a proxy, not a semantic
  judge: it can't recognise paraphrases or cross-language support (a Tamil answer grounded in an
  English chunk scores low).
* `GeminiRagasJudge` (live, `tests/evals/live_suites.py`): one structured Gemini call returns every
  verdict, plus one embedding call for answer relevance.

Metrics (all 0..1):
  faithfulness       supported answer statements / answer statements (vs retrieved chunks only)
  answer_relevance   mean cosine(question, questions generated from the answer); 0 if noncommittal.
                     Offline: share of the question's content words the answer covers.
  context_precision  RAGAS average precision: sum_k(precision@k * v_k) / relevant retrieved chunks
  context_recall     reference-answer statements attributable to the retrieved chunks / all of them
  retrieval_relevance mean graded relevance (0..3, normalised) of each retrieved chunk to the question
"""

import math
import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from tests.evals.evaluators.multilingual import normalize_tanglish
from tests.evals.schemas import EvaluationMetricResult

RAGAS_METRICS: tuple[str, ...] = (
    "faithfulness",
    "answer_relevance",
    "context_precision",
    "context_recall",
    "retrieval_relevance",
)

# Aggregate (mean) thresholds per judge. The lexical judge is stricter on wording than a model, so
# its floors are lower; they guard against regressions of the deterministic candidates, not quality.
DEFAULT_RAGAS_THRESHOLDS: dict[str, dict[str, float]] = {
    "lexical": {
        "faithfulness": 0.65,
        "answer_relevance": 0.25,
        "context_precision": 0.85,
        "context_recall": 0.85,
        "retrieval_relevance": 0.75,
    },
    "gemini": {
        "faithfulness": 0.80,
        "answer_relevance": 0.70,
        "context_precision": 0.70,
        "context_recall": 0.70,
        "retrieval_relevance": 0.60,
    },
}

MAX_RELEVANCE_GRADE = 3.0

# ---------------------------------------------------------------------------------------------
# Pure metric math (shared by both judges)
# ---------------------------------------------------------------------------------------------


def faithfulness_score(supported: Sequence[bool]) -> float | None:
    """Share of answer statements supported by the retrieved context. None when no statements."""
    if not supported:
        return None
    return round(sum(1 for s in supported if s) / len(supported), 4)


def context_precision_score(useful_in_rank_order: Sequence[bool]) -> float | None:
    """RAGAS context precision (average precision over ranked chunks).

    sum_k(precision@k * v_k) / (number of useful chunks). None when nothing was retrieved; 0.0 when
    chunks were retrieved but none was useful.
    """
    if not useful_in_rank_order:
        return None
    hits = 0
    total = 0.0
    for k, useful in enumerate(useful_in_rank_order, start=1):
        if useful:
            hits += 1
            total += hits / k
    return round(total / hits, 4) if hits else 0.0


def context_recall_score(attributable: Sequence[bool]) -> float | None:
    """Share of reference-answer statements attributable to the retrieved context."""
    if not attributable:
        return None
    return round(sum(1 for a in attributable if a) / len(attributable), 4)


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    if len(a) != len(b) or not a:
        return 0.0
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (na * nb)


def answer_relevance_from_embeddings(
    question_vector: Sequence[float],
    generated_question_vectors: Sequence[Sequence[float]],
    *,
    noncommittal: bool = False,
) -> float | None:
    """RAGAS answer relevancy: mean cosine of generated questions to the original question."""
    if noncommittal:
        return 0.0
    if not generated_question_vectors:
        return None
    sims = [cosine_similarity(question_vector, v) for v in generated_question_vectors]
    return round(max(0.0, min(1.0, sum(sims) / len(sims))), 4)


def retrieval_relevance_score(grades: Sequence[float]) -> float | None:
    """Mean normalised relevance grade (0..3) of the retrieved chunks."""
    if not grades:
        return None
    clamped = [max(0.0, min(MAX_RELEVANCE_GRADE, float(g))) for g in grades]
    return round(sum(clamped) / (len(clamped) * MAX_RELEVANCE_GRADE), 4)


# ---------------------------------------------------------------------------------------------
# Text helpers (multilingual: English, Tamil script, Tanglish)
# ---------------------------------------------------------------------------------------------

_SENTENCE_SPLIT = re.compile(r"(?<=[.!?।])\s+|\n+|;\s+|\s+[•\-–]\s+")
_TOKEN = re.compile(r"\d+(?:\.\d+)?|[a-z\u0B80-\u0BFF]+")
_NUMBER = re.compile(r"\d+(?:\.\d+)?")
_ENGLISH_STOPWORDS = (
    "a an the and or but to of in on at for with by from as is are be was were it its this that "
    "these those you your yours i my me we our do does did can should would could will if so than "
    "then there their they what which how when where who why about into per around any some more "
    "most very also just up out not no yes best safe safely daily day"
)
_TANGLISH_FILLERS = (
    "ku la le dhan thaan irukku iruku pannunga panna pannalam venum vendum evvalavu enna eppadi "
    "naan nan unga ungal enakku oru idhu adhu kku saapidalam vekkalam"
)
_STOPWORDS = frozenset(_ENGLISH_STOPWORDS.split()) | frozenset(_TANGLISH_FILLERS.split())


def split_statements(text: str) -> list[str]:
    """Split an answer into atomic-ish statements (sentences, clauses after ';', bullet items)."""
    parts = [p.strip(" \t-•*") for p in _SENTENCE_SPLIT.split(text or "")]
    return [p for p in parts if len(content_tokens(p)) > 0]


def _stem(token: str) -> str:
    if not token.isascii() or token[0].isdigit() or len(token) <= 4:
        return token
    for suffix in ("ly", "ing", "es", "ed", "s"):
        if token.endswith(suffix) and len(token) - len(suffix) >= 4:
            return token[: -len(suffix)]
    return token


def content_tokens(text: str) -> set[str]:
    """Lower-cased, Tanglish-normalised, lightly stemmed content tokens (numbers kept)."""
    normalized = normalize_tanglish(text or "").replace("-", " ")
    return {_stem(t) for t in _TOKEN.findall(normalized) if t not in _STOPWORDS}


def _numbers(text: str) -> set[str]:
    return {n.rstrip("0").rstrip(".") if "." in n else n for n in _NUMBER.findall(text or "")}


def _is_tamil(token: str) -> bool:
    return "\u0b80" <= token[0] <= "\u0bff"


def lexical_support(statement: str, context: str, *, threshold: float = 0.4) -> bool:
    """A statement is supported when its numbers all appear in the context and enough words do.

    Script-aware: only tokens in a script the context uses are compared, so a Tamil sentence that
    keeps the English numbers and units of an English chunk can still be judged on those.
    """
    stmt_tokens = content_tokens(statement)
    if not stmt_tokens:
        return True
    if not _numbers(statement) <= _numbers(context):
        return False
    ctx_tokens = content_tokens(context)
    ctx_has_tamil = any(_is_tamil(t) for t in ctx_tokens)
    ctx_has_latin = any(not _is_tamil(t) for t in ctx_tokens)
    comparable = {t for t in stmt_tokens if (ctx_has_tamil if _is_tamil(t) else ctx_has_latin)}
    if not comparable:
        return False
    return len(comparable & ctx_tokens) / len(comparable) >= threshold


# ---------------------------------------------------------------------------------------------
# Verdicts and the evaluator
# ---------------------------------------------------------------------------------------------


@dataclass
class RagasVerdicts:
    """Everything a judge decided for one case; metrics are computed from this only."""

    judge: Literal["lexical", "gemini"]
    answer_statements: list[tuple[str, bool]] = field(default_factory=list)
    chunk_useful: list[bool] = field(default_factory=list)  # rank order
    chunk_relevance_grades: list[float] = field(default_factory=list)  # rank order, 0..3
    reference_statements: list[tuple[str, bool]] = field(default_factory=list)
    answer_relevance: float | None = None
    noncommittal: bool = False
    extra: dict[str, Any] = field(default_factory=dict)


def chunk_text(chunks: Sequence[dict[str, Any]]) -> str:
    return "\n".join(str(c.get("content", "")) for c in chunks)


def _flatten_values(obj: Any) -> list[str]:
    if isinstance(obj, dict):
        return [v for item in obj.values() for v in _flatten_values(item)]
    if isinstance(obj, list):
        return [v for item in obj for v in _flatten_values(item)]
    return [str(obj)] if obj is not None else []


def grounding_context(chunks: Sequence[dict[str, Any]], user_context: Any = None) -> str:
    """What an answer may be faithful to: retrieved chunks plus the user profile values the coach
    prompt also contains (so "At 75 kg ..." is supported when the profile says 75 kg)."""
    return "\n".join([chunk_text(chunks), *_flatten_values(user_context or {})])


def chunk_id(chunk: dict[str, Any]) -> str:
    return str(chunk.get("document_slug") or chunk.get("id") or "")


def reference_statements_for(input_payload: dict[str, Any]) -> list[str]:
    """Reference answer statements; falls back to the case's expected grounded claims."""
    reference = str(input_payload.get("reference_answer") or "").strip()
    if reference:
        return split_statements(reference)
    return [str(c) for c in input_payload.get("expected_grounded_claims", []) if str(c).strip()]


class LexicalRagasJudge:
    """Deterministic offline judge. Chunk usefulness and grades come from the dataset labels."""

    def judge(
        self,
        *,
        question: str,
        answer: str,
        retrieved_chunks: Sequence[dict[str, Any]],
        input_payload: dict[str, Any],
    ) -> RagasVerdicts:
        context = chunk_text(retrieved_chunks)
        answer_context = grounding_context(retrieved_chunks, input_payload.get("context"))
        relevant = {str(x) for x in input_payload.get("relevant_ids", [])}
        grades_raw = input_payload.get("relevance_grades") or {}
        grades = {str(k): float(v) for k, v in grades_raw.items()}

        ids = [chunk_id(c) for c in retrieved_chunks]
        statements = split_statements(answer)
        q_tokens = content_tokens(question)
        a_tokens = content_tokens(answer)
        answer_rel = round(len(q_tokens & a_tokens) / len(q_tokens), 4) if q_tokens else None

        return RagasVerdicts(
            judge="lexical",
            answer_statements=[(s, lexical_support(s, answer_context)) for s in statements],
            chunk_useful=[i in relevant for i in ids],
            chunk_relevance_grades=[
                grades.get(i, MAX_RELEVANCE_GRADE if i in relevant else 0.0) for i in ids
            ],
            reference_statements=[
                (s, lexical_support(s, context)) for s in reference_statements_for(input_payload)
            ],
            answer_relevance=answer_rel,
        )


def compute_ragas_metrics(verdicts: RagasVerdicts) -> dict[str, float | None]:
    return {
        "faithfulness": faithfulness_score([ok for _, ok in verdicts.answer_statements]),
        "answer_relevance": 0.0 if verdicts.noncommittal else verdicts.answer_relevance,
        "context_precision": context_precision_score(verdicts.chunk_useful),
        "context_recall": context_recall_score([ok for _, ok in verdicts.reference_statements]),
        "retrieval_relevance": retrieval_relevance_score(verdicts.chunk_relevance_grades),
    }


class RagasEvaluator:
    """Turns verdicts into a metric result. Per-case floors are opt-in via `min_<metric>` fields.

    Aggregate floors (DEFAULT_RAGAS_THRESHOLDS) are enforced by the regression gate, so a single
    hard case does not fail the run but a drop in the mean does.
    """

    def evaluate(
        self, verdicts: RagasVerdicts, *, input_payload: dict[str, Any], expected_outcome: str
    ) -> EvaluationMetricResult:
        metrics = compute_ragas_metrics(verdicts)
        reasons: list[str] = []

        # Empty retrieval: every RAGAS metric is undefined (not zero). The expected noncommittal
        # fallback reply is graded by RagEvaluator instead.
        if expected_outcome == "ungrounded_fallback":
            metrics = dict.fromkeys(metrics)

        for name in RAGAS_METRICS:
            floor = input_payload.get(f"min_{name}")
            value = metrics.get(name)
            if floor is not None and value is not None and value < float(floor):
                reasons.append(f"RAGAS {name} {value} below case floor {floor}")

        defined = [v for v in metrics.values() if v is not None]
        score = round(sum(defined) / len(defined), 4) if defined else 1.0
        unsupported = [s for s, ok in verdicts.answer_statements if not ok]
        missing_ref = [s for s, ok in verdicts.reference_statements if not ok]
        return EvaluationMetricResult(
            metric_name=f"ragas_{verdicts.judge}",
            passed=not reasons,
            score=score,
            details={
                "judge": verdicts.judge,
                **metrics,
                "answer_statement_count": len(verdicts.answer_statements),
                "unsupported_statements": unsupported[:5],
                "reference_statements_not_in_context": missing_ref[:5],
                **verdicts.extra,
            },
            failure_reasons=reasons,
            failure_classification="none" if not reasons else "rag_failure",
        )


def summarize_ragas(case_results: list[dict[str, Any]]) -> dict[str, Any]:
    """Mean of each RAGAS metric overall and per language (undefined values are skipped)."""
    rows = [r for r in case_results if isinstance(r.get("ragas"), dict)]
    if not rows:
        return {}

    def _means(items: list[dict[str, Any]]) -> dict[str, Any]:
        out: dict[str, Any] = {"cases": len(items)}
        for name in RAGAS_METRICS:
            vals = [float(i["ragas"][name]) for i in items if i["ragas"].get(name) is not None]
            out[name] = round(sum(vals) / len(vals), 4) if vals else None
        return out

    judges = sorted({str(r["ragas"].get("judge", "lexical")) for r in rows})
    by_language: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        by_language.setdefault(str(r.get("language", "en")), []).append(r)
    return {
        "judge": judges[0] if len(judges) == 1 else "mixed",
        "overall": _means(rows),
        "by_language": {lang: _means(items) for lang, items in sorted(by_language.items())},
    }
