"""The process-wide checkpoint runtime: one connection pool, one `AsyncPostgresSaver`, one registry.

Lifecycle (driven by `main.py`'s lifespan):
  * `start_checkpoint_runtime` builds the pool WITHOUT connecting. The AI service must start (and
    keep serving coach chat, meals, speech) even when the checkpoint database is unreachable, so
    nothing here blocks startup or the readiness probe.
  * `ensure_ready` runs on first use, then is cached. It checks, read-only:
      - the search path resolves to the `ai_checkpoints` schema;
      - the LangGraph schema version recorded in `checkpoint_migrations` is exactly what the
        installed `langgraph-checkpoint-postgres` expects. This service never runs `setup()` or
        any DDL: the Node migration runner owns the schema, and a mismatch means a migration is
        missing or the library was upgraded without one (refused, not "fixed" at runtime);
      - the role is least-privileged. In production a role that is a superuser or can read
        `public.users` is refused: checkpointing must not widen what this service can reach.
    A failed check answers 503 for that request and is retried after a short back-off.
  * A sweeper task deletes expired threads (and, through the foreign keys, their checkpoints).
  * `stop_checkpoint_runtime` cancels the sweeper and closes the pool.
"""

import asyncio
import logging
import random
import time
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Final

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from psycopg import AsyncConnection
from psycopg.rows import DictRow, dict_row
from psycopg_pool import AsyncConnectionPool

from onusfit_ai.shared.checkpointing.ports import (
    CheckpointerUnavailableError,
    WorkflowThreadRegistry,
)
from onusfit_ai.shared.checkpointing.registry import PostgresThreadRegistry
from onusfit_ai.shared.checkpointing.serde import build_checkpoint_serializer
from onusfit_ai.shared.config.checkpointing import CHECKPOINT_SCHEMA, CheckpointSettings
from onusfit_ai.shared.logging import log_event

logger = logging.getLogger("onusfit_ai.checkpointing")

# The LangGraph schema version this code was written against: `checkpoint_migrations` holds 0..N-1.
EXPECTED_SCHEMA_VERSION: Final = len(AsyncPostgresSaver.MIGRATIONS) - 1
_RETRY_AFTER_FAILURE_S: Final = 10.0
_POOL_TIMEOUT_S: Final = 5.0
_MAX_IDLE_S: Final = 120.0
_CONNECT_TIMEOUT_S: Final = 5
_SWEEP_BATCH: Final = 500
_SWEEP_MAX_BATCHES: Final = 20


@dataclass(frozen=True)
class WorkflowPersistence:
    """What a workflow route needs: the saver, the registry and the run limits."""

    checkpointer: BaseCheckpointSaver[Any]
    registry: WorkflowThreadRegistry
    run_timeout_s: float


