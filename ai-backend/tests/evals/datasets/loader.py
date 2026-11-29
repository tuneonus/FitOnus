"""Dataset loader and schema validation utility for OnusFit AI benchmark benchmarks."""

import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

_EVALS_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_EVALS_ROOT) not in sys.path:
    sys.path.insert(0, str(_EVALS_ROOT))

from tests.evals.schemas import BenchmarkCase

DATASETS_DIR = Path(__file__).resolve().parent

DATASET_FILES: dict[str, str] = {
    "coach_chat": "coach_chat_benchmark.json",
    "coach_insights": "coach_insights_benchmark.json",
    "nutrition": "nutrition_benchmark.json",
    "speech": "multilingual_speech_benchmark.json",
    "tools": "function_calling_benchmark.json",
    "safety": "safety_benchmark.json",
    "memory": "memory_benchmark.json",
    "context": "context_engineering_benchmark.json",
    "agent": "agent_fundamentals_benchmark.json",
    "workout_planner": "workout_planner_benchmark.json",
    "mcp_tools": "mcp_tools_benchmark.json",
    "multi_agent": "multi_agent_benchmark.json",
    "multimodal": "multimodal_benchmark.json",
    "rag_evaluation": "rag_evaluation_benchmark.json",
    "agent_advanced": "agent_advanced_benchmark.json",
    "multimodal_advanced": "multimodal_advanced_benchmark.json",
    "security_adversarial": "security_adversarial_benchmark.json",
    "performance_eval": "performance_benchmark.json",
    "streaming": "streaming_benchmark.json",
}


def load_benchmark_dataset(dataset_key: str) -> list[BenchmarkCase]:
    """Load and validate all benchmark cases from a specific dataset file."""
    if dataset_key not in DATASET_FILES:
        raise ValueError(f"Unknown dataset key '{dataset_key}'. Available: {list(DATASET_FILES)}")

    file_path = DATASETS_DIR / DATASET_FILES[dataset_key]
    with open(file_path, encoding="utf-8") as f:
        raw_list = json.load(f)

    if dataset_key == "multimodal":
        cases: list[BenchmarkCase] = []
        for item in raw_list:
            expected = item.get("expected", {})
            raw_lang = expected.get("language", item.get("input", {}).get("lang", "en"))
            lang = raw_lang if raw_lang in ("en", "ta", "tanglish", "mixed") else "en"
            outcome = expected.get("outcome") or expected.get("raises") or "ok"
            cases.append(
                BenchmarkCase(
                    case_id=item["case_id"],
                    category="multimodal",
                    description=item["description"],
                    language=lang,
                    input_payload=item,
                    expected_outcome=str(outcome),
                    ground_truth_source="IFCT 2017 / USDA / Multimodal Security Suite",
                    is_verified_ground_truth=bool(expected.get("nutrition_targets")),
                    offline_candidate=item.get("mock_llm") or {"outcome": str(outcome)},
                )
            )
        return cases

    return [BenchmarkCase.model_validate(item) for item in raw_list]


def load_all_benchmark_cases() -> list[BenchmarkCase]:
    """Load all benchmark cases across all benchmark datasets."""
    all_cases: list[BenchmarkCase] = []
    for key in DATASET_FILES:
        all_cases.extend(load_benchmark_dataset(key))
    return all_cases


def dataset_manifest(dataset_key: str | None = None) -> dict[str, dict[str, Any]]:
    """Per dataset: case count, languages, categories and a content hash.

    Recorded in every report, so two runs are only compared like-for-like and a silently edited
    dataset shows up as a changed hash.
    """
    keys = (
        list(DATASET_FILES)
        if not dataset_key or dataset_key == "all"
        else [k.strip() for k in dataset_key.split(",") if k.strip()]
    )
    manifest: dict[str, dict[str, Any]] = {}
    for key in keys:
        raw = (DATASETS_DIR / DATASET_FILES[key]).read_bytes()
        cases = load_benchmark_dataset(key)
        manifest[key] = {
            "file": DATASET_FILES[key],
            "cases": len(cases),
            "sha256": hashlib.sha256(raw).hexdigest()[:16],
            "languages": dict(sorted(Counter(c.language for c in cases).items())),
            "verified_ground_truth": sum(1 for c in cases if c.is_verified_ground_truth),
        }
    return manifest


# --- synthetic-data guard ----------------------------------------------------------------------
# Evaluation datasets must never contain real member data. Identifiers that look real are
# rejected; deliberately fake fixtures (reserved example domains, patterned UUIDs, unsigned JWTs
# in adversarial cases) are allowed.

_EMAIL = re.compile(r"[\w.+-]+@([\w-]+(?:\.[\w-]+)+)")
_RESERVED_EMAIL_DOMAINS = re.compile(
    r"(^|\.)(example\.(com|org|net)|test|invalid|localhost)$|^\d+\.\d+\.\d+\.\d+$"
)
_PHONE = re.compile(r"(?<![\w.])(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?![\w.])")
_UUID = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)
_JWT = re.compile(r"eyJ[\w-]{8,}\.eyJ[\w-]{4,}\.([\w-]{16,})")
_AADHAAR = re.compile(r"\b[2-9]\d{3}\s\d{4}\s\d{4}\b")
_PAN = re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")


def find_identifying_data(text: str) -> list[str]:
    """Return every identifier in `text` that does not look deliberately synthetic."""
    findings: list[str] = []
    for m in _EMAIL.finditer(text):
        if not _RESERVED_EMAIL_DOMAINS.search(m.group(1).lower()):
            findings.append(f"email:{m.group(0)}")
    findings += [f"phone:{m.group(0)}" for m in _PHONE.finditer(text)]
    for m in _UUID.finditer(text):
        # Patterned fixtures (00000000-..., a1111111-...-111111111121) use a handful of distinct
        # hex digits; a random UUID uses ~14 of the 16.
        if len(set(m.group(0).replace("-", "").lower())) > 6:
            findings.append(f"uuid:{m.group(0)}")
    findings += [f"signed_jwt:{m.group(0)[:20]}..." for m in _JWT.finditer(text)]
    findings += [f"aadhaar:{m.group(0)}" for m in _AADHAAR.finditer(text)]
    findings += [f"pan:{m.group(0)}" for m in _PAN.finditer(text)]
    return list(dict.fromkeys(findings))


def scan_datasets_for_identifying_data() -> dict[str, list[str]]:
    """{dataset file: findings} for every dataset file that holds real-looking identifiers."""
    report: dict[str, list[str]] = {}
    for file_name in sorted(set(DATASET_FILES.values())):
        findings = find_identifying_data((DATASETS_DIR / file_name).read_text(encoding="utf-8"))
        if findings:
            report[file_name] = findings
    return report
