"""Workflow checkpointing building blocks (Phase 05): configuration, encryption, serialization.

No database here: tests/test_checkpoint_postgres_integration.py covers PostgreSQL.
"""

import base64
import logging
from typing import Any

import pytest
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer

from checkpoint_fakes import OTHER_KEY, TEST_KEY, plan_request, serializer
from onusfit_ai.features.workout_planner.application.context import AssembledWorkoutContext
from onusfit_ai.features.workout_planner.application.generator import WorkoutPlanGenerator
from onusfit_ai.features.workout_planner.domain.review import (
    PlanReviewDecision,
    ReviewDecisionKind,
    allowed_decisions,
)
from onusfit_ai.shared.checkpointing.serde import (
    AesGcmCipher,
    CheckpointCryptoError,
    StrictEncryptedSerializer,
    key_id,
)
from onusfit_ai.shared.config.checkpointing import (
    checkpoint_problems,
    decode_key,
    read_checkpoint_settings,
)
from onusfit_ai.shared.config.config import configuration_problems
from onusfit_ai.shared.logging import annotate_trace, collect_trace_annotations

KEY_B64 = base64.b64encode(TEST_KEY).decode()
URL = "postgresql://cp_role:pw@db.example.test:5432/app?sslmode=require"


def enabled_env(**overrides: str) -> dict[str, str]:
    env = {
        "AI_CHECKPOINTER_ENABLED": "true",
        "AI_CHECKPOINT_DATABASE_URL": URL,
        "AI_CHECKPOINT_ENCRYPTION_KEY": KEY_B64,
    }
    env.update(overrides)
    return env


# --- configuration -----------------------------------------------------------------------------------


def test_checkpointing_is_off_by_default_and_needs_nothing_then() -> None:
    assert checkpoint_problems({}, environment="production") == []
    settings = read_checkpoint_settings({}, environment="production")
    assert settings.enabled is False


def test_a_complete_production_configuration_has_no_problems() -> None:
    assert checkpoint_problems(enabled_env(), environment="production") == []
    settings = read_checkpoint_settings(enabled_env(), environment="production")
    assert settings.enabled and settings.encryption_key == TEST_KEY
    assert settings.lease_ttl_s >= settings.run_timeout_s + 30


@pytest.mark.parametrize(
    ("overrides", "expected"),
    [
        ({"AI_CHECKPOINTER_ENABLED": "maybe"}, "AI_CHECKPOINTER_ENABLED must be true/false"),
        ({"AI_CHECKPOINT_DATABASE_URL": ""}, "AI_CHECKPOINT_DATABASE_URL is not set"),
        ({"AI_CHECKPOINT_DATABASE_URL": "mysql://x"}, "must be a postgresql:// URL"),
        ({"AI_CHECKPOINT_ENCRYPTION_KEY": ""}, "AI_CHECKPOINT_ENCRYPTION_KEY is not set"),
        ({"AI_CHECKPOINT_ENCRYPTION_KEY": "c2hvcnQ="}, "must be 32 random bytes in base64"),
        ({"AI_CHECKPOINT_ENCRYPTION_PREVIOUS_KEYS": "nope"}, "comma-separated list"),
        ({"AI_CHECKPOINT_POOL_MAX_SIZE": "0"}, "AI_CHECKPOINT_POOL_MAX_SIZE"),
        ({"AI_CHECKPOINT_THREAD_TTL_HOURS": "0.5"}, "AI_CHECKPOINT_THREAD_TTL_HOURS"),
        ({"AI_CHECKPOINT_MAX_ACTIVE_THREADS_PER_USER": "x"}, "MAX_ACTIVE_THREADS_PER_USER"),
        ({"AI_CHECKPOINT_RUN_TIMEOUT_S": "500"}, "AI_CHECKPOINT_RUN_TIMEOUT_S"),
        (
            {"AI_CHECKPOINT_RUN_TIMEOUT_S": "24", "AI_CHECKPOINT_LEASE_TTL_S": "30"},
            "AI_CHECKPOINT_LEASE_TTL_S must be at least",
        ),
        ({"AI_CHECKPOINT_SWEEP_INTERVAL_S": "1"}, "AI_CHECKPOINT_SWEEP_INTERVAL_S"),
    ],
)
def test_each_bad_setting_is_named_without_its_value(
    overrides: dict[str, str], expected: str
) -> None:
    problems = checkpoint_problems(enabled_env(**overrides), environment="development")
    assert any(expected in p for p in problems), problems
    joined = " ".join(problems)
    assert KEY_B64 not in joined and "cp_role:pw" not in joined  # secrets are never echoed


