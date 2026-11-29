# Durable workflow threads (LangGraph checkpointing)

AI Engineering Phase 05. Off by default (`AI_CHECKPOINTER_ENABLED`). Nothing is deployed.

This guide covers what is checkpointed and why, the human review flow, the guarantees (recovery, isolation,
concurrency, privacy), the API, configuration, production setup and tests.

## Contents

1. [What is checkpointed, and what is not](#1-what-is-checkpointed-and-what-is-not)
2. [Architecture](#2-architecture)
3. [The human review flow](#3-the-human-review-flow)
4. [Thread lifecycle, versions and leases](#4-thread-lifecycle-versions-and-leases)
5. [Recovery and resume](#5-recovery-and-resume)
6. [Member isolation](#6-member-isolation)
7. [Data protection](#7-data-protection)
8. [LangSmith](#8-langsmith)
9. [API](#9-api)
10. [Configuration](#10-configuration)
11. [Production setup](#11-production-setup)
12. [Upgrading langgraph-checkpoint-postgres](#12-upgrading-langgraph-checkpoint-postgres)
13. [Tests and measurements](#13-tests-and-measurements)
14. [Limitations](#14-limitations)

## 1. What is checkpointed, and what is not

**Checkpointed: the workout planner, in a new "draft for review" mode.** The planner graph drafts a weekly plan,
validates it deterministically, then *pauses* for the member. The paused state is saved to PostgreSQL, so the
member can decide minutes or days later, on any instance, after a restart. This is the one multi-step,
human-in-the-loop flow the AI roadmap reserves LangGraph persistence for.

**Not checkpointed, on purpose:**

| Graph | Why not |
|---|---|
| Coach agent graph (`features/coach/application/agent/graph`) | One request, a few seconds, no pause. Conversations, messages and memories are already persisted by Node (`coach` module). A second copy in checkpoints would duplicate that data, add database writes on the hot chat path, and store health context in one more place. |
| Multi-agent graph (`features/coach/application/multi_agent/graph`) | Same reasons. |
| One-shot planner (`POST /workout-planner/generate`) | Unchanged. It compiles without a checkpointer, so it does not need, and does not touch, the database. |

## 2. Architecture

```
mobile ──► Node API (auth, quota, rate limit, public error codes)
             │  service JWT (scope ai:workout:plan, sub = member)
             ▼
           Python AI backend
             ├─ WorkoutPlanThreadService (application)
             │     ├─ LangGraph planner graph, human_review=True
             │     └─ WorkflowThreadRegistry port
             └─ shared/checkpointing (infrastructure)
                   ├─ AsyncPostgresSaver + AES-256-GCM serializer ─┐
                   └─ PostgresThreadRegistry ──────────────────────┤ one psycopg pool,
                                                                   ▼ dedicated role
                                       PostgreSQL schema ai_checkpoints (created by Node migration 0035)
```

- **Schema ownership.** `backend/migrations/0035_create_ai_workflow_checkpoints.sql` creates everything. The Python
  service never runs LangGraph's `setup()` or any DDL. At first use it checks, read-only, that
  `checkpoint_migrations` holds exactly the schema version its installed library expects, and refuses otherwise.
- **Least privilege.** Python connects with its own role (`AI_CHECKPOINT_DATABASE_URL`) that can only read and
  write the `ai_checkpoints` tables. It cannot read `public` tables. Member data the planner needs still comes from
  Node's internal tools, as before.
- **Layering** (enforced by `tests/test_architecture.py`): the application layer sees only
  `shared.checkpointing.ports` (pure) and LangGraph's `BaseCheckpointSaver`. Only `registry.py` and `runtime.py`
  import psycopg, and only `serde.py` imports `cryptography`. Presentation gets the store from
  `shared.checkpointing.dependencies`.
- **Availability.** The pool opens lazily, and the schema check runs on first use and is cached, with a 10 s
  back-off after a failure. An unreachable checkpoint database answers 503 on the thread routes only. Coach chat,
  meals, speech, `/generate` and `/health/ready` are unaffected.

## 3. The human review flow

```
understand_goal → assemble_context → retrieve_exercises → generate_plan → validate_plan
   validate_plan → repair_plan (bounded) → validate_plan …
   validate_plan → review_plan  ⏸ interrupt: the thread is saved, the request ends
                     ├─ approve → finalize_plan → END        (status approved)
                     ├─ reject  → END                         (status rejected)
                     └─ revise  → generate_plan → … → review_plan   (at most 2 revisions)
```

The same nodes serve both modes. `build_workout_planner_graph(checkpointer=…, human_review=True)` points the
validator's "ready" branch at `review_plan` instead of `finalize_plan`.

Deterministic rules (`domain/review.py`), checked by the service before resuming and again inside the graph:

- **approve** only if the draft passed `validate_plan_safety`. A draft with medical red flags, which is the
  recovery-only plan, can never be approved.
- **revise** needs feedback (at most 500 characters), at most `MAX_PLAN_REVISIONS = 2` times per thread. Feedback
  reaches the model as a sanitized "Member Feedback on the Previous Draft" section. With no feedback the prompt is
  byte-identical to the one-shot prompt.
- **reject** is always allowed.

`review_plan` runs again from the top when resumed (LangGraph semantics), so nothing before `interrupt()` has
side effects. Its pause payload holds no member data.

Approved plans are returned to the caller. They are **not** written to `workout_plans`: see
[Limitations](#14-limitations).

## 4. Thread lifecycle, versions and leases

`ai_checkpoints.workflow_threads` is the registry: one row per thread, scoped to its member.

```
running ──► awaiting_review ──► running ──► approved | rejected
   │                               │
   └────────► failed ◄─────────────┘      failed ──(recover)──► running
```

| Mechanism | Guarantees |
|---|---|
| **Version** (`version`, +1 on every transition) | A decision must carry the version the member saw. A stale or double-tapped decision gets 409 and is never applied to a plan the member did not see. |
| **Lease** (`lease_id`, `lease_expires_at`) | Moving to `running` is one conditional `UPDATE`: of N concurrent claims exactly one wins (tested with 10). A live lease makes the thread busy (409). |
| **Fencing** | A run writes its outcome only `WHERE lease_id = <its lease>`. A worker whose lease expired and was taken over cannot overwrite the newer run (`THREAD_LEASE_LOST`). |
| **Run limit < lease** | Every run is wrapped in `asyncio.timeout(AI_CHECKPOINT_RUN_TIMEOUT_S)` (22 s). The lease lasts 90 s, and config refuses a lease shorter than run limit + 30 s. A live run therefore never loses its lease. |
| **Open-thread limit** | At most `AI_CHECKPOINT_MAX_ACTIVE_THREADS_PER_USER` (3) threads `awaiting_review` or running per member. Creation takes a per-member transaction advisory lock, so parallel starts cannot exceed it (tested with 6 parallel starts). |
| **Expiry** | `expires_at` = last transition + `AI_CHECKPOINT_THREAD_TTL_HOURS` (72). Expired threads are invisible to their owner and deleted by the sweeper (`FOR UPDATE SKIP LOCKED`, safe on several instances). A thread with a live lease is never swept. |

All of this is enforced in PostgreSQL, so it holds across instances. Node does not hold a second copy of the
state.

## 5. Recovery and resume

- Runs use `durability="sync"`: each step's checkpoint is committed before the next step starts. A crash loses at
  most the step that was running.
- **Failed run** (exception or timeout): the service releases the lease with `status=failed` and
  `error_code=WORKFLOW_RUN_FAILED | WORKFLOW_TIMEOUT`, then answers 503 or 504.
- **Dead worker** (process killed mid-run): the row stays `running` with a lease. Recovery is refused (busy)
  until the lease expires, then it takes the thread over.
- `POST /threads/recover` continues from the latest checkpoint (`ainvoke(None)`). Finished steps are not run again:
  tests show context assembly (a Node tool call) still ran exactly once after a crash in `generate_plan`, in a
  different process.
- A thread that died before its first checkpoint has nothing to resume (`THREAD_NOT_RECOVERABLE`). The request was
  never stored anywhere else, so the member starts again.
- If Node gives up waiting before Python finishes, the thread is still saved. A later GET shows where it stopped.

## 6. Member isolation

| Layer | Rule |
|---|---|
| Node | The member is the authenticated actor. No body field names a member, and the service JWT `sub` is that actor. |
| Python routes | The member is the verified token subject. Request models forbid extra fields (`user_id` in a body is a 422). |
| Thread ids | Generated by the server (UUIDv4). Clients cannot choose one. |
| Registry | Every query filters by owner. An unknown, expired or other member's thread are all `THREAD_NOT_FOUND`. |
| Checkpoint | The state's `user_id` must equal the caller. A mismatch, meaning tampering or a bug, is logged and answered as not found. |
| Database | `workflow_threads.user_id → users(id) ON DELETE CASCADE`, and every checkpoint table `→ workflow_threads ON DELETE CASCADE`. No checkpoint row can exist for an unregistered thread. |

## 7. Data protection

**Encryption.** Every blob LangGraph serializes (state values, pending writes, interrupt payloads, resume values)
is encrypted with AES-256-GCM under a random 96-bit nonce. The stored type tag carries a key id (a SHA-256 prefix,
never the key). Blobs without encryption are refused on read.

**Rotation.** Set the new key as `AI_CHECKPOINT_ENCRYPTION_KEY` and list the old one in
`AI_CHECKPOINT_ENCRYPTION_PREVIOUS_KEYS`. New writes use the new key, and old threads stay readable. Remove the old
key after `AI_CHECKPOINT_THREAD_TTL_HOURS`. A thread written under a key that is no longer configured cannot be
read.

**Allow-listed deserialization.** The serializer revives only the planner's state types
(`CHECKPOINT_STATE_TYPES` in `graph/state.py`). LangGraph's default would revive any importable class.

**Not encrypted, by LangGraph's design.** Top-level `str`, `int`, `float`, `bool` and `None` state values are
stored inline in `checkpoints.checkpoint` (JSONB). The planner state keeps only ids, counters, flags, timestamps
and the decision word there. Anything a member wrote (limitations, feedback) lives inside models or lists, which
are encrypted. Checkpoint `metadata` gets primitive values from the run config, so only `thread_id` and
`workflow` go there, never a member id. A real-PostgreSQL test scans every stored column for canary strings.

**Erasure.** Deleting a thread, an expired thread or a member account removes every checkpoint row in the same
transaction (foreign keys).

## 8. LangSmith

Each request of a thread (start, revise, approve, …) is its own trace. The root run of each one carries `thread_id`,
`workflow`, `workflowAction` (`start`, `review_revise`, …) and `threadStatus`, so LangSmith's **Threads** view shows
the whole review conversation together. LangGraph's runs inside it carry the same `thread_id`. All four keys are on
the redaction allow-list. Inputs, outputs, plans and feedback are never sent: a test checks the bytes sent for
canaries and the member id. See [langsmith.md](langsmith.md).

## 9. API

### Public (Node, `/api/v1/workouts`, authenticated)

| Method | Path | Quota | Notes |
|---|---|---|---|
| POST | `/plans/ai/threads` | 1 `workout_generator` | Same body as `/plans/ai/generate`. 201 with the draft. |
| GET | `/plans/ai/threads?limit=20` | none | The member's threads, newest first, without plans. |
| GET | `/plans/ai/threads/:threadId` | none | Draft, validation, `version`, `allowedDecisions`. |
| POST | `/plans/ai/threads/:threadId/review` | 1 for `revise` only | `{ expectedVersion, decision, feedback? }` |
| POST | `/plans/ai/threads/:threadId/recover` | 1 | `{ expectedVersion? }` |
| DELETE | `/plans/ai/threads/:threadId?expectedVersion=` | none | 204. Erases every checkpoint of the thread. |

Reading, approving, rejecting and deleting never call the model, so they are never blocked by quota or the feature
flag. A member can always finish or erase a draft. Units are refunded when Python reports `dispatched=false`.

| Code | Status | When |
|---|---|---|
| `AI_PLAN_THREAD_NOT_FOUND` | 404 | Unknown, expired, or another member's |
| `VERSION_CONFLICT` | 409 | Stale `expectedVersion`, or the run's lease was taken over |
| `INVALID_STATE_TRANSITION` | 409 | E.g. reviewing an approved thread, recovering one that did not fail |
| `AI_PLAN_THREAD_BUSY` | 409 | A run is in progress |
| `AI_PLAN_THREAD_LIMIT_REACHED` | 409 | Too many open drafts |
| `AI_PLAN_NOT_APPROVABLE` | 409 | The draft failed the safety checks |
| `AI_PLAN_REVISION_LIMIT_REACHED` | 409 | Two revisions already used |
| `AI_PLAN_THREAD_NOT_RECOVERABLE` | 409 | Nothing saved to resume from |
| `SERVICE_UNAVAILABLE` | 503 | Checkpointing off or unreachable, a failed or timed-out run (saved, recoverable), Python down |

Node uses its own wording for every message. Python's text is never forwarded.

### Internal (Python, `/internal/v1/ai/workout-planner/threads/*`, scope `ai:workout:plan`)

`start`, `get`, `list`, `review`, `recover`, `delete`: all `POST`, with the thread id in the body. Fixed paths
keep the per-feature log field and LangSmith root runs exact. Error bodies use the usual
`{"error": {"code", "message", "dispatched"}}` shape plus `currentVersion` on conflicts. The Python codes are
`THREAD_NOT_FOUND`, `THREAD_VERSION_CONFLICT`, `THREAD_BUSY`, `THREAD_STATE_CONFLICT`, `THREAD_LIMIT_REACHED`,
`THREAD_NOT_RECOVERABLE`, `THREAD_LEASE_LOST`, `PLAN_NOT_APPROVABLE`, `REVISION_LIMIT_REACHED`,
`WORKFLOW_RUN_FAILED` (503), `WORKFLOW_TIMEOUT` (504) and `CHECKPOINTER_UNAVAILABLE` (503).

## 10. Configuration

Python AI backend. Every variable is checked at startup: in production a bad value stops the start, and in
development it is logged and checkpointing stays off.

| Variable | Default | Notes |
|---|---|---|
| `AI_CHECKPOINTER_ENABLED` | `false` | Turns the thread routes on. |
| `AI_CHECKPOINT_DATABASE_URL` | – | Required when enabled. The dedicated role ([§11](#11-production-setup)), never Node's `DATABASE_URL`. Production requires `sslmode=require` (or `verify-ca`/`verify-full`). |
| `AI_CHECKPOINT_ENCRYPTION_KEY` | – | Required when enabled. 32 random bytes in base64: `python3 -c "import base64,os; print(base64.b64encode(os.urandom(32)).decode())"`. |
| `AI_CHECKPOINT_ENCRYPTION_PREVIOUS_KEYS` | – | Comma-separated old keys, readable during a rotation. |
| `AI_CHECKPOINT_POOL_MAX_SIZE` | `5` | 1–50. The pool keeps no idle connections (`min_size=0`, idle ones close after 120 s). |
| `AI_CHECKPOINT_THREAD_TTL_HOURS` | `72` | 1–720, refreshed on every transition. |
| `AI_CHECKPOINT_MAX_ACTIVE_THREADS_PER_USER` | `3` | 1–20. |
| `AI_CHECKPOINT_RUN_TIMEOUT_S` | `22` | 1–120. Keep it below Node's `AI_BACKEND_TIMEOUT_MS` (25 s by default) so Python can save and answer first. |
| `AI_CHECKPOINT_LEASE_TTL_S` | `90` | At least the run timeout + 30 s. |
| `AI_CHECKPOINT_SWEEP_INTERVAL_S` | `900` | 10–86400, with ±20 % jitter per instance. |

Node needs no new variable. It uses `AI_BACKEND_URL`, `AI_BACKEND_SERVICE_SECRET` and `AI_BACKEND_TIMEOUT_MS`.

## 11. Production setup

Manual steps, none of them done yet:

1. Apply backend migration `0035` (Node's migration runner, as the schema owner).
2. Create the service role **with SQL**. Roles created in the Neon Console become members of `neon_superuser`;
   the service refuses, in production, a role that is a superuser or can read `public.users`.

   ```sql
   CREATE ROLE onusfit_ai_checkpointer LOGIN PASSWORD '<from a secret manager>';
   GRANT CONNECT ON DATABASE <db> TO onusfit_ai_checkpointer;
   GRANT USAGE ON SCHEMA ai_checkpoints TO onusfit_ai_checkpointer;
   GRANT SELECT, INSERT, UPDATE, DELETE ON
     ai_checkpoints.workflow_threads, ai_checkpoints.checkpoints,
     ai_checkpoints.checkpoint_blobs, ai_checkpoints.checkpoint_writes
     TO onusfit_ai_checkpointer;
   GRANT SELECT ON ai_checkpoints.checkpoint_migrations TO onusfit_ai_checkpointer;
   -- Unqualified LangGraph SQL must resolve to the schema on every server connection:
   ALTER ROLE onusfit_ai_checkpointer SET search_path = ai_checkpoints;
   ```

   No grant on `public` is needed: the `users` foreign key is checked with the table owner's rights. The
   integration test creates exactly this role and verifies that it cannot read `public.users`, create tables or
   change `checkpoint_migrations`.
3. Use the **direct** (non-pooled) connection string with `sslmode=require`. The pool is small, and the saver uses
   pipelined statements. It was not tested behind a transaction-mode pooler.
4. Generate the encryption key, set the variables on the AI service as secrets, then set
   `AI_CHECKPOINTER_ENABLED=true`.
5. Verify: the first thread request logs `checkpoint.ready`. `checkpoint.schema_mismatch`,
   `checkpoint.role_over_privileged` and `checkpoint.unavailable` name the problem.

Rollback: set `AI_CHECKPOINTER_ENABLED=false`. The routes answer 503, and nothing else changes.

## 12. Upgrading langgraph-checkpoint-postgres

The migration mirrors the library's `MIGRATIONS` 0–9 (version 3.2.1). On upgrade:

1. Run `tests/test_checkpoint_postgres_integration.py`. `test_the_migration_matches_the_schema_the_installed_library_creates`
   compares our schema with what the new library's `setup()` creates, and the runtime refuses a version mismatch.
2. If the library added migrations, write a new backend migration with the same DDL. It must not use
   `CONCURRENTLY` inside a transaction (use `-- migrate:no-transaction` if it must). It must also insert the new
   `checkpoint_migrations` row.
3. Deploy the migration before the new library.

## 13. Tests and measurements

| Suite | What it proves |
|---|---|
| `tests/test_checkpointing.py` | Config validation (names, never values), AES-GCM round trip, tamper and unknown-key refusal, key rotation, plaintext refusal, allow-list round trip of every state type, review rules, trace annotations. |
| `tests/test_workout_plan_threads.py` | The real graph and service on the in-memory saver (encrypting serializer): approve, reject, bounded revisions with feedback in the prompt, unsafe drafts not approvable, stale versions, exactly-once concurrent decisions, the open-thread limit under parallel starts, fencing, isolation, crash and timeout recovery without repeated steps, routes and error codes, 503 when off. |
| `tests/test_workout_plan_threads_tracing.py` | LangSmith: the same `thread_id` on every root run and LangGraph run, no member data in the bytes sent. |
| `tests/test_checkpoint_postgres_integration.py` | **Real PostgreSQL** with the real migration and the least-privileged role: schema identical to the library's `setup()`, privilege limits, refusal of an over-privileged role and of a schema mismatch, unreachable database → 503, foreign keys, restart → revise → approve across processes, encryption at rest (canary scan), key rotation, isolation, concurrent decisions and claims, the open-thread limit, crash recovery in a new process, dead-worker takeover, fencing, account deletion and thread deletion cascades, the sweeper, and the real app lifespan from environment variables. |
| `backend/tests/integration/database/ai-workflow-checkpoints-schema.test.ts` | Migration 0035 constraints and cascades. |
| `backend/tests/integration/http/ai-plan-threads.http.test.ts` | Node routes, JWT subject and scope, quota per action, refunds, every error mapping. |

Run the PostgreSQL suite against a throwaway server only. It creates and drops its own database and role:

```bash
AI_CHECKPOINT_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:54329/postgres \
  .venv/bin/python -m pytest tests/test_checkpoint_postgres_integration.py
```

CI runs it against a `postgres:16` service container.

**Measured on a local PostgreSQL 16** (same machine, `fsync=off`, fake model; ad-hoc script, not committed;
30 threads per mode; load average 2–4):

| Step | In-memory saver p50 | PostgreSQL p50 (runs varied) |
|---|---|---|
| start (draft until the pause) | 11 ms | 44–99 ms |
| get | 1.0 ms | 5–9 ms |
| approve | 6.6 ms | 26–57 ms |

One approved thread stores 9 checkpoints, 21 blobs and 45 pending-write rows: about 60 KiB of row data, before
indexes.

Against a remote database the extra time grows with round trips. A start made 18 pool checkouts and an approval 11
(measured with the pool's own counters). Each checkout costs a liveness check plus at least one statement, so at
least about 36 round trips per start. An *estimate*, not a measurement: about 0.2 s per start at a 5 ms round trip,
and about 0.7 s at 20 ms. That is noticeable but smaller than the model call. Neon was **not** measured.

The liveness check (`check_connection`) is kept on purpose: serverless Postgres closes idle connections. Without
it, a dead connection would fail the run, which recovery handles, so it is a latency-for-retries trade-off you can
revisit after measuring on Neon.

## 14. Limitations

- **Mobile is not wired.** The app still uses the one-shot `/plans/ai/generate` preview.
- **Approved plans are not saved as workout plans.** The planner's exercise catalog (`grounding.py`) uses ids that
  do not exist in Node's `exercises` table, so `CreateWorkoutPlanUseCase` would reject them. Fixing the grounding
  is a separate task.
- **Not deployed.** Migration 0035 is applied nowhere outside tests. No role exists yet. Neon was not used.
- **No Node↔Python wire-contract snapshot** for the thread endpoints (the existing planner endpoints have none
  either). Both sides validate the shapes (Pydantic, zod), and the HTTP test pins what Node sends.
- **Dashboards.** Thread runs are logged (`workflow.thread.run`, `checkpoint.*`) and traced. There are no
  dedicated metrics counters.