class CheckpointRuntime:
    def __init__(
        self,
        settings: CheckpointSettings,
        *,
        allowed_types: Iterable[type[Any]],
        production: bool,
    ) -> None:
        if not settings.database_url or settings.encryption_key is None:
            raise ValueError("checkpointing needs a database URL and an encryption key")
        self.settings = settings
        self._production = production

        async def configure(conn: AsyncConnection[DictRow]) -> None:
            # Unqualified LangGraph SQL must resolve to our schema whatever the role's default is.
            await conn.execute(f"SET search_path TO {CHECKPOINT_SCHEMA}")

        self.pool: AsyncConnectionPool[AsyncConnection[DictRow]] = AsyncConnectionPool(
            settings.database_url,
            connection_class=AsyncConnection[DictRow],
            # What AsyncPostgresSaver requires: autocommit, dict rows, no server-side prepares
            # (prepared statements break behind transaction-mode poolers such as PgBouncer).
            kwargs={
                "autocommit": True,
                "prepare_threshold": None,
                "row_factory": dict_row,
                "connect_timeout": _CONNECT_TIMEOUT_S,
                "application_name": "onusfit-ai-checkpointer",
            },
            configure=configure,
            # Serverless Postgres closes idle connections; a checked connection never fails a run.
            check=AsyncConnectionPool.check_connection,
            min_size=0,
            max_size=settings.pool_max_size,
            max_idle=_MAX_IDLE_S,
            timeout=_POOL_TIMEOUT_S,
            open=False,
            name="ai-checkpoints",
        )
        serde = build_checkpoint_serializer(
            current_key=settings.encryption_key,
            previous_keys=settings.previous_keys,
            allowed_types=allowed_types,
        )
        self.saver = AsyncPostgresSaver(self.pool, serde=serde)
        self.registry = PostgresThreadRegistry(
            self.pool,
            lease_ttl_s=settings.lease_ttl_s,
            thread_ttl_s=settings.thread_ttl_hours * 3600.0,
            max_active_per_user=settings.max_active_threads_per_user,
        )
        self._ready = False
        self._failed_at: float | None = None
        self._lock = asyncio.Lock()
        self._sweeper: asyncio.Task[None] | None = None

    @property
    def persistence(self) -> WorkflowPersistence:
        return WorkflowPersistence(
            checkpointer=self.saver,
            registry=self.registry,
            run_timeout_s=self.settings.run_timeout_s,
        )

    async def open(self) -> None:
        await self.pool.open(wait=False)

    async def ensure_ready(self) -> None:
        if self._ready:
            return
        async with self._lock:
            if self._ready:
                return
            if (
                self._failed_at is not None
                and time.monotonic() - self._failed_at < _RETRY_AFTER_FAILURE_S
            ):
                raise CheckpointerUnavailableError(
                    "Workout plan drafts are temporarily unavailable."
                )
            try:
                await self._verify()
            except CheckpointerUnavailableError:
                self._failed_at = time.monotonic()
                raise
            except Exception as exc:  # noqa: BLE001 - connection/driver failures: retry later
                self._failed_at = time.monotonic()
                log_event(
                    logger,
                    "checkpoint.unavailable",
                    level=logging.WARNING,
                    message="checkpoint database is not reachable",
                    errorType=type(exc).__name__,
                )
                raise CheckpointerUnavailableError(
                    "Workout plan drafts are temporarily unavailable."
                ) from None
            self._ready = True
            self._failed_at = None

    async def _verify(self) -> None:
        async with self.pool.connection() as conn:
            cur = await conn.execute(
                """
                SELECT current_schema() AS schema,
                       to_regclass('workflow_threads') IS NOT NULL AS has_registry,
                       to_regclass('checkpoint_migrations') IS NOT NULL AS has_migrations,
                       has_table_privilege(to_regclass('public.users'), 'SELECT') AS reads_users,
                       (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
                """
            )
            row = await cur.fetchone()
            assert row is not None
            version = None
            if row["has_migrations"]:
                vcur = await conn.execute("SELECT max(v) AS v FROM checkpoint_migrations")
                vrow = await vcur.fetchone()
                version = None if vrow is None else vrow["v"]

        problem = None
        if row["schema"] != CHECKPOINT_SCHEMA or not row["has_registry"]:
            problem = (
                f"schema {CHECKPOINT_SCHEMA} is missing or not on the search path "
                "(apply backend migration 0035)"
            )
        elif version != EXPECTED_SCHEMA_VERSION:
            problem = (
                f"LangGraph checkpoint schema is at version {version}, this build expects "
                f"{EXPECTED_SCHEMA_VERSION} (a backend migration is missing, or the library was "
                "upgraded without one)"
            )
        if problem is not None:
            log_event(
                logger,
                "checkpoint.schema_mismatch",
                level=logging.ERROR,
                message=problem,
                expectedVersion=EXPECTED_SCHEMA_VERSION,
            )
            raise CheckpointerUnavailableError("Workout plan drafts are not available.")

        over_privileged = bool(row["superuser"]) or bool(row["reads_users"])
        if over_privileged:
            log_event(
                logger,
                "checkpoint.role_over_privileged",
                level=logging.ERROR if self._production else logging.WARNING,
                message=(
                    "the checkpoint database role can read beyond the ai_checkpoints schema; "
                    "use the dedicated least-privileged role (docs/checkpointing.md)"
                ),
                superuser=bool(row["superuser"]),
                readsUsers=bool(row["reads_users"]),
            )
            if self._production:
                raise CheckpointerUnavailableError("Workout plan drafts are not available.")
        log_event(
            logger,
            "checkpoint.ready",
            message="checkpoint store verified",
            schemaVersion=version,
        )

    def start_sweeper(self) -> None:
        if self._sweeper is None:
            self._sweeper = asyncio.create_task(self._sweep_forever(), name="checkpoint-sweeper")

    async def sweep_once(self) -> int:
        """Delete expired threads in bounded batches; returns how many were deleted."""
        await self.ensure_ready()
        total = 0
        for _ in range(_SWEEP_MAX_BATCHES):
            deleted = await self.registry.delete_expired(limit=_SWEEP_BATCH)
            total += deleted
            if deleted < _SWEEP_BATCH:
                break
        if total:
            log_event(logger, "checkpoint.sweep", message="expired threads deleted", deleted=total)
        return total

    async def _sweep_forever(self) -> None:
        interval = self.settings.sweep_interval_s
        while True:
            # Jitter, so several instances do not all sweep at the same moment.
            await asyncio.sleep(interval * random.uniform(0.8, 1.2))
            try:
                await self.sweep_once()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - the sweeper must never die
                log_event(
                    logger,
                    "checkpoint.sweep_failed",
                    level=logging.WARNING,
                    message="expired thread sweep failed",
                    errorType=type(exc).__name__,
                )

    async def close(self) -> None:
        if self._sweeper is not None:
            self._sweeper.cancel()
            try:
                await self._sweeper
            except asyncio.CancelledError:
                pass
            self._sweeper = None
        await self.pool.close()


_runtime: CheckpointRuntime | None = None


def get_checkpoint_runtime() -> CheckpointRuntime | None:
    return _runtime


def install_checkpoint_runtime(runtime: CheckpointRuntime | None) -> None:
    """Tests use this to plug in a runtime against a throwaway database."""
    global _runtime
    _runtime = runtime


async def start_checkpoint_runtime(
    settings: CheckpointSettings,
    *,
    allowed_types: Iterable[type[Any]],
    production: bool,
) -> CheckpointRuntime | None:
    """Build and open the runtime when checkpointing is enabled and configured; else None."""
    if not settings.enabled or not settings.database_url or settings.encryption_key is None:
        return None
    runtime = CheckpointRuntime(settings, allowed_types=allowed_types, production=production)
    await runtime.open()
    runtime.start_sweeper()
    install_checkpoint_runtime(runtime)
    log_event(
        logger,
        "checkpoint.enabled",
        message="workflow checkpointing enabled",
        poolMaxSize=settings.pool_max_size,
        threadTtlHours=settings.thread_ttl_hours,
        keyCount=1 + len(settings.previous_keys),
    )
    return runtime


async def stop_checkpoint_runtime() -> None:
    global _runtime
    runtime, _runtime = _runtime, None
    if runtime is not None:
        await runtime.close()
