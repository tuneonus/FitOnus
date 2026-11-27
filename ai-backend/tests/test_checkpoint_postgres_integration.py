"""Durable workflow threads on a REAL PostgreSQL server (Phase 05).

Skipped unless `AI_CHECKPOINT_TEST_DATABASE_URL` points at a throwaway server with a superuser, e.g.

    AI_CHECKPOINT_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:54329/postgres \
        .venv/bin/python -m pytest tests/test_checkpoint_postgres_integration.py

Never point it at a shared database: every run creates (and drops) its own database and role.

What the module builds:
  * a fresh database with a stub `public.users` table, then the REAL Node migration
    backend/migrations/0035_create_ai_workflow_checkpoints.sql;
  * a least-privileged login role with exactly the grants docs/checkpointing.md prescribes;
  * the production `CheckpointRuntime` (pool, AsyncPostgresSaver, registry, AES-GCM serializer)
    connecting as that role, with `production=True` so the privilege self-check is enforced.
"""

import asyncio
import os
import uuid
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import psycopg
import pytest
from psycopg import errors
from psycopg.rows import dict_row

from checkpoint_fakes import OTHER_KEY, TEST_KEY, CountingToolsClient, plan_request
from conftest import FakeLlm
from onusfit_ai.features.workout_planner.application.generator import WorkoutPlanGenerator
from onusfit_ai.features.workout_planner.application.graph.builder import (
    build_workout_planner_graph,
)
from onusfit_ai.features.workout_planner.application.graph.state import (
    CHECKPOINT_STATE_TYPES,
    create_initial_planner_state,
)
from onusfit_ai.features.workout_planner.application.threads import WorkoutPlanThreadService
from onusfit_ai.features.workout_planner.domain.review import PlanReviewDecision
from onusfit_ai.shared.checkpointing.ports import (
    CheckpointerUnavailableError,
    ThreadBusyError,
    ThreadLeaseLostError,
    ThreadLimitReachedError,
    ThreadNotFoundError,
    ThreadStateError,
    ThreadStatus,
    ThreadVersionConflictError,
    WorkflowRunFailedError,
)
from onusfit_ai.shared.checkpointing.runtime import EXPECTED_SCHEMA_VERSION, CheckpointRuntime
from onusfit_ai.shared.checkpointing.serde import CheckpointCryptoError
from onusfit_ai.shared.config.checkpointing import CheckpointSettings

ADMIN_URL = os.environ.get("AI_CHECKPOINT_TEST_DATABASE_URL", "").strip()
pytestmark = pytest.mark.skipif(
    not ADMIN_URL, reason="AI_CHECKPOINT_TEST_DATABASE_URL is not set (needs a throwaway server)"
)

MIGRATION = (
    Path(__file__).resolve().parents[2]
    / "backend"
    / "migrations"
    / "0035_create_ai_workflow_checkpoints.sql"
)
LANGGRAPH_TABLES = ("checkpoint_migrations", "checkpoints", "checkpoint_blobs", "checkpoint_writes")
ROLE_PASSWORD = "test" * 4  # low-entropy on purpose: a throwaway role, and Gitleaks runs in CI
WORKFLOW = "workout_plan"
CANARY_LIMITATION = "CANARY-LIMITATION-7f3a"
CANARY_FEEDBACK = "CANARY-FEEDBACK-91bd"
# The only state values LangGraph may store unencrypted (inline top-level primitives).
INLINE_ALLOWED = {
    "user_id",
    "trace_id",
    "repair_attempts",
    "max_repairs",
    "is_finalized",
    "start_time",
    "deadline",
    "review_decision",
    "revision_count",
    "max_revisions",
}


def _with(url: str, *, user: str | None = None, password: str | None = None, db: str) -> str:
    parts = urlsplit(url)
    host = parts.hostname or "127.0.0.1"
    port = f":{parts.port}" if parts.port else ""
    name = user if user is not None else (parts.username or "")
    secret = password if password is not None else (parts.password or "")
    auth = f"{name}:{secret}@" if secret else (f"{name}@" if name else "")
    return urlunsplit((parts.scheme, f"{auth}{host}{port}", f"/{db}", parts.query, ""))


