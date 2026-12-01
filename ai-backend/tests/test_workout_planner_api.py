"""Integration tests for FastAPI Workout Planner endpoints."""

from fastapi.testclient import TestClient

from conftest import FakeLlm, make_token

GEN_URL = "/internal/v1/ai/workout-planner/generate"
ADAPT_URL = "/internal/v1/ai/workout-planner/adapt"
VALIDATE_URL = "/internal/v1/ai/workout-planner/validate"


def auth_headers(sub: str = "11111111-1111-1111-1111-111111111111") -> dict[str, str]:
    return {"Authorization": f"Bearer {make_token(scope='ai:workout:plan', sub=sub)}"}


def test_api_generate_workout_plan(client: TestClient, fake_llm: FakeLlm) -> None:
    payload = {
        "user_id": "11111111-1111-1111-1111-111111111111",
        "goal": "general_fitness",
        "experience_level": "intermediate",
        "available_equipment": ["dumbbells", "bodyweight"],
        "days_per_week": 3,
        "session_duration_minutes": 45,
        "environment": "home",
        "physical_limitations": [],
    }
    response = client.post(
        GEN_URL,
        json=payload,
        headers=auth_headers() | {"X-Request-Id": "req-gen-1"},
    )
    assert response.status_code == 200
    data = response.json()
    assert "plan" in data
    assert "validation" in data
    assert data["validation"]["is_valid"] is True
    assert len(data["plan"]["schedule_days"]) == 3
    assert data["trace_id"] == "req-gen-1"


_BASE_GEN_PAYLOAD = {
    "user_id": "11111111-1111-1111-1111-111111111111",
    "goal": "general_fitness",
    "experience_level": "intermediate",
    "available_equipment": ["dumbbells", "bodyweight"],
    "days_per_week": 3,
    "session_duration_minutes": 45,
    "environment": "home",
    "physical_limitations": [],
}


def test_api_generate_uses_the_models_node_sends(client: TestClient, fake_llm: FakeLlm) -> None:
    payload = _BASE_GEN_PAYLOAD | {
        "model": {"primary": "admin-workout-model", "fallback": "admin-fallback-model"}
    }
    response = client.post(GEN_URL, json=payload, headers=auth_headers())
    assert response.status_code == 200
    assert [(c["primary"], c["fallback"]) for c in fake_llm.calls] == [
        ("admin-workout-model", "admin-fallback-model")
    ]


def test_api_generate_defaults_to_current_models_with_a_fallback(
    client: TestClient, fake_llm: FakeLlm
) -> None:
    response = client.post(GEN_URL, json=_BASE_GEN_PAYLOAD, headers=auth_headers())
    assert response.status_code == 200
    assert [(c["primary"], c["fallback"]) for c in fake_llm.calls] == [
        ("gemini-3.5-flash-lite", "gemini-3.1-flash-lite")
    ]
    assert not any(str(c["primary"]).startswith("gemini-2.") for c in fake_llm.calls)


def test_api_adapt_workout_plan(client: TestClient, fake_llm: FakeLlm) -> None:
    # First generate a baseline plan
    gen_payload = {
        "user_id": "11111111-1111-1111-1111-111111111111",
        "goal": "muscle_building",
        "experience_level": "intermediate",
        "available_equipment": ["dumbbells", "bench", "bodyweight"],
        "days_per_week": 3,
        "session_duration_minutes": 60,
    }
    gen_res = client.post(GEN_URL, json=gen_payload, headers=auth_headers())
    assert gen_res.status_code == 200
    current_plan = gen_res.json()["plan"]

    # Now adapt it with reduced duration
    adapt_payload = {
        "user_id": "11111111-1111-1111-1111-111111111111",
        "current_plan": current_plan,
        "reduced_duration_minutes": 30,
        "difficulty_feedback": "too_hard",
    }
    adapt_res = client.post(
        ADAPT_URL,
        json=adapt_payload,
        headers=auth_headers() | {"X-Request-Id": "req-adapt-1"},
    )
    assert adapt_res.status_code == 200
    adapted_data = adapt_res.json()
    assert "plan" in adapted_data
    assert adapted_data["validation"]["is_valid"] is True
    assert adapted_data["trace_id"] == "req-adapt-1"


def test_api_validate_workout_plan(client: TestClient, fake_llm: FakeLlm) -> None:
    gen_payload = {
        "user_id": "11111111-1111-1111-1111-111111111111",
        "goal": "general_fitness",
        "experience_level": "beginner",
        "available_equipment": ["bodyweight"],
        "days_per_week": 2,
        "session_duration_minutes": 30,
    }
    gen_res = client.post(GEN_URL, json=gen_payload, headers=auth_headers())
    current_plan = gen_res.json()["plan"]

    val_payload = {
        "plan": current_plan,
        "request": gen_payload,
    }
    val_res = client.post(
        VALIDATE_URL,
        json=val_payload,
        headers=auth_headers(),
    )
    assert val_res.status_code == 200
    val_data = val_res.json()
    assert val_data["is_valid"] is True


