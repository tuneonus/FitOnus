"""Test doubles for durable workflow threads: an in-memory registry with the PostgreSQL semantics.

`InMemoryThreadRegistry` mirrors `shared/checkpointing/registry.py` rule for rule (owner scoping,
versions, leases and fencing, the open-thread limit, expiry), so service and route tests run without
a database. tests/test_checkpoint_postgres_integration.py runs the same scenarios on PostgreSQL.
"""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from onusfit_ai.features.workout_planner.application.graph.state import CHECKPOINT_STATE_TYPES
from onusfit_ai.features.workout_planner.domain.contracts import WorkoutGenerationRequest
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
from onusfit_ai.shared.checkpointing.serde import build_checkpoint_serializer

TEST_KEY = bytes(range(32))
OTHER_KEY = bytes(range(1, 33))
ALICE = "11111111-1111-1111-1111-111111111111"  # `sub` of conftest.make_token
BOB = "22222222-2222-4222-8222-222222222222"


def serializer(key: bytes = TEST_KEY, previous: tuple[bytes, ...] = ()) -> Any:
    return build_checkpoint_serializer(
        current_key=key, previous_keys=previous, allowed_types=CHECKPOINT_STATE_TYPES
    )


def plan_request(user_id: str = ALICE, **overrides: Any) -> WorkoutGenerationRequest:
    fields: dict[str, Any] = {
        "user_id": user_id,
        "goal": "muscle_building",
        "experience_level": "intermediate",
        "available_equipment": ["dumbbells", "bench", "bodyweight"],
        "days_per_week": 3,
        "session_duration_minutes": 45,
        "environment": "gym",
        "physical_limitations": [],
    }
    fields.update(overrides)
    return WorkoutGenerationRequest.model_validate(fields)


class CountingToolsClient:
    """Stands in for the Node internal tools client; counts context-assembly calls."""

    def __init__(self) -> None:
        self.calls = 0

    async def execute_tool(self, **_kwargs: Any) -> dict[str, Any]:
        self.calls += 1
        return {"workouts": []}


