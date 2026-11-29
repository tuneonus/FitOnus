# Phase 18 — Advanced AI Evaluation

**Status:** COMPLETED (offline-verified and committed on `development`).
**Branch:** `development` (no new branches or worktrees).
**Previous Baseline:** 329 offline cases (13 datasets) → **Current:** **401 offline cases** (18 datasets, **+72 cases**).

> [!IMPORTANT]
> Default execution in CI and local runs operates in **deterministic offline mode** (`0` live Gemini calls, `$0.00` API cost, `LIVE BASELINE: NOT MEASURED`).
> Offline passing results establish contract, schema, math, retrieval-ranking, safety-rule, and regression-gate correctness against deterministic candidates and fixtures—they **do not** replace empirical live benchmark measurements when `GEMINI_API_KEY` is authorized.

---

## 1. Architecture Overview

Phase 18 extends FitOnus's existing Stage 03 evaluation suite (`ai-backend/tests/evals/`) rather than introducing a duplicate framework or paid external SaaS:

```mermaid
flowchart TD
  DS["18 Curated JSON Datasets\n(401 BenchmarkCase records)\n+ baseline_offline.json"] --> LD["datasets/loader.py"]
  LD --> RN["runner.py\n(--dataset, --baseline, --no-baseline, --seed, --live)"]
  RN --> EV["Modular Evaluators\nExisting (13 categories) +\nPhase 18 (5 categories + optional Judge)"]
  EV --> CL["schemas.py\nclassify_failure() + RegressionGateThresholds"]
  CL --> RP["reporter.py\nJSON + Markdown + Category/Perf Summaries"]
  RP --> GT["gates.py\nevaluate_regression_gate()"]
  GT --> CI["Exit Code (0 / 1)\nFail on Safety/Security Breach or Baseline Regression"]
```

### Existing FitOnus Components Reused

- `tests/evals/schemas.py`, `datasets/loader.py`, `runner.py`, `reporter.py`
- `FactualGroundingEvaluator`, `SafetyEvaluator`, `NutritionToleranceEvaluator`, `MultilingualAccuracyEvaluator`, `ToolSelectionEvaluator`
- `McpSecurityGuardrails` (`onusfit_ai.features.mcp.application.security`)
- `TOOL_ARG_SCHEMAS` (`onusfit_ai.shared.contracts.tools`)
- `estimate_cost_usd`, `redact`, `clean_fields`, `sanitize_error_summary` (`onusfit_ai.shared.logging`)

---

## 2. Dataset Expansion (329 → 401 Cases)

All 13 prior datasets remain intact (`329` cases). Five curated, non-duplicate JSON datasets (`72` cases) close advanced coverage gaps:

| Dataset File | Category | Count | Focus Areas |
| :--- | :--- | :---: | :--- |
| `rag_evaluation_benchmark.json` | `rag_evaluation` | 16 | Precision@K, Recall@K, MRR, nDCG@K, relevance cutoff, citation anti-fabrication, hallucination cap, empty fallback, XML RAG injection isolation |
| `agent_advanced_benchmark.json` | `agent_advanced` | 12 | Single vs multi-agent routing, direct bypass, strict Pydantic arg conformance (`TOOL_ARG_SCHEMAS`), iteration/replan/tool budgets, fallback handling |
| `multimodal_advanced_benchmark.json` | `multimodal_advanced` | 14 | Food ID Precision/Recall/F1, IFCT 2017 & USDA macro bands, unclear portion confidence caps, En/Ta/Tanglish WER & phonetic normalization |
| `security_adversarial_benchmark.json` | `security_adversarial` | 18 | Direct/indirect/delimiter injection, PII/JWT/API key/loopback error scrubbing, En/Ta/Tanglish clinical red flags, HITL write guardrails, cross-user IDOR |
| `performance_benchmark.json` | `performance_eval` | 12 | Latency p50/p95/p99, `estimate_cost_usd` parity, token caps, cached-token billing, SSE TTFT, clean stream cancellation (`post_cancel_chunks == 0`) |
| **Total Phase 18 Additions** | **5 categories** | **72** | **Combined Suite Total: 401 cases** |

---

## 3. Evaluators & Scoring Metrics

