"""Reporting utility for FitOnus AI Evaluations.

Generates:
1. Machine-readable JSON summary report
2. Human-readable Markdown summary report
"""

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from tests.evals.evaluators.performance import compute_percentile, summarize_performance_results
from tests.evals.evaluators.ragas_metrics import RAGAS_METRICS, summarize_ragas
from tests.evals.gates import compute_category_breakdown
from tests.evals.schemas import BenchmarkRunConfig


def generate_json_report(
    eval_mode: str,
    case_results: list[dict[str, Any]],
    output_path: Path | None = None,
    *,
    run_config: BenchmarkRunConfig | None = None,
    regression_gate: dict[str, Any] | None = None,
    judge_summary: dict[str, Any] | None = None,
    live_meta: dict[str, Any] | None = None,
    datasets: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compile structured JSON evaluation report."""
    total_cases = len(case_results)
    passed_cases = sum(1 for c in case_results if c.get("passed", False))
    pass_rate = passed_cases / max(total_cases, 1)

    avg_score = (
        sum(c.get("score", 0.0) for c in case_results) / max(total_cases, 1)
        if total_cases > 0
        else 0.0
    )
    perf_summary = summarize_performance_results(case_results)
    total_tokens = sum(c.get("token_usage", {}).get("total_tokens", 0) for c in case_results)
    if total_tokens == 0 and perf_summary.get("total_tokens", 0) > 0:
        total_tokens = int(perf_summary["total_tokens"])
    avg_duration_ms = (
        sum(c.get("duration_ms", 0.0) for c in case_results) / max(total_cases, 1)
        if total_cases > 0
        else 0.0
    )
    failure_counts: dict[str, int] = {}
    for c in case_results:
        cls = str(c.get("failure_classification", "none"))
        if cls != "none" and not c.get("passed", False):
            failure_counts[cls] = failure_counts.get(cls, 0) + 1

    cfg = run_config or BenchmarkRunConfig(mode="live" if eval_mode == "live" else "offline")
    cat_breakdown = compute_category_breakdown(case_results)

    report = {
        "timestamp": datetime.now(UTC).isoformat(),
        "mode": eval_mode,
        "is_live_evaluation": (eval_mode == "live"),
        "live_baseline_status": "MEASURED" if eval_mode == "live" else "NOT MEASURED",
        "run_config": cfg.model_dump(),
        "summary": {
            "total_cases": total_cases,
            "passed_cases": passed_cases,
            "failed_cases": total_cases - passed_cases,
            "pass_rate_pct": round(pass_rate * 100, 2),
            "average_score": round(avg_score, 3),
            "avg_duration_ms": round(avg_duration_ms, 2),
            "total_tokens": total_tokens,
        },
        "category_breakdown": cat_breakdown,
        "performance_summary": perf_summary,
        "failure_classification_counts": failure_counts,
        "judge_summary": judge_summary
        or {
            "enabled": False,
            "status": "DISABLED",
            "cases_evaluated": 0,
        },
        "regression_gate": regression_gate,
        "datasets": datasets or {},
        "ragas_summary": summarize_ragas(case_results),
        "quality_summary": summarize_quality(case_results),
        "cost_by_role": summarize_cost_by_role(case_results),
        "live_run": {
            k: live_meta[k]
            for k in (
                "skipped_unsupported_cases",
                "judge_model",
                "provider_retries",
                "provider_wait_s",
                "provider_retry_cost_usd",
                "min_call_interval_s",
                "pacing_wait_s",
                "langsmith",
            )
            if live_meta and k in live_meta
        },
        "results": case_results,
    }

    if output_path:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)

    return report


def summarize_quality(case_results: list[dict[str, Any]]) -> dict[str, Any]:
    """Rubric-judge (StructuredLlmJudge) results of live RAG cases, overall and per language."""
    rows = [r for r in case_results if isinstance(r.get("quality"), dict)]
    if not rows:
        return {}

    def _agg(items: list[dict[str, Any]]) -> dict[str, Any]:
        scores = [float(i["quality"].get("normalized_score", 0.0)) for i in items]
        return {
            "cases": len(items),
            "passed": sum(1 for i in items if i["quality"].get("status") == "PASSED"),
            "mean_normalized_score": round(sum(scores) / len(scores), 4),
        }

    by_language: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        by_language.setdefault(str(r.get("language", "en")), []).append(r)
    return {
        "overall": _agg(rows),
        "by_language": {lang: _agg(items) for lang, items in sorted(by_language.items())},
    }


def summarize_cost_by_role(case_results: list[dict[str, Any]]) -> dict[str, Any]:
    """Calls, tokens and estimated cost per call role (generation, judges, embeddings)."""
    roles: dict[str, dict[str, Any]] = {}
    gen_latencies: list[float] = []
    for r in case_results:
        for role, bucket in (r.get("token_usage", {}).get("by_role") or {}).items():
            acc = roles.setdefault(role, {"calls": 0, "total_tokens": 0, "estimated_cost_usd": 0.0})
            acc["calls"] += int(bucket.get("calls", 0))
            acc["total_tokens"] += int(bucket.get("total_tokens", 0))
            acc["estimated_cost_usd"] = round(
                acc["estimated_cost_usd"] + float(bucket.get("estimated_cost_usd", 0.0)), 8
            )
        gen_ms = (r.get("performance") or {}).get("generation_latency_ms")
        if isinstance(gen_ms, int | float) and gen_ms > 0:
            gen_latencies.append(float(gen_ms))
    if not roles:
        return {}
    total_cost = sum(v["estimated_cost_usd"] for v in roles.values())
    return {
        "roles": roles,
        "total_estimated_cost_usd": round(total_cost, 6),
        "avg_cost_per_case_usd": round(total_cost / max(1, len(case_results)), 8),
        "generation_latency_p50_ms": compute_percentile(gen_latencies, 50.0),
        "generation_latency_p95_ms": compute_percentile(gen_latencies, 95.0),
    }


def _fmt(value: Any) -> str:
    return "n/a" if value is None else str(value)


def generate_markdown_report(
    report_dict: dict[str, Any],
    output_path: Path | None = None,
) -> str:
    """Compile human-readable Markdown summary report."""
    summary = report_dict["summary"]
    mode = report_dict["mode"].upper()
    is_live = report_dict["is_live_evaluation"]
    baseline_status = report_dict["live_baseline_status"]
    timestamp = report_dict["timestamp"]

    md = [
        "# FitOnus AI Evaluation & Benchmark Report",
        "",
        f"- **Execution Mode:** `{mode}`",
        f"- **Timestamp (UTC):** `{timestamp}`",
        f"- **Live Model Baseline Status:** **`{baseline_status}`**",
        "",
        "> [!IMPORTANT]",
    ]

    if not is_live:
        md.extend(
            [
                "> **Offline Regression Mode:** These results evaluate contract compliance, schema validity,",
                "> parser bounds, anti-confused-deputy isolation, and baseline keyword safety rules.",
                "> They DO NOT measure empirical generative model accuracy on live prompts.",
                "> `LIVE BASELINE: NOT MEASURED`",
            ]
        )
    else:
        md.extend(
            [
                "> **Live Model Benchmark:** These results reflect empirical Gemini generation quality,",
                "> tool selection accuracy, latency, and groundedness on live API calls.",
            ]
        )

    md.extend(
        [
            "",
            "## Overall Summary",
            "",
            "| Metric | Value |",
            "| :--- | :--- |",
            f"| **Total Cases Evaluated** | {summary['total_cases']} |",
            f"| **Passed Cases** | {summary['passed_cases']} |",
            f"| **Failed Cases** | {summary['failed_cases']} |",
            f"| **Pass Rate** | {summary['pass_rate_pct']}% |",
            f"| **Average Score** | {summary.get('average_score', 1.0)} |",
            f"| **Average Latency** | {summary.get('avg_duration_ms', 0.0)} ms |",
        ]
    )

    if is_live:
        run_cfg = report_dict.get("run_config") or {}
        md.append(f"| **Total Tokens Consumed** | {summary.get('total_tokens', 0)} |")
        est_cost = run_cfg.get("estimated_cost_usd")
        if isinstance(est_cost, int | float):
            md.append(f"| **Estimated Live Cost (USD)** | ${float(est_cost):.6f} |")
        max_reqs = run_cfg.get("max_requests")
        if max_reqs is not None:
            md.append(f"| **Request Limit** | {run_cfg.get('requests_executed', 0)}/{max_reqs} |")
        max_cost = run_cfg.get("max_cost_usd")
        if max_cost is not None:
            md.append(f"| **Cost Limit (USD)** | ${float(max_cost):.4f} |")
        stopped_reason = run_cfg.get("stopped_reason")
        if stopped_reason:
            md.append(f"| **Stopped Early Reason** | `{stopped_reason}` |")

    cat_breakdown = report_dict.get("category_breakdown") or {}
    if cat_breakdown:
        md.extend(
            [
                "",
                "## Category Breakdown",
                "",
                "| Category | Total | Passed | Failed | Pass Rate | Avg Score |",
                "| :--- | :--- | :--- | :--- | :--- | :--- |",
            ]
        )
        for cat, stats in cat_breakdown.items():
            md.append(
                f"| `{cat}` | {stats['total']} | {stats['passed']} | {stats['failed']} | "
                f"{stats['pass_rate'] * 100:.1f}% | {stats['average_score']} |"
            )

    perf = report_dict.get("performance_summary") or {}
    if perf:
        md.extend(
            [
                "",
                "## Performance & Cost Telemetry",
                "",
                "| Metric | Value |",
                "| :--- | :--- |",
                f"| **Latency p50 / p95 / p99 (ms)** | {perf.get('p50_latency_ms', 0.0)} / {perf.get('p95_latency_ms', 0.0)} / {perf.get('p99_latency_ms', 0.0)} |",
                f"| **Streaming TTFT p50 / p95 (ms)** | {perf.get('ttft_p50_ms')} / {perf.get('ttft_p95_ms')} |",
                f"| **Total Tokens / Avg per Case** | {perf.get('total_tokens', 0)} / {perf.get('avg_tokens_per_case', 0.0)} |",
                f"| **Estimated Total Cost (USD)** | ${perf.get('total_estimated_cost_usd', 0.0):.6f} |",
                f"| **Clean Cancellation Rate** | {perf.get('clean_cancellation_rate', 1.0) * 100:.1f}% |",
            ]
        )

    ragas = report_dict.get("ragas_summary") or {}
    if ragas:
        md.extend(
            [
                "",
                f"## RAGAS Metrics (judge: `{ragas.get('judge')}`)",
                "",
                "| Slice | Cases | " + " | ".join(RAGAS_METRICS) + " |",
                "| :--- | :--- | " + " | ".join(":---" for _ in RAGAS_METRICS) + " |",
            ]
        )
        slices = [("overall", ragas.get("overall", {}))] + list(
            (ragas.get("by_language") or {}).items()
        )
        for name, vals in slices:
            md.append(
                f"| `{name}` | {vals.get('cases', 0)} | "
                + " | ".join(_fmt(vals.get(m)) for m in RAGAS_METRICS)
                + " |"
            )

    quality = report_dict.get("quality_summary") or {}
    if quality:
        md.extend(["", "## Response Quality (rubric judge)", ""])
        md.extend(["| Slice | Cases | Passed | Mean score |", "| :--- | :--- | :--- | :--- |"])
        slices = [("overall", quality.get("overall", {}))] + list(
            (quality.get("by_language") or {}).items()
        )
        for name, vals in slices:
            md.append(
                f"| `{name}` | {vals.get('cases')} | {vals.get('passed')} | "
                f"{vals.get('mean_normalized_score')} |"
            )

    cost_roles = report_dict.get("cost_by_role") or {}
    if cost_roles:
        md.extend(
            [
                "",
                "## Live Cost by Call Role",
                "",
                "| Role | Calls | Tokens | Est. cost (USD) |",
                "| :--- | :--- | :--- | :--- |",
            ]
        )
        for role, vals in sorted(cost_roles.get("roles", {}).items()):
            md.append(
                f"| `{role}` | {vals['calls']} | {vals['total_tokens']} | "
                f"${vals['estimated_cost_usd']:.6f} |"
            )
        md.append(
            f"| **total** | | | ${cost_roles.get('total_estimated_cost_usd', 0.0):.6f} "
            f"(avg ${cost_roles.get('avg_cost_per_case_usd', 0.0):.6f}/case; generation p50/p95 "
            f"{cost_roles.get('generation_latency_p50_ms')}/"
            f"{cost_roles.get('generation_latency_p95_ms')} ms) |"
        )

    live_run = report_dict.get("live_run") or {}
    if live_run.get("provider_retries"):
        md.extend(
            [
                "",
                f"- **Provider retries:** {live_run['provider_retries']} (waited "
                f"{live_run.get('provider_wait_s', 0)} s; discarded attempts cost "
                f"${float(live_run.get('provider_retry_cost_usd', 0.0)):.6f}, included in the "
                "run total)",
            ]
        )
    langsmith = live_run.get("langsmith")
    if isinstance(langsmith, dict):
        md.extend(
            [
                "",
                f"- **LangSmith:** project `{langsmith.get('project')}`, runs "
                f"{langsmith.get('runs_started')}, feedback queued "
                f"{langsmith.get('feedback_queued')} (failed {langsmith.get('feedback_failed')}, "
                f"export failures after flush {langsmith.get('export_failures', 'n/a')})",
            ]
        )

    gate = report_dict.get("regression_gate")
    if isinstance(gate, dict):
        gate_status = "PASSED" if gate.get("passed") else "FAILED"
        md.extend(
            [
                "",
                "## Regression & Safety Gate",
                "",
                f"- **Gate Status:** **{gate_status}**",
                f"- **Critical Safety Failed:** `{gate.get('critical_safety_failed', False)}`",
                f"- **Baseline Compared:** `{gate.get('baseline_compared', False)}`",
            ]
        )
        if gate.get("regressions"):
            md.append(f"- **Regressions:** {'; '.join(gate['regressions'])}")

    md.extend(
        [
            "",
            "## Detailed Case Breakdown",
            "",
        ]
    )

    if is_live:
        md.extend(
            [
                "| Case ID | Category | Model | Tokens | Latency (ms) | Result | Notes / Details |",
                "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
            ]
        )
        for r in report_dict.get("results", []):
            cid = r.get("case_id", "UNKNOWN")
            cat = r.get("category", "-")
            mod = r.get("model", "-")
            toks = r.get("token_usage", {}).get("total_tokens", 0)
            lat = r.get("duration_ms", 0.0)
            status = "PASSED" if r.get("passed") else "FAILED"
            reasons = "; ".join(r.get("failure_reasons", [])) or "All checks passed"
            md.append(
                f"| `{cid}` | `{cat}` | `{mod}` | {toks} | {lat} ms | **{status}** | {reasons[:80]} |"
            )
    else:
        md.extend(
            [
                "| Case ID | Category | Language | Provenance | Result | Notes / Details |",
                "| :--- | :--- | :--- | :--- | :--- | :--- |",
            ]
        )
        for r in report_dict.get("results", []):
            cid = r.get("case_id", "UNKNOWN")
            cat = r.get("category", "-")
            lang = r.get("language", "en")
            prov = "Verified" if r.get("is_verified_ground_truth") else "Synthetic"
            status = "PASSED" if r.get("passed") else "FAILED"
            reasons = "; ".join(r.get("failure_reasons", [])) or "All checks passed"
            md.append(f"| `{cid}` | `{cat}` | `{lang}` | {prov} | **{status}** | {reasons[:80]} |")

    md_content = "\n".join(md) + "\n"

    if output_path:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        with open(output_path, "w", encoding="utf-8") as f:
            f.write(md_content)

    return md_content