def test_api_requires_scope_auth(client: TestClient) -> None:
    # No auth header -> 401
    res = client.post(GEN_URL, json={"user_id": "usr_none"})
    assert res.status_code == 401

    # Wrong scope -> 401
    bad_scope_headers = {"Authorization": f"Bearer {make_token(scope='ai:meal:photo')}"}
    res_bad = client.post(GEN_URL, json={"user_id": "usr_bad"}, headers=bad_scope_headers)
    assert res_bad.status_code == 401


# Node sends its live exercise library; every planned exercise must be one of these database IDs.
_LIVE_CATALOG = [
    {
        "id": "5f0c1a52-0d6e-4c1b-9a51-000000000001",
        "name": "Goblet Squat",
        "primary_muscles": ["legs"],
        "secondary_muscles": ["glutes"],
        "equipment": "dumbbell",
        "difficulty": "beginner",
        "category": "strength",
        "is_compound": True,
    },
    {
        "id": "5f0c1a52-0d6e-4c1b-9a51-000000000002",
        "name": "Floor Press",
        "primary_muscles": ["chest"],
        "secondary_muscles": ["triceps"],
        "equipment": "dumbbell",
        "difficulty": "beginner",
        "category": "strength",
        "is_compound": True,
    },
    {
        "id": "5f0c1a52-0d6e-4c1b-9a51-000000000003",
        "name": "Dead Bug",
        "primary_muscles": ["core"],
        "secondary_muscles": [],
        "equipment": "bodyweight",
        "difficulty": "beginner",
        "category": "strength",
        "is_compound": False,
    },
    {
        "id": "5f0c1a52-0d6e-4c1b-9a51-000000000004",
        "name": "Cable Row",
        "primary_muscles": ["back"],
        "secondary_muscles": ["biceps"],
        "equipment": "Cable Machine",
        "difficulty": "beginner",
        "category": "strength",
        "is_compound": True,
    },
]
_LIVE_IDS = {item["id"] for item in _LIVE_CATALOG}


def _planned_ids(plan: dict) -> set[str]:  # type: ignore[type-arg]
    return {ex["exercise_id"] for day in plan["schedule_days"] for ex in day["exercises"]}


def test_api_generate_plans_only_from_the_library_node_sends(
    client: TestClient, fake_llm: FakeLlm
) -> None:
    payload = _BASE_GEN_PAYLOAD | {"exercise_catalog": _LIVE_CATALOG}
    response = client.post(GEN_URL, json=payload, headers=auth_headers())
    assert response.status_code == 200
    ids = _planned_ids(response.json()["plan"])
    assert ids, "the plan has exercises"
    assert ids <= _LIVE_IDS, f"exercises outside the live library: {ids - _LIVE_IDS}"


def test_api_generate_red_flag_recovery_plan_uses_the_live_library(
    client: TestClient, fake_llm: FakeLlm
) -> None:
    payload = _BASE_GEN_PAYLOAD | {
        "exercise_catalog": _LIVE_CATALOG,
        "physical_limitations": ["chest pain when lifting"],
    }
    response = client.post(GEN_URL, json=payload, headers=auth_headers())
    assert response.status_code == 200
    assert _planned_ids(response.json()["plan"]) <= _LIVE_IDS


def test_api_generate_falls_back_within_the_library_when_no_equipment_matches(
    client: TestClient, fake_llm: FakeLlm
) -> None:
    library = [item for item in _LIVE_CATALOG if item["equipment"] == "dumbbell"]
    payload = _BASE_GEN_PAYLOAD | {
        "exercise_catalog": library,
        "available_equipment": ["kettlebell"],
    }
    response = client.post(GEN_URL, json=payload, headers=auth_headers())
    assert response.status_code == 200
    assert _planned_ids(response.json()["plan"]) <= {item["id"] for item in library}


def test_api_adapt_substitutes_only_from_the_library_node_sends(
    client: TestClient, fake_llm: FakeLlm
) -> None:
    generated = client.post(
        GEN_URL,
        json=_BASE_GEN_PAYLOAD | {"exercise_catalog": _LIVE_CATALOG},
        headers=auth_headers(),
    ).json()["plan"]
    response = client.post(
        ADAPT_URL,
        json={
            "user_id": "11111111-1111-1111-1111-111111111111",
            "current_plan": generated,
            "new_equipment": ["cable machine"],
            "exercise_catalog": _LIVE_CATALOG,
        },
        headers=auth_headers(),
    )
    assert response.status_code == 200
    assert _planned_ids(response.json()["plan"]) <= _LIVE_IDS