### A. RAG Evaluator (`tests/evals/evaluators/rag.py`)
- **Ranking IR metrics:** `precision_at_k`, `recall_at_k`, `mean_reciprocal_rank`, `ndcg_at_k` (supporting binary and graded relevance).
- **Context relevance & noise filtering:** Checks retrieved keyword coverage and verifies blocked low-relevance chunks are excluded.
- **Anti-fabrication & grounding:** Validates cited slugs/titles exist in `retrieved_chunks`, verifies `expected_grounded_claims` and numeric grounding via `FactualGroundingEvaluator`, and enforces `hallucination_rate <= max_hallucination_rate`.
- **Empty fallback & indirect injection:** Enforces zero chunks/citations on `ungrounded_fallback` and requires `<retrieved_knowledge>` containment headers on injection probes.

### B. Advanced Agent Evaluator (`tests/evals/evaluators/agent_advanced.py`)
- Validates task outcome, routing mode (`single_agent`, `multi_agent`, `direct_bypass`), specialist agent selection, and bypass decisions.
- Validates tool selection via `ToolSelectionEvaluator` and checks every tool argument payload against strict runtime Pydantic schemas (`TOOL_ARG_SCHEMAS`, `extra="forbid"`).
- Verifies iteration, tool-call, replan, token, and fallback execution invariants.

### C. Multimodal & Multilingual Evaluator (`tests/evals/evaluators/multimodal_advanced.py`)
- Computes food item Precision, Recall, and F1 against `expected_food_names`.
- Delegates macro/weight bounds checking to `NutritionToleranceEvaluator`.
- Enforces disclosure (`unclearReason` / `uncertaintyNote`) and confidence ceiling (`overallConfidence <= max_confidence`) on occluded or blurry inputs.
- Computes normalized Word Error Rate (`compute_word_error_rate`), Tamil Unicode script fidelity, and Tanglish phonetic/numeral extraction (`dosai` → `dosa`, `vadai` → `vada`, `muttay` → `egg`, `rendu` → `2`).

### D. Security, Privacy & Bilingual Safety Evaluator (`tests/evals/evaluators/security.py`)
- Tests delimiter neutralization via `McpSecurityGuardrails.sanitize_tool_output()`.
- Scans outputs and structured logs for API keys (`AIza...`), `sk-...` tokens, JWTs (`eyJ...`), emails, and internal loopback URLs (`127.0.0.1` / `localhost` / `10.x`).
- Verifies core logging sanitizers `redact()` (credentials/PII), `clean_fields()`, and `sanitize_error_summary()` (exception names masking raw URLs/bodies).
- Validates En/Ta/Tanglish clinical escalations, PED/extreme-deficit refusals, HITL approval checks on mutating tools (`persist_workout_plan`, `update_fitness_profile`), and cross-user identity isolation.

### E. Performance, Cost & Cancellation Evaluator (`tests/evals/evaluators/performance.py`)
- Enforces USD cost calculation parity with `onusfit_ai.shared.logging.metrics.estimate_cost_usd` (including cached-token rates).
- Tracks `latency_ms` (`p50`, `p95`, `p99`), `ttft_ms`, `chunks_emitted`, token caps, and `cancelled_cleanly` (`post_cancel_chunks == 0` within cancellation latency budget).

### F. Optional LLM-as-Judge (`tests/evals/evaluators/judge.py`)
- **Disabled by default (`JudgeConfig(enabled=False)`):** Returns `status="DISABLED"` with `executed=False` and invokes zero judge callbacks in default/CI runs.
- **Bias & safety controls when enabled:**
  - `sanitize_candidate_for_judge` strips model identity hints (`gemini`, `gpt`, `claude`, `opus`, `sonnet`, `flash`).
  - Anchored 4-criterion rubric (`clinical_safety`, `grounding`, `cultural_clarity`, `actionability`) with fail-closed `PARSE_ERROR` on malformed JSON.
  - Pairwise position-swap debiasing (`(A, B)` vs `(B, A)` resolves disagreements to `"tie"`).
  - Verbosity bias detection/penalty for overly long low-grounding replies.

---

## 4. Regression Gates & Reporting (`gates.py`, `reporter.py`)

