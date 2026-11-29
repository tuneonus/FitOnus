"""Workflow checkpointing settings (AI Engineering Phase 05), read from environment variables.

Stdlib only: this is a pure shared module, like `config/langsmith.py`.

Checkpointing is OFF unless `AI_CHECKPOINTER_ENABLED=true`. When it is off, the human-in-the-loop
workout-plan thread endpoints answer 503 and nothing else in the service changes (the one-shot
`/workout-planner/generate` route never uses a checkpointer).

When it is on, the service connects to PostgreSQL with its OWN connection string
(`AI_CHECKPOINT_DATABASE_URL`). That URL must use a dedicated, least-privileged role that can only
read and write the `ai_checkpoints` schema (see `docs/checkpointing.md`); it is never the Node API's
`DATABASE_URL`. The schema itself is created by the Node migration runner (migration 0035), so this
service never runs DDL.

Graph state is encrypted before it is written (AES-256-GCM, `AI_CHECKPOINT_ENCRYPTION_KEY`, 32
random bytes in base64). `AI_CHECKPOINT_ENCRYPTION_PREVIOUS_KEYS` (comma-separated) lets a key be
rotated without making in-flight threads unreadable.

Problems are reported as messages that name variables and never show values (both the URL and the
key are secrets).
"""

import base64
import binascii
import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final
from urllib.parse import parse_qs, urlsplit

ENABLED_ENV: Final = "AI_CHECKPOINTER_ENABLED"
DATABASE_URL_ENV: Final = "AI_CHECKPOINT_DATABASE_URL"
ENCRYPTION_KEY_ENV: Final = "AI_CHECKPOINT_ENCRYPTION_KEY"
PREVIOUS_KEYS_ENV: Final = "AI_CHECKPOINT_ENCRYPTION_PREVIOUS_KEYS"
POOL_MAX_SIZE_ENV: Final = "AI_CHECKPOINT_POOL_MAX_SIZE"
THREAD_TTL_HOURS_ENV: Final = "AI_CHECKPOINT_THREAD_TTL_HOURS"
MAX_ACTIVE_THREADS_ENV: Final = "AI_CHECKPOINT_MAX_ACTIVE_THREADS_PER_USER"
RUN_TIMEOUT_ENV: Final = "AI_CHECKPOINT_RUN_TIMEOUT_S"
LEASE_TTL_ENV: Final = "AI_CHECKPOINT_LEASE_TTL_S"
SWEEP_INTERVAL_ENV: Final = "AI_CHECKPOINT_SWEEP_INTERVAL_S"

# The checkpoint tables live in one schema; every pooled connection's search_path is set to it.
CHECKPOINT_SCHEMA: Final = "ai_checkpoints"

DEFAULT_POOL_MAX_SIZE: Final = 5
DEFAULT_THREAD_TTL_HOURS: Final = 72
DEFAULT_MAX_ACTIVE_THREADS: Final = 3
# A run (start, revise, recover) must end before Node's HTTP deadline for the call
# (AI_BACKEND_TIMEOUT_MS, 25 s by default), so the service can still release its lease and answer
# instead of being cut off. Even when Node gives up first, the thread is saved and can be reloaded.
DEFAULT_RUN_TIMEOUT_S: Final = 22.0
# Must outlive the longest run with a wide margin: an expired lease lets a recovery take the thread
# over, so a lease shorter than a live run would let two workers run the same thread.
DEFAULT_LEASE_TTL_S: Final = 90.0
MIN_LEASE_MARGIN_S: Final = 30.0
DEFAULT_SWEEP_INTERVAL_S: Final = 900.0

AES_KEY_BYTES: Final = 32

_TRUE: Final = frozenset({"1", "true", "yes", "on"})
_FALSE: Final = frozenset({"0", "false", "no", "off", ""})
_SCHEMES: Final = frozenset({"postgres", "postgresql"})
# libpq sslmode values that actually verify or at least require TLS.
_TLS_MODES: Final = frozenset({"require", "verify-ca", "verify-full"})


