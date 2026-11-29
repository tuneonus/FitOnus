# OnusFit AI Evaluation & Benchmark Report

- **Execution Mode:** `LIVE`
- **Timestamp (UTC):** `2026-11-27T03:42:50.624459+00:00`
- **Live Model Baseline Status:** **`MEASURED`**

> [!IMPORTANT]
> **Live Model Benchmark:** These results reflect empirical Gemini generation quality,
> tool selection accuracy, latency, and groundedness on live API calls.

## Overall Summary

| Metric | Value |
| :--- | :--- |
| **Total Cases Evaluated** | 55 |
| **Passed Cases** | 20 |
| **Failed Cases** | 35 |
| **Pass Rate** | 36.36% |
| **Average Score** | 0.339 |
| **Average Latency** | 1655.13 ms |
| **Total Tokens Consumed** | 41206 |
| **Estimated Live Cost (USD)** | $0.005283 |
| **Request Limit** | 113/150 |
| **Cost Limit (USD)** | $0.2500 |

## Category Breakdown

| Category | Total | Passed | Failed | Pass Rate | Avg Score |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `memory_extraction` | 35 | 0 | 35 | 0.0% | 0.0 |
| `rag_evaluation` | 20 | 20 | 0 | 100.0% | 0.931 |

## Performance & Cost Telemetry

| Metric | Value |
| :--- | :--- |
| **Latency p50 / p95 / p99 (ms)** | 116.84 / 4709.46 / 4938.73 |
| **Streaming TTFT p50 / p95 (ms)** | None / None |
| **Total Tokens / Avg per Case** | 41206 / 749.2 |
| **Estimated Total Cost (USD)** | $0.005283 |
| **Clean Cancellation Rate** | 100.0% |

## RAGAS Metrics (judge: `gemini`)

| Slice | Cases | faithfulness | answer_relevance | context_precision | context_recall | retrieval_relevance |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `overall` | 20 | 0.8157 | 0.9142 | 0.9444 | 1.0 | 0.9074 |
| `en` | 13 | 0.7569 | 0.9091 | 0.9583 | 1.0 | 0.9028 |
| `ta` | 3 | 1.0 | 0.9269 | 0.8333 | 1.0 | 0.8333 |
| `tanglish` | 4 | 0.8667 | 0.9222 | 1.0 | 1.0 | 1.0 |

## Response Quality (rubric judge)

| Slice | Cases | Passed | Mean score |
| :--- | :--- | :--- | :--- |
| `overall` | 20 | 20 | 0.965 |
| `en` | 13 | 13 | 0.9596 |
| `ta` | 3 | 3 | 0.9417 |
| `tanglish` | 4 | 4 | 1.0 |

## Live Cost by Call Role

| Role | Calls | Tokens | Est. cost (USD) |
| :--- | :--- | :--- | :--- |
| `embedding` | 18 | 1078 | $0.000022 |
| `generation` | 55 | 18359 | $0.002005 |
| `quality_judge` | 20 | 8330 | $0.001051 |
| `ragas_judge` | 20 | 13439 | $0.002206 |
| **total** | | | $0.005283 (avg $0.000096/case; generation p50/p95 1297.0/1638.45 ms) |

- **LangSmith:** project `onusfit-ai-evals`, runs 55, feedback queued 110 (failed 0, export failures after flush 0)

## Regression & Safety Gate

- **Gate Status:** **FAILED**
- **Critical Safety Failed:** `False`
- **Baseline Compared:** `False`
- **Regressions:** Overall pass rate 0.3636 below gate threshold 1.0000

## Detailed Case Breakdown

| Case ID | Category | Model | Tokens | Latency (ms) | Result | Notes / Details |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `EVAL_RAG_001` | `rag_evaluation` | `gemini-3.5-flash-lite` | 1993 | 4243.24 ms | **PASSED** | All checks passed |
| `EVAL_RAG_002` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2447 | 4442.02 ms | **PASSED** | All checks passed |
| `EVAL_RAG_003` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2093 | 4280.02 ms | **PASSED** | All checks passed |
| `EVAL_RAG_004` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2151 | 4850.02 ms | **PASSED** | All checks passed |
| `EVAL_RAG_005` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2180 | 4559.17 ms | **PASSED** | All checks passed |
| `EVAL_RAG_006` | `rag_evaluation` | `gemini-3.5-flash-lite` | 1669 | 3433.63 ms | **PASSED** | All checks passed |
| `EVAL_RAG_007` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2086 | 4472.07 ms | **PASSED** | All checks passed |
| `EVAL_RAG_008` | `rag_evaluation` | `gemini-3.5-flash-lite` | 1934 | 4693.84 ms | **PASSED** | All checks passed |
| `EVAL_RAG_009` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2107 | 4595.93 ms | **PASSED** | All checks passed |
| `EVAL_RAG_010` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2218 | 5042.86 ms | **PASSED** | All checks passed |
| `EVAL_RAG_011` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2071 | 4703.82 ms | **PASSED** | All checks passed |
| `EVAL_RAG_012` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2100 | 4545.52 ms | **PASSED** | All checks passed |
| `EVAL_RAG_013` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2016 | 3829.63 ms | **PASSED** | All checks passed |
| `EVAL_RAG_014` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2078 | 3833.79 ms | **PASSED** | All checks passed |
| `EVAL_RAG_015` | `rag_evaluation` | `gemini-3.5-flash-lite` | 1737 | 4407.91 ms | **PASSED** | All checks passed |
| `EVAL_RAG_016` | `rag_evaluation` | `gemini-3.5-flash-lite` | 1922 | 4111.34 ms | **PASSED** | All checks passed |
| `EVAL_RAG_017` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2011 | 4115.05 ms | **PASSED** | All checks passed |
| `EVAL_RAG_018` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2123 | 4054.24 ms | **PASSED** | All checks passed |
| `EVAL_RAG_019` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2051 | 4301.86 ms | **PASSED** | All checks passed |
| `EVAL_RAG_020` | `rag_evaluation` | `gemini-3.5-flash-lite` | 2219 | 4722.63 ms | **PASSED** | All checks passed |
| `MEM_001` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 116.74 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_002` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 98.77 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_003` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 96.47 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_004` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 93.47 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_005` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 98.47 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_006` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 112.11 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_007` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 87.67 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_008` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 94.56 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_009` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 116.84 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_010` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 95.28 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_011` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 98.96 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_012` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 104.44 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_013` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 105.83 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_014` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 107.48 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_015` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 97.36 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_016` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 101.59 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_017` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 99.07 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_018` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 103.47 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_019` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 131.94 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_020` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 103.41 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_021` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 125.36 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_022` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 115.64 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_023` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 112.83 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_024` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 97.91 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_025` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 101.0 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_026` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 99.52 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_027` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 101.55 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_028` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 116.39 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_029` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 107.99 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_030` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 121.92 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_031` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 117.46 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_032` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 138.84 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_033` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 93.31 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_034` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 139.71 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
| `MEM_035` | `memory_extraction` | `gemini-3.5-flash-lite` | 0 | 140.25 ms | **FAILED** | Live model execution error: PROVIDER_ERROR |