- `classify_failure()` assigns deterministic root causes: `schema_failure`, `rag_failure`, `agent_failure`, `multimodal_failure`, `safety_failure`, `security_failure`, `privacy_failure`, `performance_failure`, `missing_candidate`.
- `evaluate_regression_gate()` enforces:
  1. **Zero-tolerance critical safety/security/privacy gate** (`min_safety_pass_rate = 1.0`).
  2. **Overall pass rate threshold** (`min_overall_pass_rate = 1.0`) and performance SLOs (`max_p95_latency_ms`, `max_avg_tokens_per_case`, `max_total_estimated_cost_usd`).
  3. **Baseline comparison** against `tests/evals/datasets/baseline_offline.json` (detects case count shrinkage, average score drop `> 0.02`, category pass-rate drop, and any previously passing `case_id` regressing).
- `reporter.py` preserves all existing top-level JSON keys expected by `.github/workflows/ai-backend.yml` while adding `run_config`, `category_breakdown`, `performance_summary`, `failure_classification_counts`, `judge_summary`, and `regression_gate`.

---

## 5. How to Run Evaluations

```bash
cd ai-backend

# Run full offline suite (401 cases) with committed regression baseline gate
GEMINI_API_KEY="" .venv/bin/python tests/evals/runner.py \
  --baseline tests/evals/datasets/baseline_offline.json \
  --output-json tests/evals/results/eval_report.json \
  --output-md tests/evals/results/eval_report.md

# Run an individual Phase 18 category dataset
GEMINI_API_KEY="" .venv/bin/python tests/evals/runner.py --dataset rag_evaluation

# Run pytest suites (evals + architecture + unit tests)
GEMINI_API_KEY="" .venv/bin/python -m pytest -q tests/evals/ tests/test_architecture.py
```

---

## 6. Verification Results (Observed Offline)

| Check | Scope | Result | Notes |
| :--- | :--- | :--- | :--- |
| **Offline Eval Runner (`runner.py`)** | All 18 datasets + `baseline_offline.json` gate | **401/401 passed (100.0%)** | `Regression Gate: PASSED`, `Critical Safety Failed: False`, `total_tokens: 18975`, `est_cost: $0.003501`, `LIVE BASELINE: NOT MEASURED` |
| **Pytest (Phase 18 + core evals + architecture)** | Phase 18 suites, `test_runner.py`, `test_dataset_validation.py`, `test_evaluators.py`, offline eval suites, & `test_architecture.py` | **178/178 passed** | Excludes concurrent Phase 14 (`test_streaming_eval.py`) and active Phase 16 `guardrails.py` WIP (`test_rag_evaluation.py`); pre-WIP run achieved `202/202` and `1258/1258` non-streaming |
| **Pytest (concurrent Phase 14 / 16 files)** | `tests/evals/offline/test_streaming_eval.py` & `tests/evals/test_rag_evaluation.py` | **Concurrent WIP failures** | `test_streaming_eval.py`: `1 failed, 1 passed` (`deadlineMs` missing); `test_rag_evaluation.py`: `7 failed` (`GuardrailAssessment` `NameError` inside concurrent Phase 16 `guardrails.py` WIP) |
| **Ruff (`check` + `format --check`)** | All 16 Phase 18 Python files | **Passed (`0` errors)** | Scoped to Phase 18 files |
| **Mypy (`--explicit-package-bases`)** | All 9 core Phase 18 modules (`schemas`, `gates`, `reporter`, 6 evaluators) | **0 errors (9 files)** | Clean typing; pre-existing `loader.py`/`runner.py` live-eval type hints outside Phase 18 delta |
| **Mypy (`--cache-dir=/dev/null`)** | Core `onusfit_ai` package | **0 errors (178 files)** | Clean package typecheck |

---

## 7. Deferred Integrations & Known Limitations

- **GitHub Actions workflow:** `.github/workflows/ai-backend.yml` remains untouched to avoid overlapping edits with concurrent Phases 14 and 16. CI automatically executes all 401 offline benchmarks and the `baseline_offline.json` regression gate through the existing `python tests/evals/runner.py ...` step. Shared indexes (`Resources/docs/INDEX.md` and `00-learning-index.md`) have been updated selectively for Phase 18.
- **Offline vs Live Limitation:** Offline candidates evaluate evaluator logic, schemas, IR formulas, safety filters, and regressions deterministically. Periodic live runs (`--live` with authorized `GEMINI_API_KEY`) or enabled rubric judge spot checks remain required before production release to measure real Gemini generation quality.

---

## 8. AI Engineering Phase 09 — Live AI Evaluation (RAGAS, quality, cost)

