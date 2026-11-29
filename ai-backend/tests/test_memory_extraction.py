"""Tests for AI Coach Memory Extraction service and API endpoint."""

import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from google.genai import _transformers
from pydantic import ValidationError

from conftest import FakeLlm, make_token
from onusfit_ai.features.coach.application.extraction import extract_coach_memories
from onusfit_ai.features.coach.application.prompts.memory_extraction import (
    build_memory_extraction_prompt,
)
from onusfit_ai.features.coach.domain.chat import ChatTurn
from onusfit_ai.features.coach.domain.memory import (
    ExtractedMemoryCandidate,
    GeminiMemoryExtractionOutput,
    MemoryExtractionRequest,
)
from onusfit_ai.shared.contracts.common import ModelSelection
from onusfit_ai.shared.llm.errors import LlmServiceError

URL = "/internal/v1/ai/coach/memories/extract"


def auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {make_token()}"}


def sample_request() -> dict:
    return {
        "turns": [
            {"role": "user", "text": "I cannot do overhead press because my right shoulder aches."},
            {"role": "assistant", "text": "Understood, we will substitute lateral raises instead."},
            {"role": "user", "text": "Also I prefer working out at 6am before work."},
        ],
        "existingMemories": ["Lacto-vegetarian diet"],
        "model": {"primary": "gemini-2.5-flash-lite", "fallback": "gemini-2.5-flash"},
        "deadlineMs": 15000,
    }


def test_build_memory_extraction_prompt_structure() -> None:
    turns = [
        ChatTurn(role="user", text="Naan kaalaila 6 manikku gym poven."),
        ChatTurn(role="assistant", text="Super, morning workouts boost focus."),
    ]
    prompt = build_memory_extraction_prompt(turns, existing_memories=["No red meat"])

    assert "KNOWN EXISTING USER MEMORIES (DO NOT DUPLICATE):" in prompt
    assert "- No red meat" in prompt
    assert "<conversation>" in prompt
    assert "[USER]: Naan kaalaila 6 manikku gym poven." in prompt
    assert "[COACH]: Super, morning workouts boost focus." in prompt
    assert "</conversation>" in prompt
    assert "MULTILINGUAL SUPPORT (ENGLISH, TAMIL & TANGLISH)" in prompt


@pytest.mark.asyncio
async def test_extract_coach_memories_service(fake_llm: FakeLlm) -> None:
    mock_candidate = ExtractedMemoryCandidate(
        category="injuries",
        text="Right shoulder pain prevents overhead pressing",
        confidence=0.95,
        sensitive=True,
        source_quote="I cannot do overhead press because my right shoulder aches.",
    )
    fake_llm.parsed = GeminiMemoryExtractionOutput(candidates=[mock_candidate])

    request = MemoryExtractionRequest(
        turns=[
            ChatTurn(
                role="user", text="I cannot do overhead press because my right shoulder aches."
            )
        ],
        existing_memories=[],
        model=ModelSelection(primary="gemini-2.5-flash-lite", fallback="gemini-2.5-flash"),
        deadline_ms=15000,
    )

    response = await extract_coach_memories(request, fake_llm, trace_id="trace-test-1")

    assert len(response.candidates) == 1
    assert response.candidates[0].category == "injuries"
    assert response.candidates[0].sensitive is True
    assert response.candidates[0].confidence == 0.95
    assert response.trace_id == "trace-test-1"


@pytest.mark.asyncio
async def test_extract_coach_memories_enforces_sensitivity(fake_llm: FakeLlm) -> None:
    # Model hallucinated sensitive=False for an injury category
    mock_candidate = ExtractedMemoryCandidate(
        category="injuries",
        text="Severe knee pain on squats",
        confidence=0.90,
        sensitive=False,  # Wrongly set by model
        source_quote="My knee hurts",
    )
    fake_llm.parsed = GeminiMemoryExtractionOutput(candidates=[mock_candidate])

    request = MemoryExtractionRequest(
        turns=[ChatTurn(role="user", text="My knee hurts on squats")],
        existing_memories=[],
        model=ModelSelection(primary="gemini-2.5-flash-lite", fallback="gemini-2.5-flash"),
        deadline_ms=15000,
    )

    response = await extract_coach_memories(request, fake_llm, trace_id="trace-test-2")

    # Guardrail must enforce sensitive=True
    assert response.candidates[0].sensitive is True


@pytest.mark.asyncio
async def test_extract_coach_memories_safety_block_raises(fake_llm: FakeLlm) -> None:
    fake_llm.finish_reason = "SAFETY"

    request = MemoryExtractionRequest(
        turns=[ChatTurn(role="user", text="unsafe statement")],
        existing_memories=[],
        model=ModelSelection(primary="gemini-2.5-flash-lite", fallback=None),
        deadline_ms=15000,
    )

    with pytest.raises(LlmServiceError) as exc_info:
        await extract_coach_memories(request, fake_llm, trace_id="trace-safety")

    assert exc_info.value.code == "PROVIDER_UNAVAILABLE"


