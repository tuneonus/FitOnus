"""What workflow code needs from durable thread storage, without knowing it is PostgreSQL.

Pure module (stdlib only): feature application layers import it, the PostgreSQL adapter in
`registry.py` implements it, and tests use in-memory fakes.

A *workflow thread* is one durable, resumable run of a LangGraph workflow, for exactly one member.
Its graph state lives in the LangGraph checkpoint tables; this registry row is the thread's
identity, owner and lifecycle:

    running ──► awaiting_review ──► running ──► approved | rejected
       │                                │
       └──────────► failed ◄────────────┘      (failed → running again through recovery)

Every transition increments `version`. A client that wants to change a thread sends the version it
last saw; a stale version is refused (optimistic concurrency, so a double tap or a second device
cannot apply a decision to a plan it never saw). Only one worker can hold a thread at a time: moving
to `running` takes a time-limited *lease*, and the run's results are written back only under that
lease (fencing), so a worker that lost its lease can never overwrite a newer run.
"""

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Final, Protocol


class ThreadStatus(StrEnum):
    RUNNING = "running"
    AWAITING_REVIEW = "awaiting_review"
    APPROVED = "approved"
    REJECTED = "rejected"
    FAILED = "failed"


# Statuses that count towards a member's limit of open threads.
ACTIVE_STATUSES: Final = frozenset({ThreadStatus.RUNNING, ThreadStatus.AWAITING_REVIEW})
TERMINAL_STATUSES: Final = frozenset({ThreadStatus.APPROVED, ThreadStatus.REJECTED})


@dataclass(frozen=True)
class ThreadRecord:
    thread_id: str
    user_id: str
    workflow: str
    status: ThreadStatus
    version: int
    revision_count: int
    error_code: str | None
    created_at: datetime
    updated_at: datetime
    expires_at: datetime
    lease_active: bool


@dataclass(frozen=True)
class ThreadLease:
    """Proof that this worker owns the thread until the lease expires."""

    thread_id: str
    lease_id: str
    record: ThreadRecord


class WorkflowThreadRegistry(Protocol):
    async def create(self, *, thread_id: str, user_id: str, workflow: str) -> ThreadLease: ...

    async def get(self, *, thread_id: str, user_id: str, workflow: str) -> ThreadRecord: ...

    async def list_for_user(
        self, *, user_id: str, workflow: str, limit: int
    ) -> list[ThreadRecord]: ...

    async def claim(
        self,
        *,
        thread_id: str,
        user_id: str,
        workflow: str,
        expected_version: int | None,
        from_statuses: frozenset[ThreadStatus],
        take_over_expired_lease: bool,
    ) -> ThreadLease: ...

    async def release(
        self,
        lease: ThreadLease,
        *,
        status: ThreadStatus,
        revision_count: int,
        error_code: str | None = None,
    ) -> ThreadRecord: ...

    async def delete(
        self, *, thread_id: str, user_id: str, workflow: str, expected_version: int | None
    ) -> None: ...

    async def delete_expired(self, *, limit: int) -> int: ...


# --- errors ---------------------------------------------------------------------------------------
# Raised by registries and workflow services; `shared/errors` maps each `code` to an HTTP status.
# None of them ever reached the model, except a failed run (WorkflowRunFailedError, dispatched).


class WorkflowThreadError(Exception):
    code: str = "WORKFLOW_THREAD_ERROR"
    status_code: int = 409
    dispatched: bool = False

    def __init__(self, message: str, *, current_version: int | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.current_version = current_version


class ThreadNotFoundError(WorkflowThreadError):
    """Unknown, expired, or another member's: the three are deliberately indistinguishable."""

    code = "THREAD_NOT_FOUND"
    status_code = 404


class ThreadVersionConflictError(WorkflowThreadError):
    code = "THREAD_VERSION_CONFLICT"


class ThreadBusyError(WorkflowThreadError):
    """Another request is running this thread right now (a live lease)."""

    code = "THREAD_BUSY"


class ThreadStateError(WorkflowThreadError):
    """The thread exists but is not in a state that allows this action."""

    code = "THREAD_STATE_CONFLICT"


class ThreadLimitReachedError(WorkflowThreadError):
    code = "THREAD_LIMIT_REACHED"


class ThreadNotRecoverableError(WorkflowThreadError):
    code = "THREAD_NOT_RECOVERABLE"


class ThreadLeaseLostError(WorkflowThreadError):
    """The lease expired and another worker took the thread over; this run's result is discarded."""

    code = "THREAD_LEASE_LOST"


class WorkflowRunFailedError(WorkflowThreadError):
    """The graph run failed; the thread is left `failed` and can be recovered."""

    code = "WORKFLOW_RUN_FAILED"
    status_code = 503
    dispatched = True


class WorkflowRunTimeoutError(WorkflowRunFailedError):
    code = "WORKFLOW_TIMEOUT"
    status_code = 504


class CheckpointerUnavailableError(WorkflowThreadError):
    """Checkpointing is switched off, or its database cannot be used right now."""

    code = "CHECKPOINTER_UNAVAILABLE"
    status_code = 503