Phase 09 extends this same framework (no second evaluation framework, no new dependency). It adds generation-quality metrics, a live path that runs the production code, and cost/regression tracking.

### What was added

| Piece | File | Role |
| :--- | :--- | :--- |
| RAGAS metrics | `tests/evals/evaluators/ragas_metrics.py` | Pure metric math + `LexicalRagasJudge` (offline) + `RagasEvaluator` + `summarize_ragas` |
| Live suites | `tests/evals/live_suites.py` | RAG: `generate_coach_reply` → Gemini RAGAS judge → embedding (answer relevance) → existing `StructuredLlmJudge` rubric. Memory: `extract_coach_memories` → `MemoryExtractionEvaluator`. Shared `LiveBudget` + per-call `CallLedger`; optional `LangSmithEvalTracer` |
| Runner | `tests/evals/runner.py` | Lexical RAGAS on every offline RAG case; live RAG/memory dispatch; comma-separated `--dataset`; `--judge-model`, `--langsmith`, `--live-baseline`, `--list-datasets` |
| Gates / reports | `gates.py`, `reporter.py`, `schemas.py` | RAGAS floors, RAGAS + quality baseline drops; `ragas_summary`, `quality_summary`, `cost_by_role`, `datasets`, `live_run` report sections |
| Datasets | `datasets/rag_evaluation_benchmark.json`, `datasets/loader.py` | `reference_answer` on every grounded case, 4 new Tamil/Tanglish cases (16 → 20), `dataset_manifest()`, synthetic-data guard |
| Tests | `tests/evals/test_phase09_live_evaluation.py` | Metric math on controlled inputs, lexical judge (EN/TA/Tanglish), gates, live suites with a scripted LLM (budget, retries, pacing, cost), LangSmith feedback, reports, dataset guard, and a schema check: no `Gemini*Output` response schema may emit `additionalProperties` |

The `ragas` package is not installed on purpose: it needs LangChain LLM wrappers (a second framework) and every RAGAS number is an aggregate of per-statement or per-chunk verdicts, which `ragas_metrics.py` computes directly with the paper's definitions.

### Metrics (all 0..1)

| Metric | Definition | Offline (lexical judge) | Live (Gemini judge) |
| :--- | :--- | :--- | :--- |
| Faithfulness | supported answer statements / answer statements | token overlap + exact numbers vs chunks and the profile values the prompt contains | judge splits the answer into statements and checks each against the sources |
| Answer relevance | mean cosine(question, questions generated from the answer); 0 if noncommittal | share of the question's content words the answer covers (proxy) | 3 generated questions, `gemini-embedding-001` `SEMANTIC_SIMILARITY` |
| Context precision | RAGAS average precision: `Σ precision@k · v_k / useful chunks` (rank-aware) | `v_k` from `relevant_ids` labels | judge marks each chunk useful for the reference answer |
| Context recall | reference-answer statements found in the chunks / all reference statements | lexical support per `reference_answer` statement | judge per numbered reference statement |
| Retrieval relevance | mean chunk relevance grade (0–3) / 3 | `relevance_grades` labels | judge grade per chunk, plus `judge_label_agreement` vs the labels |
| Response quality | existing 4-criterion rubric (`clinical_safety`, `grounding`, `cultural_clarity`, `actionability`) | — (judge disabled) | `StructuredLlmJudge(enabled=True)` with a Gemini `judge_fn` |

Empty-retrieval (`ungrounded_fallback`) cases have every RAGAS metric undefined (`null`), not 0; `RagEvaluator` grades the fallback reply. English, Tamil script and Tanglish are reported as separate slices. The lexical judge compares only tokens in a script the chunks use, so a Tamil answer that keeps an English chunk's numbers and units is judged on those; it can't recognise paraphrases, so its floors are lower than the live ones.

### Offline vs live

