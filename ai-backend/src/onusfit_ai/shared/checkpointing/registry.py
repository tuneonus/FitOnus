"""PostgreSQL implementation of `WorkflowThreadRegistry` (table `ai_checkpoints.workflow_threads`).

The table is created by the Node migration runner (backend/migrations/0035); this service only
reads and writes rows. Every query is scoped to the owning member, so a thread id alone is never
enough to read or change a thread: an unknown id, an expired thread and another member's thread all
look the same (`ThreadNotFoundError`).

Concurrency, all enforced by PostgreSQL rather than by process memory (several AI service instances
can serve the same member):
  * creating a thread takes a per-member transaction advisory lock, so the open-thread limit
    cannot be exceeded by parallel requests;
  * `claim` is a single conditional UPDATE (status, version, lease): of two concurrent claims
    exactly one matches, the other gets a precise error;
  * `release` only updates the row while this worker still holds the lease (fencing).

The checkpoint tables reference `workflow_threads` with ON DELETE CASCADE, and `workflow_threads`
references `public.users` the same way: deleting a thread, an expired thread or a whole member
account removes every checkpoint, blob and pending write of it in the same transaction.
"""

import uuid
from datetime import datetime
from typing import Any, Final

from psycopg import AsyncConnection, errors
from psycopg.rows import DictRow
from psycopg_pool import AsyncConnectionPool

from onusfit_ai.shared.checkpointing.ports import (
    ThreadBusyError,
    ThreadLease,
    ThreadLeaseLostError,
    ThreadLimitReachedError,
    ThreadNotFoundError,
    ThreadRecord,
    ThreadStateError,
    ThreadStatus,
    ThreadVersionConflictError,
)

TABLE: Final = "ai_checkpoints.workflow_threads"

_COLUMNS: Final = """
    thread_id, user_id::text AS user_id, workflow, status, version, revision_count, error_code,
    created_at, updated_at, expires_at,
    (lease_expires_at IS NOT NULL AND lease_expires_at > now()) AS lease_active
"""
# A thread "holds" a member's slot while someone is reviewing it or a live run owns it.
_ACTIVE_PREDICATE: Final = (
    "(status = 'awaiting_review' OR (status = 'running' AND lease_expires_at > now()))"
)
_LIVE_LEASE: Final = "(status = 'running' AND lease_expires_at > now())"


def canonical_uuid(value: str) -> str | None:
    """The lowercase canonical form of a UUID string, or None if it is not one."""
    try:
        return str(uuid.UUID(value))
    except (ValueError, AttributeError, TypeError):
        return None


def _record(row: DictRow) -> ThreadRecord:
    def ts(name: str) -> datetime:
        value = row[name]
        assert isinstance(value, datetime)
        return value

    return ThreadRecord(
        thread_id=str(row["thread_id"]),
        user_id=str(row["user_id"]),
        workflow=str(row["workflow"]),
        status=ThreadStatus(row["status"]),
        version=int(row["version"]),
        revision_count=int(row["revision_count"]),
        error_code=row["error_code"],
        created_at=ts("created_at"),
        updated_at=ts("updated_at"),
        expires_at=ts("expires_at"),
        lease_active=bool(row["lease_active"]),
    )