class Db:
    def __init__(self, name: str, role: str) -> None:
        self.name = name
        self.role = role
        self.admin_url = _with(ADMIN_URL, db=name)
        self.role_url = _with(ADMIN_URL, user=role, password=ROLE_PASSWORD, db=name)

    def admin(self) -> psycopg.Connection[dict[str, Any]]:
        return psycopg.connect(self.admin_url, autocommit=True, row_factory=dict_row)

    def query(self, sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
        with self.admin() as conn:
            cur = conn.execute(sql, params)  # type: ignore[arg-type]
            return cur.fetchall() if cur.description is not None else []

    def member(self) -> str:
        member_id = str(uuid.uuid4())
        self.query("INSERT INTO public.users (id) VALUES (%s)", (member_id,))
        return member_id

    def row_counts(self, thread_id: str) -> dict[str, int]:
        counts = {}
        for table in ("workflow_threads", "checkpoints", "checkpoint_blobs", "checkpoint_writes"):
            [row] = self.query(
                f"SELECT count(*) AS n FROM ai_checkpoints.{table} WHERE thread_id = %s",
                (thread_id,),
            )
            counts[table] = int(row["n"])
        return counts


@pytest.fixture(scope="module")
def db() -> Iterator[Db]:
    suffix = uuid.uuid4().hex[:10]
    target = Db(f"onusfit_cp_test_{suffix}", f"onusfit_cp_role_{suffix}")
    with psycopg.connect(ADMIN_URL, autocommit=True) as admin:
        admin.execute(f'CREATE DATABASE "{target.name}"')
        admin.execute(f"CREATE ROLE {target.role} LOGIN PASSWORD '{ROLE_PASSWORD}'")
    try:
        with target.admin() as conn:
            conn.execute("CREATE TABLE public.users (id uuid PRIMARY KEY)")  # Node's table, stubbed
            conn.execute(MIGRATION.read_text(encoding="utf-8"))  # type: ignore[arg-type]
            # Exactly the grants docs/checkpointing.md prescribes for the service's role.
            conn.execute(f"GRANT USAGE ON SCHEMA ai_checkpoints TO {target.role}")
            conn.execute(
                "GRANT SELECT, INSERT, UPDATE, DELETE ON ai_checkpoints.workflow_threads, "
                "ai_checkpoints.checkpoints, ai_checkpoints.checkpoint_blobs, "
                f"ai_checkpoints.checkpoint_writes TO {target.role}"
            )
            conn.execute(f"GRANT SELECT ON ai_checkpoints.checkpoint_migrations TO {target.role}")
            conn.execute(f"ALTER ROLE {target.role} SET search_path = ai_checkpoints")
        yield target
    finally:
        with psycopg.connect(ADMIN_URL, autocommit=True) as admin:
            admin.execute(f'DROP DATABASE IF EXISTS "{target.name}" WITH (FORCE)')
            admin.execute(f"DROP ROLE IF EXISTS {target.role}")


def settings(url: str, **overrides: Any) -> CheckpointSettings:
    values: dict[str, Any] = {
        "enabled": True,
        "database_url": url,
        "encryption_key": TEST_KEY,
        "previous_keys": (),
        "pool_max_size": 10,
        "thread_ttl_hours": 1.0,
        "max_active_threads_per_user": 3,
        "run_timeout_s": 15.0,
        "lease_ttl_s": 60.0,
        "sweep_interval_s": 900.0,
        "environment": "production",
    }
    values.update(overrides)
    return CheckpointSettings(**values)


async def open_runtime(url: str, *, production: bool = True, **overrides: Any) -> CheckpointRuntime:
    runtime = CheckpointRuntime(
        settings(url, **overrides), allowed_types=CHECKPOINT_STATE_TYPES, production=production
    )
    await runtime.open()
    return runtime


@pytest.fixture
async def runtime(db: Db) -> AsyncIterator[CheckpointRuntime]:
    rt = await open_runtime(db.role_url)
    await rt.ensure_ready()
    yield rt
    await rt.close()


def service(rt: CheckpointRuntime, **kwargs: Any) -> WorkoutPlanThreadService:
    options: dict[str, Any] = {"llm": FakeLlm(), "run_timeout_s": rt.settings.run_timeout_s}
    options.update(kwargs)
    return WorkoutPlanThreadService(checkpointer=rt.saver, registry=rt.registry, **options)


APPROVE = PlanReviewDecision(decision="approve")
REJECT = PlanReviewDecision(decision="reject")


# --- schema ownership and least privilege -----------------------------------------------------------


async def test_the_migration_matches_the_schema_the_installed_library_creates(db: Db) -> None:
    from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

    db.query("DROP SCHEMA IF EXISTS lg_reference CASCADE")
    db.query("CREATE SCHEMA lg_reference")
    async with await psycopg.AsyncConnection.connect(
        db.admin_url, autocommit=True, row_factory=dict_row, prepare_threshold=0
    ) as conn:
        await conn.execute("SET search_path TO lg_reference")
        await AsyncPostgresSaver(conn).setup()  # type: ignore[arg-type]

    def shape(schema: str) -> dict[str, Any]:
        tables = list(LANGGRAPH_TABLES)
        columns = db.query(
            "SELECT table_name, column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns WHERE table_schema = %s AND table_name = ANY(%s) "
            "ORDER BY table_name, column_name",
            (schema, tables),
        )
        keys = db.query(
            "SELECT tc.table_name, string_agg(k.column_name, ',' ORDER BY k.ordinal_position) AS cols "
            "FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage k "
            "ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema "
            "WHERE tc.table_schema = %s AND tc.constraint_type = 'PRIMARY KEY' "
            "AND tc.table_name = ANY(%s) GROUP BY tc.table_name ORDER BY tc.table_name",
            (schema, tables),
        )
        indexes = db.query(
            "SELECT tablename, indexname, replace(indexdef, %s || '.', '') AS def FROM pg_indexes "
            "WHERE schemaname = %s AND tablename = ANY(%s) ORDER BY indexname",
            (schema, schema, tables),
        )
        versions = db.query(f"SELECT v FROM {schema}.checkpoint_migrations ORDER BY v")
        return {"columns": columns, "keys": keys, "indexes": indexes, "versions": versions}

    ours, reference = shape("ai_checkpoints"), shape("lg_reference")
    assert ours == reference
    assert [r["v"] for r in ours["versions"]] == list(range(EXPECTED_SCHEMA_VERSION + 1))
    db.query("DROP SCHEMA lg_reference CASCADE")


async def test_the_service_role_reaches_its_schema_and_nothing_else(
    db: Db, runtime: CheckpointRuntime
) -> None:
    async with runtime.pool.connection() as conn:
        cur = await conn.execute("SELECT current_user AS u, current_schema() AS s")
        row = await cur.fetchone()
        assert row == {"u": db.role, "s": "ai_checkpoints"}
    forbidden = [
        "SELECT * FROM public.users",
        "CREATE TABLE ai_checkpoints.sneaky (id int)",
        "INSERT INTO ai_checkpoints.checkpoint_migrations VALUES (99)",
        "DROP TABLE ai_checkpoints.checkpoints",
        "ALTER TABLE ai_checkpoints.workflow_threads DROP CONSTRAINT ck_workflow_threads_lease",
    ]
    with psycopg.connect(db.role_url, autocommit=True) as conn:
        for sql in forbidden:
            with pytest.raises(errors.InsufficientPrivilege):
                conn.execute(sql)  # type: ignore[arg-type]


async def test_an_over_privileged_role_is_refused_in_production_only(db: Db) -> None:
    strict = await open_runtime(db.admin_url, production=True)  # a superuser
    try:
        with pytest.raises(CheckpointerUnavailableError):
            await strict.ensure_ready()
    finally:
        await strict.close()
    relaxed = await open_runtime(db.admin_url, production=False)
    try:
        await relaxed.ensure_ready()  # development: logged as a warning, not refused
    finally:
        await relaxed.close()


async def test_a_schema_version_the_library_does_not_expect_is_refused(db: Db) -> None:
    db.query("DELETE FROM ai_checkpoints.checkpoint_migrations WHERE v = %s", (9,))
    stale = await open_runtime(db.role_url)
    try:
        with pytest.raises(CheckpointerUnavailableError):
            await stale.ensure_ready()
    finally:
        await stale.close()
        db.query("INSERT INTO ai_checkpoints.checkpoint_migrations (v) VALUES (9)")


async def test_an_unreachable_database_is_a_503_not_a_crash() -> None:
    dead = await open_runtime("postgresql://nobody@127.0.0.1:1/none", production=True)
    try:
        with pytest.raises(CheckpointerUnavailableError):
            await dead.ensure_ready()
        with pytest.raises(CheckpointerUnavailableError):  # cached back-off, no reconnect storm
            await dead.ensure_ready()
    finally:
        await dead.close()


async def test_no_checkpoint_can_exist_for_an_unregistered_thread(
    db: Db, runtime: CheckpointRuntime
) -> None:
    graph = build_workout_planner_graph(checkpointer=runtime.saver, human_review=True)
    member = db.member()
    state = create_initial_planner_state(
        plan_request(member), trace_id="t", max_repairs=2, deadline_ms=10_000
    )
    with pytest.raises(errors.ForeignKeyViolation):
        await graph.ainvoke(state, {"configurable": {"thread_id": str(uuid.uuid4())}})


# --- the human-in-the-loop flow, across "process restarts" --------------------------------------------


async def test_a_draft_survives_a_restart_and_is_revised_then_approved(db: Db) -> None:
    alice = db.member()
    first = await open_runtime(db.role_url)
    llm = FakeLlm()
    try:
        started = await service(first, llm=llm).start(
            plan_request(alice, physical_limitations=[CANARY_LIMITATION]),
            user_id=alice,
            trace_id="req-start",
        )
    finally:
        await first.close()  # the process that drafted the plan is gone
    assert started.record.status is ThreadStatus.AWAITING_REVIEW and started.plan is not None

    second = await open_runtime(db.role_url)  # a brand-new pool, saver and service
    try:
        reloaded = await service(second).get(started.record.thread_id, user_id=alice)
        assert reloaded.plan == started.plan
        assert reloaded.record.version == started.record.version == 2

        revised = await service(second, llm=llm).review(
            started.record.thread_id,
            user_id=alice,
            expected_version=2,
            decision=PlanReviewDecision(decision="revise", feedback=CANARY_FEEDBACK),
        )
        assert revised.record.status is ThreadStatus.AWAITING_REVIEW
        assert revised.record.revision_count == 1 and revised.record.version == 4
        assert CANARY_FEEDBACK in llm.calls[-1]["prompt"]

        approved = await service(second).review(
            started.record.thread_id, user_id=alice, expected_version=4, decision=APPROVE
        )
        assert approved.record.status is ThreadStatus.APPROVED and approved.record.version == 6
        listed = await service(second).list_threads(user_id=alice)
        assert [(t.thread_id, t.status) for t in listed] == [
            (started.record.thread_id, ThreadStatus.APPROVED)
        ]
    finally:
        await second.close()

    # --- what is actually stored --------------------------------------------------------------------
    tid = started.record.thread_id
    checkpoints = db.query(
        "SELECT checkpoint, metadata, checkpoint::text || metadata::text AS text "
        "FROM ai_checkpoints.checkpoints WHERE thread_id = %s",
        (tid,),
    )
    blobs = db.query(
        "SELECT type, blob FROM ai_checkpoints.checkpoint_blobs WHERE thread_id = %s "
        "UNION ALL SELECT type, blob FROM ai_checkpoints.checkpoint_writes WHERE thread_id = %s",
        (tid, tid),
    )
    assert checkpoints and blobs
    stored = b"".join(row["text"].encode() for row in checkpoints) + b"".join(
        (row["type"] or "").encode() + bytes(row["blob"] or b"") for row in blobs
    )
    for canary in (CANARY_LIMITATION, CANARY_FEEDBACK, "Fewer"):
        assert canary.encode() not in stored, canary
    for row in blobs:
        if row["type"] != "empty":
            assert "+aesgcm." in row["type"], row["type"]  # every payload is encrypted
    for row in checkpoints:
        # LangGraph stores primitives inline. Besides the allowed ids/counters/flags, the only inline
        # values may be empty ones: model fields that are still None, and its own trigger channels.
        inline = row["checkpoint"]["channel_values"]
        extra = {k: v for k, v in inline.items() if k not in INLINE_ALLOWED and v is not None}
        assert not extra, extra
        assert alice not in str(row["metadata"])  # the member id never lands in metadata


async def test_a_rotated_key_reads_old_threads_and_a_wrong_key_reads_nothing(db: Db) -> None:
    member = db.member()
    original = await open_runtime(db.role_url)
    try:
        started = await service(original).start(plan_request(member), user_id=member, trace_id="r")
    finally:
        await original.close()
    rotated = await open_runtime(db.role_url, encryption_key=OTHER_KEY, previous_keys=(TEST_KEY,))
    try:
        view = await service(rotated).get(started.record.thread_id, user_id=member)
        assert view.plan == started.plan
    finally:
        await rotated.close()
    wrong = await open_runtime(db.role_url, encryption_key=OTHER_KEY)
    try:
        with pytest.raises(CheckpointCryptoError):
            await service(wrong).get(started.record.thread_id, user_id=member)
    finally:
        await wrong.close()


# --- isolation and concurrency ---------------------------------------------------------------------


async def test_members_are_isolated(db: Db, runtime: CheckpointRuntime) -> None:
    alice, bob = db.member(), db.member()
    started = await service(runtime).start(plan_request(alice), user_id=alice, trace_id="r")
    tid = started.record.thread_id
    svc = service(runtime)
    for attempt in (
        svc.get(tid, user_id=bob),
        svc.review(tid, user_id=bob, expected_version=2, decision=APPROVE),
        svc.recover(tid, user_id=bob, expected_version=None),
        svc.delete(tid, user_id=bob, expected_version=None),
        svc.get("not-a-uuid", user_id=alice),
        svc.get(tid, user_id="not-a-uuid"),
    ):
        with pytest.raises(ThreadNotFoundError):
            await attempt
    assert await svc.list_threads(user_id=bob) == []
    assert (await svc.get(tid, user_id=alice)).record.status is ThreadStatus.AWAITING_REVIEW


async def test_concurrent_decisions_on_one_thread_apply_exactly_once(
    db: Db, runtime: CheckpointRuntime
) -> None:
    member = db.member()
    started = await service(runtime).start(plan_request(member), user_id=member, trace_id="r")
    tid = started.record.thread_id
    results = await asyncio.gather(
        *(
            service(runtime).review(
                tid, user_id=member, expected_version=2, decision=APPROVE if i % 2 else REJECT
            )
            for i in range(6)
        ),
        return_exceptions=True,
    )
    wins = [r for r in results if not isinstance(r, BaseException)]
    assert len(wins) == 1, results
    assert all(
        isinstance(r, ThreadVersionConflictError | ThreadBusyError | ThreadStateError)
        for r in results
        if isinstance(r, BaseException)
    ), results
    [row] = db.query(
        "SELECT status FROM ai_checkpoints.workflow_threads WHERE thread_id = %s", (tid,)
    )
    assert row["status"] == wins[0].record.status.value


async def test_concurrent_claims_hand_out_exactly_one_lease(
    db: Db, runtime: CheckpointRuntime
) -> None:
    member = db.member()
    started = await service(runtime).start(plan_request(member), user_id=member, trace_id="r")
    results = await asyncio.gather(
        *(
            runtime.registry.claim(
                thread_id=started.record.thread_id,
                user_id=member,
                workflow=WORKFLOW,
                expected_version=2,
                from_statuses=frozenset({ThreadStatus.AWAITING_REVIEW}),
                take_over_expired_lease=False,
            )
            for _ in range(10)
        ),
        return_exceptions=True,
    )
    assert sum(not isinstance(r, BaseException) for r in results) == 1


async def test_parallel_starts_respect_the_open_thread_limit(db: Db) -> None:
    member = db.member()
    rt = await open_runtime(db.role_url, max_active_threads_per_user=2)
    try:
        results = await asyncio.gather(
            *(
                service(rt).start(plan_request(member), user_id=member, trace_id=f"r{i}")
                for i in range(6)
            ),
            return_exceptions=True,
        )
        assert sum(not isinstance(r, BaseException) for r in results) == 2, results
        assert sum(isinstance(r, ThreadLimitReachedError) for r in results) == 4
        [row] = db.query(
            "SELECT count(*) AS n FROM ai_checkpoints.workflow_threads WHERE user_id = %s",
            (member,),
        )
        assert row["n"] == 2
    finally:
        await rt.close()


# --- recovery ------------------------------------------------------------------------------------------


class FailOnceGenerator(WorkoutPlanGenerator):
    def __init__(self, *, hang: bool = False) -> None:
        super().__init__()
        self.calls = 0
        self.hang = hang
        self.entered = asyncio.Event()

    async def generate_workout_plan(self, *args: Any, **kwargs: Any) -> Any:
        self.calls += 1
        if self.calls == 1:
            self.entered.set()
            if self.hang:
                await asyncio.sleep(3600)
            raise RuntimeError("crash while drafting")
        return await super().generate_workout_plan(*args, **kwargs)


async def test_a_failed_run_resumes_in_a_new_process_without_redoing_finished_steps(
    db: Db,
) -> None:
    member = db.member()
    tools, generator = CountingToolsClient(), FailOnceGenerator()
    first = await open_runtime(db.role_url)
    try:
        with pytest.raises(WorkflowRunFailedError):
            await service(first, generator=generator, tools_client=tools).start(
                plan_request(member), user_id=member, trace_id="r"
            )
    finally:
        await first.close()
    [row] = db.query(
        "SELECT thread_id, status, error_code, lease_id FROM ai_checkpoints.workflow_threads "
        "WHERE user_id = %s",
        (member,),
    )
    assert (row["status"], row["error_code"], row["lease_id"]) == (
        "failed",
        "WORKFLOW_RUN_FAILED",
        None,
    )

    second = await open_runtime(db.role_url)
    try:
        recovered = await service(second, generator=generator, tools_client=tools).recover(
            row["thread_id"], user_id=member, expected_version=None
        )
        assert recovered.record.status is ThreadStatus.AWAITING_REVIEW
        assert tools.calls == 1 and generator.calls == 2
        values = (
            await service(second)._graph.aget_state(  # noqa: SLF001
                {"configurable": {"thread_id": row["thread_id"]}}
            )
        ).values
        nodes = [e["node"] for e in values["telemetry_events"]]
        assert [n for n in nodes if n != "generate_plan"][:3] == [
            "understand_goal",
            "assemble_context",
            "retrieve_exercises",
        ]
        assert nodes.count("assemble_context") == 1
    finally:
        await second.close()


async def test_a_dead_workers_thread_is_taken_over_only_after_its_lease_expires(
    db: Db, runtime: CheckpointRuntime
) -> None:
    member = db.member()
    tools, generator = CountingToolsClient(), FailOnceGenerator(hang=True)
    task = asyncio.create_task(
        service(runtime, generator=generator, tools_client=tools).start(
            plan_request(member), user_id=member, trace_id="r"
        )
    )
    await asyncio.wait_for(generator.entered.wait(), timeout=10)
    task.cancel()  # the worker "dies" mid-draft: no release, the lease stays live
    with pytest.raises(asyncio.CancelledError):
        await task
    [row] = db.query(
        "SELECT thread_id, status FROM ai_checkpoints.workflow_threads WHERE user_id = %s",
        (member,),
    )
    assert row["status"] == "running"
    with pytest.raises(ThreadBusyError):
        await service(runtime).recover(row["thread_id"], user_id=member, expected_version=None)

    db.query(
        "UPDATE ai_checkpoints.workflow_threads SET lease_expires_at = now() - interval '1 second' "
        "WHERE thread_id = %s",
        (row["thread_id"],),
    )
    recovered = await service(runtime, generator=generator, tools_client=tools).recover(
        row["thread_id"], user_id=member, expected_version=None
    )
    assert recovered.record.status is ThreadStatus.AWAITING_REVIEW
    assert tools.calls == 1  # the dead worker's finished steps were not repeated


async def test_a_worker_whose_lease_was_taken_over_cannot_write_back(
    db: Db, runtime: CheckpointRuntime
) -> None:
    member = db.member()
    thread_id = str(uuid.uuid4())
    stale = await runtime.registry.create(thread_id=thread_id, user_id=member, workflow=WORKFLOW)
    db.query(
        "UPDATE ai_checkpoints.workflow_threads SET lease_expires_at = now() - interval '1 second' "
        "WHERE thread_id = %s",
        (thread_id,),
    )
    await runtime.registry.claim(
        thread_id=thread_id,
        user_id=member,
        workflow=WORKFLOW,
        expected_version=None,
        from_statuses=frozenset({ThreadStatus.FAILED}),
        take_over_expired_lease=True,
    )
    with pytest.raises(ThreadLeaseLostError):
        await runtime.registry.release(stale, status=ThreadStatus.AWAITING_REVIEW, revision_count=0)


# --- erasure -------------------------------------------------------------------------------------------


async def test_deleting_a_member_account_erases_every_checkpoint(
    db: Db, runtime: CheckpointRuntime
) -> None:
    member = db.member()
    started = await service(runtime).start(plan_request(member), user_id=member, trace_id="r")
    before = db.row_counts(started.record.thread_id)
    assert before["workflow_threads"] == 1 and before["checkpoints"] > 0
    assert before["checkpoint_blobs"] > 0 and before["checkpoint_writes"] > 0
    db.query(
        "DELETE FROM public.users WHERE id = %s", (member,)
    )  # what Node's account deletion does
    assert set(db.row_counts(started.record.thread_id).values()) == {0}


async def test_deleting_a_thread_erases_its_checkpoints_but_not_while_it_runs(
    db: Db, runtime: CheckpointRuntime
) -> None:
    member = db.member()
    started = await service(runtime).start(plan_request(member), user_id=member, trace_id="r")
    tid = started.record.thread_id
    lease = await runtime.registry.claim(
        thread_id=tid,
        user_id=member,
        workflow=WORKFLOW,
        expected_version=2,
        from_statuses=frozenset({ThreadStatus.AWAITING_REVIEW}),
        take_over_expired_lease=False,
    )
    with pytest.raises(ThreadBusyError):
        await service(runtime).delete(tid, user_id=member, expected_version=None)
    await runtime.registry.release(lease, status=ThreadStatus.AWAITING_REVIEW, revision_count=0)
    with pytest.raises(ThreadVersionConflictError):
        await service(runtime).delete(tid, user_id=member, expected_version=2)
    await service(runtime).delete(tid, user_id=member, expected_version=4)
    assert set(db.row_counts(tid).values()) == {0}


async def test_the_sweeper_deletes_expired_threads_and_spares_live_runs(
    db: Db, runtime: CheckpointRuntime
) -> None:
    member = db.member()
    expired = await service(runtime).start(plan_request(member), user_id=member, trace_id="r")
    live_id = str(uuid.uuid4())
    await runtime.registry.create(thread_id=live_id, user_id=member, workflow=WORKFLOW)
    db.query(
        "UPDATE ai_checkpoints.workflow_threads SET expires_at = now() - interval '1 second' "
        "WHERE thread_id = ANY(%s)",
        ([expired.record.thread_id, live_id],),
    )
    assert await runtime.sweep_once() >= 1
    assert set(db.row_counts(expired.record.thread_id).values()) == {0}
    assert db.row_counts(live_id)["workflow_threads"] == 1  # a live lease is never swept
    with pytest.raises(ThreadNotFoundError):  # but expired threads are invisible to their owner
        await service(runtime).get(live_id, user_id=member)


# --- the real application, configured only through its environment -----------------------------------


def test_the_app_lifespan_wires_checkpointing_from_the_environment(
    db: Db, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Boot the real app (lifespan included) and drive the HTTP routes against PostgreSQL."""
    import base64

    from fastapi.testclient import TestClient

    from conftest import make_token
    from onusfit_ai.main import create_app
    from onusfit_ai.shared.checkpointing.runtime import get_checkpoint_runtime
    from onusfit_ai.shared.llm.dependencies import get_llm

    member = db.member()
    monkeypatch.setenv("AI_CHECKPOINTER_ENABLED", "true")
    monkeypatch.setenv("AI_CHECKPOINT_DATABASE_URL", db.role_url)
    monkeypatch.setenv("AI_CHECKPOINT_ENCRYPTION_KEY", base64.b64encode(TEST_KEY).decode())
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    llm = FakeLlm()
    app = create_app()
    app.dependency_overrides[get_llm] = lambda: llm
    headers = {"Authorization": f"Bearer {make_token(scope='ai:workout:plan', sub=member)}"}

    with TestClient(app) as client:  # `with` runs the lifespan: the runtime is built from env vars
        assert get_checkpoint_runtime() is not None
        body = plan_request(member).model_dump(mode="json")
        started = client.post(
            "/internal/v1/ai/workout-planner/threads/start", json=body, headers=headers
        )
        assert started.status_code == 200, started.text
        tid = started.json()["thread_id"]
        headers["Authorization"] = f"Bearer {make_token(scope='ai:workout:plan', sub=member)}"
        approved = client.post(
            "/internal/v1/ai/workout-planner/threads/review",
            json={"thread_id": tid, "expected_version": 2, "decision": "approve"},
            headers=headers,
        )
        assert approved.status_code == 200 and approved.json()["status"] == "approved"
    assert get_checkpoint_runtime() is None  # shutdown closed the pool
    [row] = db.query(
        "SELECT status, version FROM ai_checkpoints.workflow_threads WHERE thread_id = %s", (tid,)
    )
    assert row == {"status": "approved", "version": 4}
