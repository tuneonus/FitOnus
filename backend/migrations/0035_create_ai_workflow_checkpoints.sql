-- Migration 0035: durable LangGraph workflow threads (AI Engineering Phase 05)
--
-- The Python AI backend checkpoints human-in-the-loop workflows (first: workout plan drafts that wait for the
-- member's approval) with langgraph-checkpoint-postgres. This migration is the ONLY place that schema is created:
-- the Python service never runs LangGraph's `setup()` or any other DDL. It verifies at runtime that
-- `checkpoint_migrations` holds exactly the version its library expects, so upgrading
-- langgraph-checkpoint-postgres past a schema change needs a new migration here first.
--
-- Everything lives in its own schema so the Python service can use a dedicated role that can only read and write
-- these tables (see ai-backend/docs/checkpointing.md for the GRANT statements; roles are not created here).
--
-- Ownership and erasure:
--   workflow_threads.user_id -> users(id) ON DELETE CASCADE
--   checkpoints / checkpoint_blobs / checkpoint_writes .thread_id -> workflow_threads(thread_id) ON DELETE CASCADE
-- so deleting a member account, a thread, or an expired thread removes every checkpoint row of it in the same
-- transaction, and no checkpoint can be written for a thread that was not registered for a member first.
--
-- Checkpoint payloads are encrypted by the Python service (AES-256-GCM) before they are written. Top-level
-- primitive state values (ids, counters, status words) are stored unencrypted in `checkpoints.checkpoint` by
-- LangGraph's design; the workflow keeps member-written text out of them.

CREATE SCHEMA IF NOT EXISTS ai_checkpoints;

-- One row per durable workflow thread: identity, owner, lifecycle, optimistic-concurrency version and run lease.
CREATE TABLE ai_checkpoints.workflow_threads (
  -- Server-generated UUIDv4 in canonical lowercase form (text, because LangGraph's thread_id columns are text).
  thread_id        text         PRIMARY KEY
                   CONSTRAINT ck_workflow_threads_id
                   CHECK (thread_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  user_id          uuid         NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  workflow         varchar(40)  NOT NULL CONSTRAINT ck_workflow_threads_workflow CHECK (workflow IN ('workout_plan')),
  status           varchar(24)  NOT NULL
                   CONSTRAINT ck_workflow_threads_status
                   CHECK (status IN ('running', 'awaiting_review', 'approved', 'rejected', 'failed')),
  -- Incremented on every transition; clients send the version they saw (stale decisions are refused).
  version          integer      NOT NULL DEFAULT 1 CONSTRAINT ck_workflow_threads_version CHECK (version >= 1),
  -- The run lease: only the worker holding lease_id may write the run's outcome back (fencing).
  lease_id         uuid,
  lease_expires_at timestamptz,
  revision_count   integer      NOT NULL DEFAULT 0 CONSTRAINT ck_workflow_threads_revisions CHECK (revision_count >= 0),
  -- Machine code of the last failed run (e.g. WORKFLOW_TIMEOUT); never free text.
  error_code       varchar(64),
  created_at       timestamptz  NOT NULL DEFAULT now(),
  updated_at       timestamptz  NOT NULL DEFAULT now(),
  -- Inactive threads are deleted by the AI service's sweeper after this instant (refreshed on every transition).
  expires_at       timestamptz  NOT NULL,
  -- A running thread always holds a lease (possibly expired after a crash); no other status ever does.
  CONSTRAINT ck_workflow_threads_lease CHECK (
    (status = 'running') = (lease_id IS NOT NULL)
    AND (lease_id IS NULL) = (lease_expires_at IS NULL)
  )
);

-- A member's threads, newest first; also counts their open threads for the per-member limit.
CREATE INDEX idx_workflow_threads_user ON ai_checkpoints.workflow_threads (user_id, workflow, created_at DESC);
-- The expiry sweep.
CREATE INDEX idx_workflow_threads_expires ON ai_checkpoints.workflow_threads (expires_at);

-- LangGraph's checkpoint tables, exactly as langgraph-checkpoint-postgres 3.2.x creates them after its
-- migrations 0-9 (MIGRATIONS in langgraph/checkpoint/postgres/base.py). The indexes are created without
-- CONCURRENTLY because the tables are new and empty. ai-backend/tests/test_checkpoint_postgres_integration.py
-- compares this schema with what the installed library's own `setup()` produces and fails on any drift.
CREATE TABLE ai_checkpoints.checkpoint_migrations (
  v integer PRIMARY KEY
);

CREATE TABLE ai_checkpoints.checkpoints (
  thread_id            text  NOT NULL,
  checkpoint_ns        text  NOT NULL DEFAULT '',
  checkpoint_id        text  NOT NULL,
  parent_checkpoint_id text,
  type                 text,
  checkpoint           jsonb NOT NULL,
  metadata             jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
);

CREATE TABLE ai_checkpoints.checkpoint_blobs (
  thread_id     text  NOT NULL,
  checkpoint_ns text  NOT NULL DEFAULT '',
  channel       text  NOT NULL,
  version       text  NOT NULL,
  type          text  NOT NULL,
  blob          bytea,
  PRIMARY KEY (thread_id, checkpoint_ns, channel, version)
);

CREATE TABLE ai_checkpoints.checkpoint_writes (
  thread_id     text    NOT NULL,
  checkpoint_ns text    NOT NULL DEFAULT '',
  checkpoint_id text    NOT NULL,
  task_id       text    NOT NULL,
  idx           integer NOT NULL,
  channel       text    NOT NULL,
  type          text,
  blob          bytea   NOT NULL,
  task_path     text    NOT NULL DEFAULT '',
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
);

CREATE INDEX checkpoints_thread_id_idx ON ai_checkpoints.checkpoints (thread_id);
CREATE INDEX checkpoint_blobs_thread_id_idx ON ai_checkpoints.checkpoint_blobs (thread_id);
CREATE INDEX checkpoint_writes_thread_id_idx ON ai_checkpoints.checkpoint_writes (thread_id);

-- Record LangGraph schema versions 0-9 as applied, so the library considers its schema current.
INSERT INTO ai_checkpoints.checkpoint_migrations (v) SELECT generate_series(0, 9);

-- Our additions to LangGraph's tables: every checkpoint row belongs to a registered thread, and goes with it.
ALTER TABLE ai_checkpoints.checkpoints
  ADD CONSTRAINT fk_checkpoints_thread
  FOREIGN KEY (thread_id) REFERENCES ai_checkpoints.workflow_threads (thread_id) ON DELETE CASCADE;
ALTER TABLE ai_checkpoints.checkpoint_blobs
  ADD CONSTRAINT fk_checkpoint_blobs_thread
  FOREIGN KEY (thread_id) REFERENCES ai_checkpoints.workflow_threads (thread_id) ON DELETE CASCADE;
ALTER TABLE ai_checkpoints.checkpoint_writes
  ADD CONSTRAINT fk_checkpoint_writes_thread
  FOREIGN KEY (thread_id) REFERENCES ai_checkpoints.workflow_threads (thread_id) ON DELETE CASCADE;