def test_production_requires_tls_to_the_checkpoint_database() -> None:
    env = enabled_env(AI_CHECKPOINT_DATABASE_URL="postgresql://u:p@db.example.test/app")
    assert checkpoint_problems(env, environment="development") == []
    assert any("sslmode=require" in p for p in checkpoint_problems(env, environment="production"))


def test_checkpoint_problems_stop_a_production_start(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AI_CHECKPOINTER_ENABLED", "true")
    monkeypatch.delenv("AI_CHECKPOINT_DATABASE_URL", raising=False)
    assert any("AI_CHECKPOINT_DATABASE_URL" in p for p in configuration_problems())


def test_keys_are_accepted_in_standard_and_url_safe_base64() -> None:
    key = bytes([251, 255] * 16)  # produces '+' '/' vs '-' '_'
    assert decode_key(base64.b64encode(key).decode()) == key
    assert decode_key(base64.urlsafe_b64encode(key).decode().rstrip("=")) == key
    assert decode_key("not base64 at all!") is None
    assert decode_key(base64.b64encode(b"x" * 16).decode()) is None  # AES-128 is refused


# --- encryption ---------------------------------------------------------------------------------------


def test_cipher_round_trips_with_a_fresh_nonce_and_a_key_id_but_never_the_key() -> None:
    cipher = AesGcmCipher(TEST_KEY)
    name1, sealed1 = cipher.encrypt(b"member data")
    name2, sealed2 = cipher.encrypt(b"member data")
    assert name1 == name2 == f"aesgcm.{key_id(TEST_KEY)}"
    assert sealed1 != sealed2  # random nonce per blob
    assert b"member data" not in sealed1 and TEST_KEY not in sealed1
    assert cipher.decrypt(name1, sealed1) == b"member data"


def test_tampered_ciphertext_and_unknown_keys_are_refused() -> None:
    cipher = AesGcmCipher(TEST_KEY)
    name, sealed = cipher.encrypt(b"payload")
    flipped = sealed[:-1] + bytes([sealed[-1] ^ 1])
    with pytest.raises(CheckpointCryptoError, match="authentication"):
        cipher.decrypt(name, flipped)
    with pytest.raises(CheckpointCryptoError, match="unknown"):
        AesGcmCipher(OTHER_KEY).decrypt(name, sealed)
    with pytest.raises(CheckpointCryptoError, match="unknown"):
        cipher.decrypt("aes", sealed)


def test_a_rotated_key_still_reads_old_blobs_and_writes_with_the_new_key() -> None:
    old_name, old_sealed = AesGcmCipher(TEST_KEY).encrypt(b"before rotation")
    rotated = AesGcmCipher(OTHER_KEY, previous=[TEST_KEY])
    assert rotated.decrypt(old_name, old_sealed) == b"before rotation"
    new_name, _ = rotated.encrypt(b"after")
    assert new_name == f"aesgcm.{key_id(OTHER_KEY)}"


def test_keys_must_be_256_bit() -> None:
    with pytest.raises(ValueError):
        AesGcmCipher(b"short")


def test_unencrypted_blobs_are_refused_on_read() -> None:
    serde = serializer()
    plain = JsonPlusSerializer().dumps_typed({"injected": True})
    with pytest.raises(CheckpointCryptoError, match="unencrypted"):
        serde.loads_typed(plain)
    assert isinstance(serde, StrictEncryptedSerializer)


# --- the allow-list ---------------------------------------------------------------------------------


async def test_every_planner_state_type_round_trips_without_a_blocked_type(
    caplog: pytest.LogCaptureFixture,
) -> None:
    serde = serializer()
    request = plan_request(
        physical_limitations=["mild knee pain"],
        model={"primary": "admin-workout-model", "fallback": "admin-fallback-model"},
    )
    ctx = AssembledWorkoutContext(
        user_id=request.user_id,
        goal=request.goal,
        experience_level=request.experience_level,
        available_equipment=request.available_equipment,
        days_per_week=3,
        session_duration_minutes=45,
        environment=request.environment,
        physical_limitations=request.physical_limitations,
        target_muscles=[],
        preferred_exercises=[],
        excluded_exercises=[],
        language="en",
    )
    plan, validation = await WorkoutPlanGenerator().generate_workout_plan(request, ctx, llm=None)
    decision = PlanReviewDecision(decision="revise", feedback="fewer squats")
    values: list[Any] = [
        request,
        ctx,
        plan,
        validation,
        decision,
        ReviewDecisionKind.APPROVE,
        [plan.schedule_days[0].exercises[0]],
    ]
    with caplog.at_level(logging.WARNING):
        for value in values:
            restored = serde.loads_typed(serde.dumps_typed(value))
            assert restored == value
            assert type(restored) is type(value)
    assert not [r for r in caplog.records if "deserializ" in r.getMessage().lower()]


def test_a_type_outside_the_allow_list_is_never_revived(caplog: pytest.LogCaptureFixture) -> None:
    class NotAllowed:
        def __init__(self) -> None:
            self.value = 1

    from pydantic import BaseModel

    class Smuggled(BaseModel):
        value: int = 1

    serde = serializer()
    with caplog.at_level(logging.WARNING):
        restored = serde.loads_typed(serde.dumps_typed(Smuggled()))
    assert not isinstance(restored, Smuggled)
    assert any("Blocked deserialization" in r.getMessage() for r in caplog.records)


# --- review rules -------------------------------------------------------------------------------------


def test_review_decisions_follow_the_safety_and_revision_rules() -> None:
    from onusfit_ai.features.workout_planner.domain.contracts import PlanValidationResult

    valid = PlanValidationResult(is_valid=True, safety_score=1.0)
    unsafe = PlanValidationResult(is_valid=False, safety_score=0.0)
    assert allowed_decisions(valid, revision_count=0) == ["approve", "reject", "revise"]
    assert allowed_decisions(unsafe, revision_count=0) == ["reject", "revise"]
    assert allowed_decisions(valid, revision_count=2) == ["approve", "reject"]
    assert allowed_decisions(None, revision_count=5) == ["reject"]


def test_a_revision_needs_feedback_and_other_decisions_carry_none() -> None:
    with pytest.raises(ValueError):
        PlanReviewDecision(decision="revise")
    with pytest.raises(ValueError):
        PlanReviewDecision(decision="revise", feedback="   ")
    assert PlanReviewDecision(decision="approve", feedback="nice").feedback is None
    assert PlanReviewDecision(decision="revise", feedback=" more rest ").feedback == "more rest"
    with pytest.raises(ValueError):
        PlanReviewDecision(decision="revise", feedback="x" * 501)


# --- trace annotations ------------------------------------------------------------------------------


def test_trace_annotations_are_collected_per_request_and_ignored_outside_one() -> None:
    annotate_trace(thread_id="ignored")  # nothing collecting: a no-op, never an error
    with collect_trace_annotations() as first:
        annotate_trace(thread_id="t-1", workflow="workout_plan")
        with collect_trace_annotations() as nested:
            annotate_trace(workflowAction="get")
        annotate_trace(threadStatus="approved")
    assert first == {"thread_id": "t-1", "workflow": "workout_plan", "threadStatus": "approved"}
    assert nested == {"workflowAction": "get"}