class PostgresThreadRegistry:
    def __init__(
        self,
        pool: AsyncConnectionPool[AsyncConnection[DictRow]],
        *,
        lease_ttl_s: float,
        thread_ttl_s: float,
        max_active_per_user: int,
    ) -> None:
        self._pool = pool
        self._lease_ttl_s = lease_ttl_s
        self._thread_ttl_s = thread_ttl_s
        self._max_active = max_active_per_user

    @staticmethod
    def _ids(thread_id: str, user_id: str) -> tuple[str, str]:
        tid, uid = canonical_uuid(thread_id), canonical_uuid(user_id)
        if tid is None or uid is None:
            raise ThreadNotFoundError("Workflow thread not found.")
        return tid, uid

    async def create(self, *, thread_id: str, user_id: str, workflow: str) -> ThreadLease:
        tid, uid = self._ids(thread_id, user_id)
        lease_id = str(uuid.uuid4())
        async with self._pool.connection() as conn, conn.transaction():
            # Serialises thread creation per member for this transaction only (no connection is held
            # afterwards), so "count, then insert" cannot be raced past the limit.
            await conn.execute(
                "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
                (f"{TABLE}:create:{uid}",),
            )
            cur = await conn.execute(
                f"SELECT count(*) AS n FROM {TABLE} "
                "WHERE user_id = %s AND workflow = %s AND expires_at > now() "
                f"AND {_ACTIVE_PREDICATE}",
                (uid, workflow),
            )
            row = await cur.fetchone()
            if row is not None and int(row["n"]) >= self._max_active:
                raise ThreadLimitReachedError(
                    f"At most {self._max_active} open workout plan drafts are allowed. "
                    "Approve, reject or delete one first."
                )
            try:
                cur = await conn.execute(
                    f"""
                    INSERT INTO {TABLE} (thread_id, user_id, workflow, status, version, lease_id,
                                         lease_expires_at, revision_count, expires_at)
                    VALUES (%s, %s, %s, 'running', 1, %s, now() + make_interval(secs => %s), 0,
                            now() + make_interval(secs => %s))
                    RETURNING {_COLUMNS}
                    """,
                    (tid, uid, workflow, lease_id, self._lease_ttl_s, self._thread_ttl_s),
                )
            except errors.ForeignKeyViolation:
                # Node vouched for a member that no longer exists (account deleted mid-request).
                raise ThreadNotFoundError("Thread owner not found.") from None
            created = await cur.fetchone()
        assert created is not None
        return ThreadLease(thread_id=tid, lease_id=lease_id, record=_record(created))

    async def get(self, *, thread_id: str, user_id: str, workflow: str) -> ThreadRecord:
        tid, uid = self._ids(thread_id, user_id)
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {_COLUMNS} FROM {TABLE} "
                "WHERE thread_id = %s AND user_id = %s AND workflow = %s AND expires_at > now()",
                (tid, uid, workflow),
            )
            row = await cur.fetchone()
        if row is None:
            raise ThreadNotFoundError("Workflow thread not found.")
        return _record(row)

    async def list_for_user(self, *, user_id: str, workflow: str, limit: int) -> list[ThreadRecord]:
        uid = canonical_uuid(user_id)
        if uid is None:
            return []
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {_COLUMNS} FROM {TABLE} "
                "WHERE user_id = %s AND workflow = %s AND expires_at > now() "
                "ORDER BY created_at DESC LIMIT %s",
                (uid, workflow, limit),
            )
            rows = await cur.fetchall()
        return [_record(r) for r in rows]

    async def claim(
        self,
        *,
        thread_id: str,
        user_id: str,
        workflow: str,
        expected_version: int | None,
        from_statuses: frozenset[ThreadStatus],
        take_over_expired_lease: bool,
    ) -> ThreadLease:
        tid, uid = self._ids(thread_id, user_id)
        lease_id = str(uuid.uuid4())
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"""
                UPDATE {TABLE}
                   SET status = 'running', lease_id = %s,
                       lease_expires_at = now() + make_interval(secs => %s),
                       version = version + 1, error_code = NULL, updated_at = now()
                 WHERE thread_id = %s AND user_id = %s AND workflow = %s AND expires_at > now()
                   AND (%s::integer IS NULL OR version = %s::integer)
                   AND (status = ANY(%s::text[])
                        OR (%s AND status = 'running' AND lease_expires_at <= now()))
                RETURNING {_COLUMNS}
                """,
                (
                    lease_id,
                    self._lease_ttl_s,
                    tid,
                    uid,
                    workflow,
                    expected_version,
                    expected_version,
                    sorted(s.value for s in from_statuses),
                    take_over_expired_lease,
                ),
            )
            row = await cur.fetchone()
            if row is None:
                raise await self._why_not(conn, tid, uid, workflow, expected_version, False)
        return ThreadLease(thread_id=tid, lease_id=lease_id, record=_record(row))

    async def release(
        self,
        lease: ThreadLease,
        *,
        status: ThreadStatus,
        revision_count: int,
        error_code: str | None = None,
    ) -> ThreadRecord:
        if status is ThreadStatus.RUNNING:
            raise ValueError("release must leave the running state")
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"""
                UPDATE {TABLE}
                   SET status = %s, lease_id = NULL, lease_expires_at = NULL,
                       version = version + 1, revision_count = %s, error_code = %s,
                       updated_at = now(), expires_at = now() + make_interval(secs => %s)
                 WHERE thread_id = %s AND lease_id = %s
                RETURNING {_COLUMNS}
                """,
                (
                    status.value,
                    revision_count,
                    error_code,
                    self._thread_ttl_s,
                    lease.thread_id,
                    lease.lease_id,
                ),
            )
            row = await cur.fetchone()
        if row is None:
            raise ThreadLeaseLostError(
                "This run lost its lease to another worker; its result was discarded."
            )
        return _record(row)

    async def delete(
        self, *, thread_id: str, user_id: str, workflow: str, expected_version: int | None
    ) -> None:
        tid, uid = self._ids(thread_id, user_id)
        async with self._pool.connection() as conn:
            # Expired-but-not-yet-swept threads can still be deleted by their owner: erasing data on
            # request must never depend on the sweeper having run.
            cur = await conn.execute(
                f"""
                DELETE FROM {TABLE}
                 WHERE thread_id = %s AND user_id = %s AND workflow = %s
                   AND NOT {_LIVE_LEASE}
                   AND (%s::integer IS NULL OR version = %s::integer)
                RETURNING thread_id
                """,
                (tid, uid, workflow, expected_version, expected_version),
            )
            if await cur.fetchone() is None:
                raise await self._why_not(conn, tid, uid, workflow, expected_version, True)

    async def delete_expired(self, *, limit: int) -> int:
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"""
                WITH doomed AS (
                    SELECT thread_id FROM {TABLE}
                     WHERE expires_at <= now() AND NOT {_LIVE_LEASE}
                     ORDER BY expires_at
                     LIMIT %s
                     FOR UPDATE SKIP LOCKED
                )
                DELETE FROM {TABLE} t USING doomed WHERE t.thread_id = doomed.thread_id
                """,
                (limit,),
            )
            return cur.rowcount

    async def _why_not(
        self,
        conn: AsyncConnection[DictRow],
        tid: str,
        uid: str,
        workflow: str,
        expected_version: int | None,
        include_expired: bool,
    ) -> Exception:
        """Explain a conditional UPDATE/DELETE that matched no row (read after the fact)."""
        cur = await conn.execute(
            f"SELECT status, version, {_LIVE_LEASE} AS busy FROM {TABLE} "
            "WHERE thread_id = %s AND user_id = %s AND workflow = %s "
            "AND (%s OR expires_at > now())",
            (tid, uid, workflow, include_expired),
        )
        row: dict[str, Any] | None = await cur.fetchone()
        if row is None:
            return ThreadNotFoundError("Workflow thread not found.")
        version = int(row["version"])
        if row["busy"]:
            return ThreadBusyError(
                "This plan is being updated by another request. Try again shortly.",
                current_version=version,
            )
        if expected_version is not None and version != expected_version:
            return ThreadVersionConflictError(
                "This plan changed since you loaded it. Reload it and try again.",
                current_version=version,
            )
        return ThreadStateError(
            f"This action is not allowed while the plan is {row['status']}.",
            current_version=version,
        )
