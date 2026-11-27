-- Migration 0036: AI memory embeddings, supersession link and expiry cleanup indexes
-- FitOnus AI Phase 06: Agent Memory (hybrid retrieval, vector deduplication, conflict resolution, expiry)
--
-- 1. coach_memories.embedding: RETRIEVAL_DOCUMENT vector of the memory text (768-d, same model as the knowledge
--    base). NULL until embedded; a text edit clears it and the background worker embeds it again.
--    embedding_space ('model:taskType:dimensions') is stored with it; vectors from different spaces are never compared.
-- 2. coach_memories.supersedes_memory_id: on a pending suggestion, the memory it replaces once approved.
-- 3. Indexes for the background cleanup (expiry, dismissed/superseded retention) and the embedding backfill.
--
-- No ANN (HNSW) index: every lookup is scoped to one member, whose memories are found through
-- idx_coach_memories_user_status and compared exactly. A global approximate index would filter after the search and
-- could miss a member's rows.

CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE coach_memories
  ADD COLUMN IF NOT EXISTS embedding vector(768) NULL,
  ADD COLUMN IF NOT EXISTS embedding_space varchar(160) NULL,
  ADD COLUMN IF NOT EXISTS supersedes_memory_id uuid NULL REFERENCES coach_memories(id) ON DELETE SET NULL;

ALTER TABLE coach_memories DROP CONSTRAINT IF EXISTS coach_memories_embedding_space_check;
ALTER TABLE coach_memories ADD CONSTRAINT coach_memories_embedding_space_check
  CHECK ((embedding IS NULL) = (embedding_space IS NULL));

CREATE INDEX IF NOT EXISTS idx_coach_memories_expires_at
  ON coach_memories (expires_at)
  WHERE expires_at IS NOT NULL AND status IN ('active', 'pending_approval');

CREATE INDEX IF NOT EXISTS idx_coach_memories_retention
  ON coach_memories (status, updated_at)
  WHERE status IN ('dismissed', 'superseded');

CREATE INDEX IF NOT EXISTS idx_coach_memories_missing_embedding
  ON coach_memories (updated_at)
  WHERE embedding IS NULL AND status IN ('active', 'pending_approval');
