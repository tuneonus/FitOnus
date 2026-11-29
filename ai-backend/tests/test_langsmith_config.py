"""LangSmith settings: safe defaults, production guards, and startup behaviour."""

import asyncio
from collections.abc import Iterator

import pytest

from conftest import JsonLogs
from onusfit_ai.main import run_startup_checks
from onusfit_ai.shared.config.config import configuration_problems
from onusfit_ai.shared.config.langsmith import (
    default_project_name,
    langsmith_configuration_problems,
    load_langsmith_settings,
)
from onusfit_ai.shared.langsmith.runtime import get_langsmith_runtime
from onusfit_ai.shared.langsmith.setup import shutdown_langsmith

# Fake and low-entropy on purpose: not a real key format, so secret scanners stay quiet.
KEY = "lsv2_pt_" + "0" * 40
ON = {"AI_LANGSMITH_TRACING_ENABLED": "true", "LANGSMITH_API_KEY": KEY}


@pytest.fixture(autouse=True)
def _no_langsmith_env(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    for name in (
        "AI_LANGSMITH_TRACING_ENABLED",
        "AI_LANGSMITH_SAMPLE_RATE",
        "AI_LANGSMITH_CAPTURE_CONTENT",
        "LANGSMITH_API_KEY",
        "LANGSMITH_ENDPOINT",
        "LANGSMITH_PROJECT",
        "LANGSMITH_TRACING",
        "LANGCHAIN_TRACING_V2",
        "LANGCHAIN_TRACING",
        "ONUSFIT_AI_ENV",
    ):
        monkeypatch.delenv(name, raising=False)
    yield
    asyncio.run(shutdown_langsmith(timeout_s=0.5))


def test_tracing_is_off_by_default() -> None:
    settings = load_langsmith_settings({}, environment="development")
    assert settings.enabled is False
    assert settings.capture_content is False
    assert langsmith_configuration_problems({}, environment="production") == []


def test_development_and_production_get_separate_projects_and_defaults() -> None:
    dev = load_langsmith_settings(ON, environment="development")
    prod = load_langsmith_settings(ON, environment="production")
    assert (dev.enabled, dev.project, dev.sample_rate) == (True, "onusfit-ai-development", 1.0)
    assert (prod.enabled, prod.project, prod.sample_rate) == (True, "onusfit-ai-production", 0.1)
    assert default_project_name("Staging EU") == "onusfit-ai-staging-eu"


def test_explicit_values_are_used() -> None:
    env = ON | {
        "AI_LANGSMITH_SAMPLE_RATE": "0.25",
        "LANGSMITH_PROJECT": "onusfit-ai-local",
        "LANGSMITH_ENDPOINT": "https://eu.api.smith.langchain.com",
    }
    settings = load_langsmith_settings(env, environment="development")
    assert settings.sample_rate == 0.25
    assert settings.project == "onusfit-ai-local"
    assert settings.endpoint == "https://eu.api.smith.langchain.com"


@pytest.mark.parametrize(
    ("env", "environment", "expected"),
    [
        ({"AI_LANGSMITH_TRACING_ENABLED": "true"}, "development", "LANGSMITH_API_KEY is not set"),
        ({"AI_LANGSMITH_TRACING_ENABLED": "maybe"}, "development", "must be true/false"),
        (ON | {"AI_LANGSMITH_SAMPLE_RATE": "abc"}, "development", "between 0 and 1"),
        (ON | {"AI_LANGSMITH_SAMPLE_RATE": "1.5"}, "development", "between 0 and 1"),
        (ON | {"AI_LANGSMITH_SAMPLE_RATE": "-0.1"}, "development", "between 0 and 1"),
        (ON | {"AI_LANGSMITH_SAMPLE_RATE": "nan"}, "development", "between 0 and 1"),
        (ON | {"AI_LANGSMITH_CAPTURE_CONTENT": "true"}, "production", "approved privacy policy"),
        (ON | {"LANGSMITH_ENDPOINT": "http://ls.example.com"}, "development", "https://"),
        (ON | {"LANGSMITH_ENDPOINT": "http://localhost:1984"}, "production", "https://"),
        (ON | {"LANGSMITH_PROJECT": "onusfit-ai-dev"}, "production", "development/test project"),
        (ON | {"LANGSMITH_PROJECT": "onusfit-prod"}, "development", "production project"),
        (ON | {"LANGSMITH_PROJECT": "bad name!"}, "development", "letters, digits"),
    ],
)
def test_unsafe_or_unusable_settings_are_reported_and_leave_tracing_off(
    env: dict[str, str], environment: str, expected: str
) -> None:
    problems = langsmith_configuration_problems(env, environment=environment)
    assert any(expected in p for p in problems), problems
    assert load_langsmith_settings(env, environment=environment).enabled is False
    assert all(KEY not in p for p in problems)  # names variables, never shows values


@pytest.mark.parametrize("name", ["LANGSMITH_TRACING", "LANGCHAIN_TRACING_V2", "LANGCHAIN_TRACING"])
def test_the_sdk_global_switch_is_refused_even_when_ours_is_off(name: str) -> None:
    problems = langsmith_configuration_problems({name: "true"}, environment="development")
    assert any("without OnusFit's redaction" in p for p in problems)


def test_a_local_http_endpoint_is_allowed_outside_production() -> None:
    env = ON | {"LANGSMITH_ENDPOINT": "http://localhost:1984"}
    assert langsmith_configuration_problems(env, environment="development") == []


def test_content_capture_is_only_possible_outside_production() -> None:
    env = ON | {"AI_LANGSMITH_CAPTURE_CONTENT": "true"}
    assert load_langsmith_settings(env, environment="development").capture_content is True
    assert load_langsmith_settings(env, environment="production").capture_content is False


def test_a_production_start_with_unsafe_langsmith_settings_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ONUSFIT_AI_ENV", "production")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.setenv("AI_LANGSMITH_TRACING_ENABLED", "true")
    monkeypatch.setenv("LANGSMITH_API_KEY", KEY)
    monkeypatch.setenv("AI_LANGSMITH_CAPTURE_CONTENT", "true")

    assert any("AI_LANGSMITH_CAPTURE_CONTENT" in p for p in configuration_problems())
    with pytest.raises(RuntimeError, match="AI_LANGSMITH_CAPTURE_CONTENT"):
        run_startup_checks()
    assert get_langsmith_runtime() is None


def test_a_development_start_warns_and_keeps_tracing_off(
    monkeypatch: pytest.MonkeyPatch, json_logs: JsonLogs
) -> None:
    monkeypatch.setenv("AI_LANGSMITH_TRACING_ENABLED", "true")  # but no API key

    run_startup_checks()

    assert get_langsmith_runtime() is None
    warnings = [e["msg"] for e in json_logs.events("config.warning")]
    assert any("LANGSMITH_API_KEY" in w for w in warnings)
    assert json_logs.events("langsmith.tracing")[0]["enabled"] is False


def test_startup_enables_tracing_without_ever_logging_the_key(
    monkeypatch: pytest.MonkeyPatch, json_logs: JsonLogs
) -> None:
    monkeypatch.setenv("AI_LANGSMITH_TRACING_ENABLED", "true")
    monkeypatch.setenv("LANGSMITH_API_KEY", KEY)
    monkeypatch.setenv("AI_LANGSMITH_SAMPLE_RATE", "0.5")

    run_startup_checks()

    runtime = get_langsmith_runtime()
    assert runtime is not None
    assert runtime.settings.project == "onusfit-ai-development"
    event = json_logs.events("langsmith.tracing")[0]
    assert event["enabled"] is True
    assert event["sampleRate"] == 0.5
    assert event["apiKeyConfigured"] is True
    assert KEY not in json_logs.text
