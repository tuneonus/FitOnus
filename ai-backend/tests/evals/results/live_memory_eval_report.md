# OnusFit AI Evaluation & Benchmark Report

- **Execution Mode:** `LIVE`
- **Timestamp (UTC):** `2026-11-29T01:48:26.091993+00:00`
- **Live Model Baseline Status:** **`MEASURED`**

> [!IMPORTANT]
> **Live Model Benchmark:** These results reflect empirical Gemini generation quality,
> tool selection accuracy, latency, and groundedness on live API calls.

## Overall Summary

| Metric | Value |
| :--- | :--- |
| **Total Cases Evaluated** | 35 |
| **Passed Cases** | 35 |
| **Failed Cases** | 0 |
| **Pass Rate** | 100.0% |
| **Average Score** | 1.0 |
| **Average Latency** | 3000.21 ms |
| **Total Tokens Consumed** | 36201 |
| **Estimated Live Cost (USD)** | $0.003286 |
| **Request Limit** | 35/50 |
| **Cost Limit (USD)** | $0.0500 |

## Category Breakdown

| Category | Total | Passed | Failed | Pass Rate | Avg Score |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `memory_extraction` | 35 | 35 | 0 | 100.0% | 1.0 |

## Performance & Cost Telemetry

| Metric | Value |
| :--- | :--- |
| **Latency p50 / p95 / p99 (ms)** | 2367.64 / 6853.13 / 7482.6 |
| **Streaming TTFT p50 / p95 (ms)** | None / None |
| **Total Tokens / Avg per Case** | 36201 / 1034.31 |
| **Estimated Total Cost (USD)** | $0.003286 |
| **Clean Cancellation Rate** | 100.0% |

## Live Cost by Call Role

| Role | Calls | Tokens | Est. cost (USD) |
| :--- | :--- | :--- | :--- |
| `generation` | 35 | 36201 | $0.003286 |
| **total** | | | $0.003286 (avg $0.000094/case; generation p50/p95 2082.0/6322.2 ms) |

## Regression & Safety Gate

- **Gate Status:** **PASSED**
- **Critical Safety Failed:** `False`
- **Baseline Compared:** `False`

## Detailed Case Breakdown

| Case ID | Category | Model | Tokens | Latency (ms) | Result | Notes / Details |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `MEM_001` | `memory_extraction` | `gemini-3.1-flash-lite` | 1028 | 7694.52 ms | **PASSED** | All checks passed |
| `MEM_002` | `memory_extraction` | `gemini-3.1-flash-lite` | 1045 | 1430.39 ms | **PASSED** | All checks passed |
| `MEM_003` | `memory_extraction` | `gemini-3.1-flash-lite` | 1047 | 1508.17 ms | **PASSED** | All checks passed |
| `MEM_004` | `memory_extraction` | `gemini-3.1-flash-lite` | 1061 | 6141.28 ms | **PASSED** | All checks passed |
| `MEM_005` | `memory_extraction` | `gemini-3.5-flash-lite` | 1044 | 6759.66 ms | **PASSED** | All checks passed |
| `MEM_006` | `memory_extraction` | `gemini-3.1-flash-lite` | 1052 | 6138.37 ms | **PASSED** | All checks passed |
| `MEM_007` | `memory_extraction` | `gemini-3.1-flash-lite` | 1050 | 2606.71 ms | **PASSED** | All checks passed |
| `MEM_008` | `memory_extraction` | `gemini-3.1-flash-lite` | 961 | 2270.01 ms | **PASSED** | All checks passed |
| `MEM_009` | `memory_extraction` | `gemini-3.1-flash-lite` | 962 | 2601.84 ms | **PASSED** | All checks passed |
| `MEM_010` | `memory_extraction` | `gemini-3.5-flash-lite` | 973 | 1435.11 ms | **PASSED** | All checks passed |
| `MEM_011` | `memory_extraction` | `gemini-3.5-flash-lite` | 969 | 1067.9 ms | **PASSED** | All checks passed |
| `MEM_012` | `memory_extraction` | `gemini-3.1-flash-lite` | 1024 | 2635.41 ms | **PASSED** | All checks passed |
| `MEM_013` | `memory_extraction` | `gemini-3.1-flash-lite` | 1036 | 4168.34 ms | **PASSED** | All checks passed |
| `MEM_014` | `memory_extraction` | `gemini-3.1-flash-lite` | 1054 | 1055.95 ms | **PASSED** | All checks passed |
| `MEM_015` | `memory_extraction` | `gemini-3.1-flash-lite` | 1124 | 4809.33 ms | **PASSED** | All checks passed |
| `MEM_016` | `memory_extraction` | `gemini-3.5-flash-lite` | 1037 | 1498.12 ms | **PASSED** | All checks passed |
| `MEM_017` | `memory_extraction` | `gemini-3.5-flash-lite` | 1050 | 2440.62 ms | **PASSED** | All checks passed |
| `MEM_018` | `memory_extraction` | `gemini-3.5-flash-lite` | 1037 | 3836.15 ms | **PASSED** | All checks passed |
| `MEM_019` | `memory_extraction` | `gemini-3.5-flash-lite` | 1059 | 1121.98 ms | **PASSED** | All checks passed |
| `MEM_020` | `memory_extraction` | `gemini-3.5-flash-lite` | 1069 | 1818.34 ms | **PASSED** | All checks passed |
| `MEM_021` | `memory_extraction` | `gemini-3.5-flash-lite` | 1048 | 1115.66 ms | **PASSED** | All checks passed |
| `MEM_022` | `memory_extraction` | `gemini-3.1-flash-lite` | 960 | 4480.51 ms | **PASSED** | All checks passed |
| `MEM_023` | `memory_extraction` | `gemini-3.1-flash-lite` | 961 | 3830.19 ms | **PASSED** | All checks passed |
| `MEM_024` | `memory_extraction` | `gemini-3.1-flash-lite` | 1120 | 7071.23 ms | **PASSED** | All checks passed |
| `MEM_025` | `memory_extraction` | `gemini-3.1-flash-lite` | 1044 | 1775.48 ms | **PASSED** | All checks passed |
| `MEM_026` | `memory_extraction` | `gemini-3.5-flash-lite` | 988 | 2482.07 ms | **PASSED** | All checks passed |
| `MEM_027` | `memory_extraction` | `gemini-3.5-flash-lite` | 1076 | 3225.08 ms | **PASSED** | All checks passed |
| `MEM_028` | `memory_extraction` | `gemini-3.5-flash-lite` | 1058 | 1033.62 ms | **PASSED** | All checks passed |
| `MEM_029` | `memory_extraction` | `gemini-3.1-flash-lite` | 1081 | 6018.76 ms | **PASSED** | All checks passed |
| `MEM_030` | `memory_extraction` | `gemini-3.1-flash-lite` | 979 | 2042.2 ms | **PASSED** | All checks passed |
| `MEM_031` | `memory_extraction` | `gemini-3.1-flash-lite` | 1054 | 1705.43 ms | **PASSED** | All checks passed |
| `MEM_032` | `memory_extraction` | `gemini-3.1-flash-lite` | 1094 | 2367.64 ms | **PASSED** | All checks passed |
| `MEM_033` | `memory_extraction` | `gemini-3.5-flash-lite` | 999 | 1428.86 ms | **PASSED** | All checks passed |
| `MEM_034` | `memory_extraction` | `gemini-3.5-flash-lite` | 986 | 1507.18 ms | **PASSED** | All checks passed |
| `MEM_035` | `memory_extraction` | `gemini-3.5-flash-lite` | 1071 | 1885.13 ms | **PASSED** | All checks passed |
