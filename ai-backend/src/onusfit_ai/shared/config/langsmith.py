"""LangSmith tracing settings, read from environment variables (stdlib only: a pure shared module).

Two families of variables:
  * FitOnus's own switches, prefixed `AI_LANGSMITH_`: they decide WHETHER and HOW MUCH is traced.
  * The SDK's standard connection variables (`LANGSMITH_API_KEY`, `LANGSMITH_ENDPOINT`,
    `LANGSMITH_PROJECT`): they say WHERE traces go. We read them here and pass them to the client
    explicitly, so nothing depends on the SDK picking them up on its own.

The SDK's own global switch (`LANGSMITH_TRACING`, or the older `LANGCHAIN_TRACING_V2`) is refused:
it would trace any LangChain/LangGraph run with a default client that has none of FitOnus's
redaction. Tracing here is started per request by `shared/langsmith/middleware.py` instead.

Problems are reported as messages that name variables and never show values (the API key is a
secret). `config.configuration_problems` includes them, so a production start with an unsafe
LangSmith setup fails visibly; development logs a warning and leaves tracing off.
"""

import math
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final

ENABLED_ENV: Final = "AI_LANGSMITH_TRACING_ENABLED"
SAMPLE_RATE_ENV: Final = "AI_LANGSMITH_SAMPLE_RATE"
CAPTURE_CONTENT_ENV: Final = "AI_LANGSMITH_CAPTURE_CONTENT"
API_KEY_ENV: Final = "LANGSMITH_API_KEY"
ENDPOINT_ENV: Final = "LANGSMITH_ENDPOINT"
PROJECT_ENV: Final = "LANGSMITH_PROJECT"
# The SDK's process-wide auto-tracing switches. Any of them set to true bypasses our redaction.
SDK_GLOBAL_TRACING_ENVS: Final = ("LANGSMITH_TRACING", "LANGCHAIN_TRACING_V2", "LANGCHAIN_TRACING")

# Production traces a sample by default: every trace is billed by LangSmith and production traffic
# is not needed in full to see latency and failure patterns. Development traces everything.
DEFAULT_PRODUCTION_SAMPLE_RATE: Final = 0.1
DEFAULT_SAMPLE_RATE: Final = 1.0

_TRUE: Final = frozenset({"1", "true", "yes", "on"})
_FALSE: Final = frozenset({"0", "false", "no", "off", ""})
_PROJECT_NAME: Final = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
_LOCAL_HOSTS: Final = ("localhost", "127.0.0.1", "[::1]")


@dataclass(frozen=True)
class LangSmithSettings:
    enabled: bool
    api_key: str | None
    endpoint: str | None  # None: the SDK default (LangSmith cloud, US region)
    project: str
    sample_rate: float
    capture_content: bool
    environment: str


def default_project_name(environment: str) -> str:
    """`onusfit-ai-<environment>`: development and production traces never share a project."""
    env = re.sub(r"[^a-z0-9-]", "-", environment.strip().lower()) or "development"
    return f"onusfit-ai-{env}"


def _flag(raw: str | None) -> bool | None:
    """True/False for a valid flag, None when the value is not a recognised boolean."""
    norm = (raw or "").strip().lower()
    if norm in _TRUE:
        return True
    if norm in _FALSE:
        return False
    return None


def _sample_rate(raw: str | None, *, production: bool) -> float | None:
    """The configured rate, the environment default when unset, or None when invalid."""
    if raw is None or not raw.strip():
        return DEFAULT_PRODUCTION_SAMPLE_RATE if production else DEFAULT_SAMPLE_RATE
    try:
        value = float(raw.strip())
    except ValueError:
        return None
    return value if math.isfinite(value) and 0.0 <= value <= 1.0 else None


def _clean(raw: str | None) -> str | None:
    value = (raw or "").strip()
    return value or None


def _is_production(environment: str) -> bool:
    return environment.strip().lower() == "production"


def langsmith_configuration_problems(env: Mapping[str, str], *, environment: str) -> list[str]:
    """Everything unsafe or unusable in the LangSmith variables (names only, never values)."""
    problems: list[str] = []
    for name in SDK_GLOBAL_TRACING_ENVS:
        if _flag(env.get(name)) is True:
            problems.append(
                f"{name} must not be true: the SDK-wide switch traces without FitOnus's redaction; "
                f"use {ENABLED_ENV} instead"
            )

    enabled = _flag(env.get(ENABLED_ENV))
    if enabled is None:
        problems.append(f"{ENABLED_ENV} must be true/false (tracing stays off)")
        return problems
    if not enabled:
        return problems

    production = _is_production(environment)
    if not _clean(env.get(API_KEY_ENV)):
        problems.append(f"{API_KEY_ENV} is not set (LangSmith tracing stays off)")
    if _sample_rate(env.get(SAMPLE_RATE_ENV), production=production) is None:
        problems.append(f"{SAMPLE_RATE_ENV} must be a number between 0 and 1")

    capture = _flag(env.get(CAPTURE_CONTENT_ENV))
    if capture is None:
        problems.append(f"{CAPTURE_CONTENT_ENV} must be true/false")
    elif capture and production:
        problems.append(
            f"{CAPTURE_CONTENT_ENV} must not be true in production: sending prompts and replies "
            "to LangSmith needs an approved privacy policy"
        )

    endpoint = _clean(env.get(ENDPOINT_ENV))
    if endpoint is not None:
        lowered = endpoint.lower()
        is_local = any(lowered.startswith(f"http://{host}") for host in _LOCAL_HOSTS)
        if not lowered.startswith("https://") and not (is_local and not production):
            problems.append(f"{ENDPOINT_ENV} must be an https:// URL (the API key is sent to it)")

    project = _clean(env.get(PROJECT_ENV)) or default_project_name(environment)
    if not _PROJECT_NAME.fullmatch(project):
        problems.append(f"{PROJECT_ENV} must be 1-100 letters, digits, '.', '_' or '-'")
    else:
        # Catches a copied .env: production traces landing in a development project, or the reverse.
        lowered_project = project.lower()
        if production and ("dev" in lowered_project or "test" in lowered_project):
            problems.append(f"{PROJECT_ENV} names a development/test project in production")
        if not production and "prod" in lowered_project:
            problems.append(f"{PROJECT_ENV} names a production project outside production")
    return problems


def load_langsmith_settings(env: Mapping[str, str], *, environment: str) -> LangSmithSettings:
    """Settings to run with. Any problem switches tracing OFF (the safe default), never on."""
    production = _is_production(environment)
    sample_rate = _sample_rate(env.get(SAMPLE_RATE_ENV), production=production)
    problems = langsmith_configuration_problems(env, environment=environment)
    return LangSmithSettings(
        enabled=_flag(env.get(ENABLED_ENV)) is True and not problems,
        api_key=_clean(env.get(API_KEY_ENV)),
        endpoint=_clean(env.get(ENDPOINT_ENV)),
        project=_clean(env.get(PROJECT_ENV)) or default_project_name(environment),
        sample_rate=sample_rate if sample_rate is not None else 0.0,
        capture_content=_flag(env.get(CAPTURE_CONTENT_ENV)) is True and not production,
        environment=environment,
    )