def test_memory_extraction_api_endpoint_success(client: TestClient, fake_llm: FakeLlm) -> None:
    mock_candidate = ExtractedMemoryCandidate(
        category="workout",
        text="Prefers training early at 6 AM",
        confidence=0.92,
        sensitive=False,
        source_quote="I prefer working out at 6am before work.",
    )
    fake_llm.parsed = GeminiMemoryExtractionOutput(candidates=[mock_candidate])

    response = client.post(
        URL,
        json=sample_request(),
        headers=auth() | {"X-Request-Id": "req-mem-123"},
    )

    assert response.status_code == 200
    data = response.json()
    assert len(data["candidates"]) == 1
    assert data["candidates"][0]["category"] == "workout"
    assert data["candidates"][0]["text"] == "Prefers training early at 6 AM"
    assert data["candidates"][0]["sensitive"] is False
    assert data["traceId"] == "req-mem-123"


def test_memory_extraction_api_requires_auth(client: TestClient) -> None:
    response = client.post(URL, json=sample_request())
    assert response.status_code == 401


# Regression: Phase 09 live run, Gemini 400 INVALID_ARGUMENT on `additionalProperties`.
VALID_CANDIDATE = {
    "category": "injuries",
    "text": "Right shoulder aches during overhead press.",
    "confidence": 0.9,
    "sensitive": True,
    "sourceQuote": "my right shoulder aches",
}


def test_memory_extraction_schema_omits_additional_properties() -> None:
    schema = GeminiMemoryExtractionOutput.model_json_schema()
    assert "additionalProperties" not in json.dumps(schema)
    candidate = schema["$defs"]["ExtractedMemoryCandidate"]
    assert {"category", "text", "confidence", "sourceQuote"} <= set(candidate["required"])


def test_memory_extraction_schema_converts_for_gemini_developer_api() -> None:
    developer_api_client = SimpleNamespace(vertexai=False)
    converted = _transformers.t_schema(developer_api_client, GeminiMemoryExtractionOutput)  # type: ignore[arg-type]
    assert converted is not None
    assert "additional_properties" not in json.dumps(converted.model_dump(exclude_none=True))


def test_memory_extraction_validation_still_rejects_unknown_fields() -> None:
    assert GeminiMemoryExtractionOutput.model_validate({"candidates": [VALID_CANDIDATE]})
    with pytest.raises(ValidationError):
        GeminiMemoryExtractionOutput.model_validate({"candidates": [], "extra": 1})
    with pytest.raises(ValidationError):
        GeminiMemoryExtractionOutput.model_validate(
            {"candidates": [{**VALID_CANDIDATE, "unexpected": "x"}]}
        )
    # The Node-facing response contract keeps its strict schema.
    assert "additionalProperties" in str(ExtractedMemoryCandidate.model_json_schema())


# Regression: MEM_030 (live), a restated known fact must not become a new memory.
def test_prompt_dedups_by_meaning_across_languages() -> None:
    prompt = build_memory_extraction_prompt(
        [ChatTurn(role="user", text="any")], existing_memories=["[FOOD]: Does not eat eggs"]
    )
    assert "Compare by MEANING, not wording, language, or script" in prompt
    assert "ONLY if it adds a new detail or changes it" in prompt


def _candidate(text: str, supersedes: str | None = None) -> ExtractedMemoryCandidate:
    return ExtractedMemoryCandidate(
        category="food",
        text=text,
        confidence=0.9,
        source_quote="quote",
        supersedes_quote=supersedes,
    )


@pytest.mark.asyncio
async def test_extraction_drops_restated_known_fact_but_keeps_new_and_updated(
    fake_llm: FakeLlm,
) -> None:
    fake_llm.parsed = GeminiMemoryExtractionOutput(
        candidates=[
            _candidate("does not eat eggs."),  # restatement of the tagged memory
            _candidate("Now eats eggs", supersedes="Does not eat eggs"),  # update
            _candidate("Does not eat eggs", supersedes="Vegan"),  # update with same wording
            _candidate("Prefers paneer for protein"),  # genuinely new
        ]
    )
    request = MemoryExtractionRequest(
        turns=[ChatTurn(role="user", text="any")],
        existing_memories=["[FOOD]: Does not eat eggs", "Vegan"],
        model=ModelSelection(primary="gemini-3.5-flash-lite"),
    )

    response = await extract_coach_memories(request, fake_llm, trace_id="t")  # type: ignore[arg-type]

    assert [c.text for c in response.candidates] == [
        "Now eats eggs",
        "Does not eat eggs",
        "Prefers paneer for protein",
    ]