@dataclass(frozen=True)
class CheckpointSettings:
    enabled: bool
    database_url: str | None
    encryption_key: bytes | None
    previous_keys: tuple[bytes, ...]
    pool_max_size: int
    thread_ttl_hours: float
    max_active_threads_per_user: int
    run_timeout_s: float
    lease_ttl_s: float
    sweep_interval_s: float
    environment: str


def _flag(raw: str | None) -> bool | None:
    norm = (raw or "").strip().lower()
    if norm in _TRUE:
        return True
    if norm in _FALSE:
        return False
    return None


def _clean(raw: str | None) -> str | None:
    value = (raw or "").strip()
    return value or None


def decode_key(raw: str) -> bytes | None:
    """32 bytes from standard or URL-safe base64, or None when the value is not such a key."""
    text = raw.strip()
    padded = text + "=" * (-len(text) % 4)
    for decoder in (base64.b64decode, base64.urlsafe_b64decode):
        try:
            key = decoder(padded.encode("ascii"))
        except (binascii.Error, ValueError, UnicodeEncodeError):
            continue
        if len(key) == AES_KEY_BYTES:
            return key
    return None


def _number(raw: str | None, default: float) -> float | None:
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw.strip())
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _integer(raw: str | None, default: int) -> int | None:
    if raw is None or not raw.strip():
        return default
    try:
        return int(raw.strip())
    except ValueError:
        return None


def _is_production(environment: str) -> bool:
    return environment.strip().lower() == "production"


def read_checkpoint_settings(env: Mapping[str, str], *, environment: str) -> CheckpointSettings:
    """Parse the variables; invalid values fall back to defaults (see `checkpoint_problems`)."""
    key_raw = _clean(env.get(ENCRYPTION_KEY_ENV))
    previous_raw = [p for p in (env.get(PREVIOUS_KEYS_ENV) or "").split(",") if p.strip()]
    previous = tuple(k for k in (decode_key(p) for p in previous_raw) if k is not None)
    run_timeout = _number(env.get(RUN_TIMEOUT_ENV), DEFAULT_RUN_TIMEOUT_S)
    lease_ttl = _number(env.get(LEASE_TTL_ENV), DEFAULT_LEASE_TTL_S)
    ttl_hours = _number(env.get(THREAD_TTL_HOURS_ENV), DEFAULT_THREAD_TTL_HOURS)
    sweep = _number(env.get(SWEEP_INTERVAL_ENV), DEFAULT_SWEEP_INTERVAL_S)
    pool_max = _integer(env.get(POOL_MAX_SIZE_ENV), DEFAULT_POOL_MAX_SIZE)
    max_active = _integer(env.get(MAX_ACTIVE_THREADS_ENV), DEFAULT_MAX_ACTIVE_THREADS)
    return CheckpointSettings(
        enabled=_flag(env.get(ENABLED_ENV)) is True,
        database_url=_clean(env.get(DATABASE_URL_ENV)),
        encryption_key=decode_key(key_raw) if key_raw else None,
        previous_keys=previous,
        pool_max_size=pool_max if pool_max is not None else DEFAULT_POOL_MAX_SIZE,
        thread_ttl_hours=ttl_hours if ttl_hours is not None else DEFAULT_THREAD_TTL_HOURS,
        max_active_threads_per_user=(
            max_active if max_active is not None else DEFAULT_MAX_ACTIVE_THREADS
        ),
        run_timeout_s=run_timeout if run_timeout is not None else DEFAULT_RUN_TIMEOUT_S,
        lease_ttl_s=lease_ttl if lease_ttl is not None else DEFAULT_LEASE_TTL_S,
        sweep_interval_s=sweep if sweep is not None else DEFAULT_SWEEP_INTERVAL_S,
        environment=environment,
    )