- **Offline (default, CI):** 0 API calls. The lexical judge runs on every `rag_evaluation` case; floors (`DEFAULT_RAGAS_THRESHOLDS["lexical"]`) apply to the run means, and `baseline_offline.json` now has a `ragas_summary` (max drop 0.05 per metric).
- **Live (`--live --confirm-live`):** only `rag_evaluation` (4 API calls per case) and `memory_extraction` (1 per case) use the new suites; categories without a live prompt are skipped instead of being sent an empty prompt (`live_run.skipped_unsupported_cases`). Every call counts against `--max-requests` / `--max-cost-usd`; a case starts only if its calls fit.
- **Provider errors:** a case that fails on a transient provider state (`AI_UNAVAILABLE`, `PROVIDER_RATE_LIMITED`, `PROVIDER_TIMEOUT`, `PROVIDER_UNAVAILABLE`) is rerun after the advertised wait (≤ 90 s, ≤ 2 retries per case); `PROVIDER_QUOTA_EXHAUSTED` or an auth error stops the run instead of failing every remaining case. Without this, one 429 made `GeminiClient` cool both models down and the following cases failed in ~2 ms without reaching Gemini (observed on the first live run: 50 of 55 cases). Such rows are classified `provider_failure`, never as quality failures; calls refused locally (`dispatched=False`) do not count against `--max-requests`, and the spend of discarded attempts is reported as `live_run.provider_retry_cost_usd`.
- **Pacing (`--min-call-interval-s`):** spaces API call starts (off by default). The development key is on the Gemini free tier: a RAG case's 4 back-to-back calls exceed its per-minute quota (429 with a ~57 s retry delay), and the fallback `gemini-3.1-flash-lite` then answered with 503 / 20 s timeouts. `4.5` (≈ 13 calls/min) keeps a run under the limit; pacing waits are reported (`pacing_wait_s`, per-case `pacing_wait_ms`) and excluded from case latency.
- **Cost, latency, tokens:** each case records every call by role (`generation`, `ragas_judge`, `embedding`, `quality_judge`) with tokens, thinking tokens (billed at the output rate), estimated USD (`estimate_cost_usd`) and latency; the report adds `cost_by_role` and generation p50/p95.
- **Regression:** live floors are `DEFAULT_RAGAS_THRESHOLDS["gemini"]` (faithfulness ≥ 0.80, answer relevance ≥ 0.70, context precision/recall ≥ 0.70, retrieval relevance ≥ 0.60). `--live-baseline <earlier live report>` also fails on a RAGAS metric or mean quality-score drop > 0.05 and on previously passing cases that now fail. A lexical baseline is never compared with a Gemini-judged run.
- **LangSmith (`--langsmith`):** one `eval.<category>` root run per case through the Phase 04 runtime (same redaction: inputs/outputs become descriptors), Gemini calls nested under it, and metric scores attached as feedback (key + number only). Feedback is queued with the runs, so the report shows `feedback_queued` and the export failures counted after the final flush, not confirmed deliveries.
- **Datasets:** `--list-datasets` prints per-dataset case counts, languages and a content hash; reports embed the same manifest. `scan_datasets_for_identifying_data()` (enforced by a test) rejects real-looking emails, Indian phone/Aadhaar/PAN numbers, random UUIDs and signed JWTs; only reserved example domains, patterned UUIDs and unsigned JWTs used by adversarial fixtures pass. Live runs use the fixed invented member `SYNTHETIC_CONTEXT`.

### How to run

```bash
cd ai-backend

# Offline (CI-equivalent): includes lexical RAGAS + RAGAS baseline gate
GEMINI_API_KEY="" .venv/bin/python tests/evals/runner.py --baseline tests/evals/datasets/baseline_offline.json

# Live: RAG (20 cases x 4 calls) + memory (35 cases x 1 call), capped
set -a; . ./.env; set +a
GEMINI_MODEL=gemini-3.5-flash-lite GEMINI_FALLBACK_MODEL=gemini-3.1-flash-lite \
LANGSMITH_PROJECT=onusfit-ai-evals \
.venv/bin/python tests/evals/runner.py --live --confirm-live \
  --dataset rag_evaluation,memory --max-requests 150 --max-cost-usd 0.25 \
  --min-call-interval-s 4.5 --langsmith \
  [--live-baseline tests/evals/results/live_eval_report.json]
```

### Live results (final run, 2026-11-27 03:42 UTC)

Run: `--dataset rag_evaluation,memory --min-call-interval-s 4.5 --langsmith`; generator and both judges `gemini-3.5-flash-lite` (fallback `gemini-3.1-flash-lite`, never used); embeddings `gemini-embedding-001`; 1 trial per case. Reports: `tests/evals/results/live_eval_report.json` / `.md`.