class InMemoryThreadRegistry:
    def __init__(
        self, *, max_active: int = 3, lease_ttl_s: float = 90.0, thread_ttl_s: float = 3600.0
    ) -> None:
        self.rows: dict[str, dict[str, Any]] = {}
        self._max_active = max_active
        self._lease_ttl = timedelta(seconds=lease_ttl_s)
        self._thread_ttl = timedelta(seconds=thread_ttl_s)
        self._lock = asyncio.Lock()

    @staticmethod
    def _now() -> datetime:
        return datetime.now(UTC)

    def _live_lease(self, row: dict[str, Any]) -> bool:
        return row["lease_expires_at"] is not None and row["lease_expires_at"] > self._now()

    def _record(self, row: dict[str, Any]) -> ThreadRecord:
        return ThreadRecord(
            thread_id=row["thread_id"],
            user_id=row["user_id"],
            workflow=row["workflow"],
            status=row["status"],
            version=row["version"],
            revision_count=row["revision_count"],
            error_code=row["error_code"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            expires_at=row["expires_at"],
            lease_active=self._live_lease(row),
        )

    def _find(
        self, thread_id: str, user_id: str, workflow: str, *, include_expired: bool = False
    ) -> dict[str, Any] | None:
        row = self.rows.get(thread_id)
        if row is None or row["user_id"] != user_id or row["workflow"] != workflow:
            return None
        if not include_expired and row["expires_at"] <= self._now():
            return None
        return row

    def _why_not(self, row: dict[str, Any] | None, expected_version: int | None) -> Exception:
        if row is None:
            return ThreadNotFoundError("Workflow thread not found.")
        if row["status"] is ThreadStatus.RUNNING and self._live_lease(row):
            return ThreadBusyError("busy", current_version=row["version"])
        if expected_version is not None and row["version"] != expected_version:
            return ThreadVersionConflictError("stale", current_version=row["version"])
        return ThreadStateError("state", current_version=row["version"])

    async def create(self, *, thread_id: str, user_id: str, workflow: str) -> ThreadLease:
        async with self._lock:
            active = [
                r
                for r in self.rows.values()
                if r["user_id"] == user_id
                and r["workflow"] == workflow
                and r["expires_at"] > self._now()
                and (
                    r["status"] is ThreadStatus.AWAITING_REVIEW
                    or (r["status"] is ThreadStatus.RUNNING and self._live_lease(r))
                )
            ]
            if len(active) >= self._max_active:
                raise ThreadLimitReachedError("limit")
            now = self._now()
            lease_id = str(uuid.uuid4())
            row = {
                "thread_id": thread_id,
                "user_id": user_id,
                "workflow": workflow,
                "status": ThreadStatus.RUNNING,
                "version": 1,
                "lease_id": lease_id,
                "lease_expires_at": now + self._lease_ttl,
                "revision_count": 0,
                "error_code": None,
                "created_at": now,
                "updated_at": now,
                "expires_at": now + self._thread_ttl,
            }
            self.rows[thread_id] = row
            return ThreadLease(thread_id=thread_id, lease_id=lease_id, record=self._record(row))

    async def get(self, *, thread_id: str, user_id: str, workflow: str) -> ThreadRecord:
        row = self._find(thread_id, user_id, workflow)
        if row is None:
            raise ThreadNotFoundError("Workflow thread not found.")
        return self._record(row)

    async def list_for_user(self, *, user_id: str, workflow: str, limit: int) -> list[ThreadRecord]:
        rows = [
            r
            for r in self.rows.values()
            if r["user_id"] == user_id
            and r["workflow"] == workflow
            and r["expires_at"] > self._now()
        ]
        rows.sort(key=lambda r: r["created_at"], reverse=True)
        return [self._record(r) for r in rows[:limit]]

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
        async with self._lock:
            row = self._find(thread_id, user_id, workflow)
            ok = (
                row is not None
                and (expected_version is None or row["version"] == expected_version)
                and (
                    row["status"] in from_statuses
                    or (
                        take_over_expired_lease
                        and row["status"] is ThreadStatus.RUNNING
                        and not self._live_lease(row)
                    )
                )
            )
            if not ok:
                raise self._why_not(row, expected_version)
            assert row is not None
            lease_id = str(uuid.uuid4())
            row.update(
                status=ThreadStatus.RUNNING,
                lease_id=lease_id,
                lease_expires_at=self._now() + self._lease_ttl,
                version=row["version"] + 1,
                error_code=None,
                updated_at=self._now(),
            )
            return ThreadLease(thread_id=thread_id, lease_id=lease_id, record=self._record(row))

    async def release(
        self,
        lease: ThreadLease,
        *,
        status: ThreadStatus,
        revision_count: int,
        error_code: str | None = None,
    ) -> ThreadRecord:
        async with self._lock:
            row = self.rows.get(lease.thread_id)
            if row is None or row["lease_id"] != lease.lease_id:
                raise ThreadLeaseLostError("lost")
            row.update(
                status=status,
                lease_id=None,
                lease_expires_at=None,
                version=row["version"] + 1,
                revision_count=revision_count,
                error_code=error_code,
                updated_at=self._now(),
                expires_at=self._now() + self._thread_ttl,
            )
            return self._record(row)

    async def delete(
        self, *, thread_id: str, user_id: str, workflow: str, expected_version: int | None
    ) -> None:
        async with self._lock:
            row = self._find(thread_id, user_id, workflow, include_expired=True)
            if (
                row is None
                or (row["status"] is ThreadStatus.RUNNING and self._live_lease(row))
                or (expected_version is not None and row["version"] != expected_version)
            ):
                raise self._why_not(row, expected_version)
            del self.rows[thread_id]

    async def delete_expired(self, *, limit: int) -> int:
        async with self._lock:
            doomed = [
                tid
                for tid, r in self.rows.items()
                if r["expires_at"] <= self._now()
                and not (r["status"] is ThreadStatus.RUNNING and self._live_lease(r))
            ][:limit]
            for tid in doomed:
                del self.rows[tid]
            return len(doomed)

    # test helpers
    def expire_lease(self, thread_id: str) -> None:
        self.rows[thread_id]["lease_expires_at"] = self._now() - timedelta(seconds=1)