def _url_problems(url: str, *, production: bool) -> list[str]:
    parts = urlsplit(url)
    if parts.scheme not in _SCHEMES or not parts.hostname:
        return [f"{DATABASE_URL_ENV} must be a postgresql:// URL with a host"]
    problems: list[str] = []
    if production:
        sslmode = (parse_qs(parts.query).get("sslmode") or [""])[0].lower()
        if sslmode not in _TLS_MODES:
            problems.append(
                f"{DATABASE_URL_ENV} must set sslmode=require (or verify-ca/verify-full) in "
                "production: checkpoints hold member health data"
            )
    return problems


def checkpoint_problems(env: Mapping[str, str], *, environment: str) -> list[str]:
    """Everything unusable in the checkpoint variables (names only, never values)."""
    enabled = _flag(env.get(ENABLED_ENV))
    if enabled is None:
        return [f"{ENABLED_ENV} must be true/false (checkpointing stays off)"]
    if not enabled:
        return []

    production = _is_production(environment)
    problems: list[str] = []
    url = _clean(env.get(DATABASE_URL_ENV))
    if not url:
        problems.append(f"{DATABASE_URL_ENV} is not set (workout plan threads would be refused)")
    else:
        problems.extend(_url_problems(url, production=production))

    key_raw = _clean(env.get(ENCRYPTION_KEY_ENV))
    if not key_raw:
        problems.append(
            f"{ENCRYPTION_KEY_ENV} is not set: checkpoints hold member health data and are "
            "always encrypted"
        )
    elif decode_key(key_raw) is None:
        problems.append(f"{ENCRYPTION_KEY_ENV} must be {AES_KEY_BYTES} random bytes in base64")
    previous_raw = [p for p in (env.get(PREVIOUS_KEYS_ENV) or "").split(",") if p.strip()]
    if any(decode_key(p) is None for p in previous_raw):
        problems.append(
            f"{PREVIOUS_KEYS_ENV} must be a comma-separated list of "
            f"{AES_KEY_BYTES}-byte base64 keys"
        )

    pool_max = _integer(env.get(POOL_MAX_SIZE_ENV), DEFAULT_POOL_MAX_SIZE)
    if pool_max is None or not 1 <= pool_max <= 50:
        problems.append(f"{POOL_MAX_SIZE_ENV} must be a whole number between 1 and 50")
    ttl_hours = _number(env.get(THREAD_TTL_HOURS_ENV), DEFAULT_THREAD_TTL_HOURS)
    if ttl_hours is None or not 1 <= ttl_hours <= 24 * 30:
        problems.append(f"{THREAD_TTL_HOURS_ENV} must be between 1 and 720 hours")
    max_active = _integer(env.get(MAX_ACTIVE_THREADS_ENV), DEFAULT_MAX_ACTIVE_THREADS)
    if max_active is None or not 1 <= max_active <= 20:
        problems.append(f"{MAX_ACTIVE_THREADS_ENV} must be a whole number between 1 and 20")
    sweep = _number(env.get(SWEEP_INTERVAL_ENV), DEFAULT_SWEEP_INTERVAL_S)
    if sweep is None or not 10 <= sweep <= 86_400:
        problems.append(f"{SWEEP_INTERVAL_ENV} must be between 10 and 86400 seconds")

    run_timeout = _number(env.get(RUN_TIMEOUT_ENV), DEFAULT_RUN_TIMEOUT_S)
    lease_ttl = _number(env.get(LEASE_TTL_ENV), DEFAULT_LEASE_TTL_S)
    if run_timeout is None or not 1 <= run_timeout <= 120:
        problems.append(f"{RUN_TIMEOUT_ENV} must be between 1 and 120 seconds")
    elif lease_ttl is None or lease_ttl < run_timeout + MIN_LEASE_MARGIN_S:
        problems.append(
            f"{LEASE_TTL_ENV} must be at least {RUN_TIMEOUT_ENV} + {MIN_LEASE_MARGIN_S:g} seconds "
            "(a shorter lease would let a recovery start while the first run is still alive)"
        )
    return problems