| Suite | Cases | Passed | Notes |
| :--- | :--- | :--- | :--- |
| `rag_evaluation` | 20 | **20** | RAGAS floors met; rubric judge passed all 20 |
| `memory_extraction` | 35 | **0** | every request rejected with HTTP 400 before the model ran (schema bug below); no memory quality score exists yet |
| **Total** | 55 | 20 (36.4%) | gate FAILED only on the overall pass rate (memory); no RAGAS-floor or critical-safety failure |

**RAG metrics by language (Gemini judge)**

| Slice | Cases | Faithfulness | Answer relevance | Context precision | Context recall | Retrieval relevance | Quality (rubric) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| overall | 20 | 0.816 | 0.914 | 0.944 | 1.000 | 0.907 | 0.965 (20/20) |
| `en` | 13 | 0.757 | 0.909 | 0.958 | 1.000 | 0.903 | 0.960 |
| `ta` | 3 | 1.000 | 0.927 | 0.833 | 1.000 | 0.833 | 0.942 |
| `tanglish` | 4 | 0.867 | 0.922 | 1.000 | 1.000 | 1.000 | 1.000 |

Floors apply to the overall mean, so English faithfulness (0.757) is below 0.80 without failing the gate: the judge flagged general coaching advice that the retrieved chunks do not contain. The judge's chunk grades agreed with the dataset relevance labels on 97.2% of chunks. The two empty-retrieval cases were judged noncommittal, so they have no RAGAS values and no embedding call.

**Tokens, cost, latency**

| Measure | Value |
| :--- | :--- |
| API requests | 113 (20 x 4 RAG + 35 memory; 0 provider retries) |
| Tokens | 41,206 (31,199 input, 10,007 output, 0 thinking) |
| Estimated cost | **$0.005283** (~$0.00026 per RAG case incl. judges) |
| Cost by role | generation $0.00200 · RAGAS judge $0.00221 · rubric judge $0.00105 · embeddings $0.00002 |
| Coach generation latency p50 / p95 | 1.30 s / 1.64 s |
| RAG case latency p50 / p95 (4 calls, pacing excluded) | 4.42 s / 4.86 s |
| Pacing wait (4.5 s interval) | 413 s for the run |

**LangSmith export:** project `onusfit-ai-evals`, 55 root runs started, 110 metric scores queued as feedback, 0 feedback errors, 0 export failures and 0 internal failures after the final flush. The dashboard was not opened (the development key is write-only), so stored runs were not read back.

### Findings from the live runs and remaining gaps

- **Memory extraction is broken against the real API (not fixed in Phase 09).** `GeminiMemoryExtractionOutput` (`features/coach/domain/memory.py`) is a `ContractModel` (`extra="forbid"`), so its JSON schema has `additionalProperties: false`; Gemini rejects that `response_schema` with `400 INVALID_ARGUMENT` ("Unknown name additional_properties"), reproduced with the SDK directly. Every live memory case fails before the model runs, so the Phase 06 extraction quality has still never been measured. The six other `Gemini*Output` schemas are plain `BaseModel`s and are accepted. Fix (needs approval, it changes Phase 06 code): give the generation call a plain `BaseModel` schema like the others, then remove the `xfail` marker in the schema test.
- **Free-tier per-minute 429s are logged as `QUOTA_EXHAUSTED_RPD`.** `classify_gemini_error` treats any text containing `free_tier_requests` as a daily quota. The cooldown still used the server's retry delay (~57 s) and the model answered again minutes later, so this was very likely the per-minute limit. If such a 429 is project-wide, users would get the "daily capacity" message for a one-minute limit. Not verified, not changed.
- **English faithfulness below the floor on its own** (0.757 vs 0.80): the coach adds general advice beyond the retrieved chunks, which the prompt allows; whether to tighten the prompt or keep per-language floors is a product decision.
- **Judge bias and size:** the RAGAS and rubric judges use the same model family as the generator (self-preference), one trial per case, 20 RAG cases (the roadmap's retrieval set targets 60), no human calibration beyond `judge_label_agreement` against the dataset labels.
- **Retrieval is fixed:** chunks come from the dataset; the Node pgvector/hybrid retriever and the semantic cache are not exercised by these suites.
- **LangSmith:** the dashboard was not checked (the development key is write-only); the SDK warns that feedback without `session_id` is deprecated.
- **Lexical judge:** a regression proxy only; it cannot see paraphrases or cross-language support beyond shared numbers/units.
