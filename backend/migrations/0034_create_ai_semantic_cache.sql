-- Migration 0034: semantic response cache index (AI Engineering Phase 03)
--
-- One row per cached AI answer: the question's embedding plus the metadata needed to decide whether a new question
-- may reuse that answer. Neither the question text nor the answer text is stored here: the answer lives encrypted
-- in Redis (key derived from `id`, same TTL), and the question is kept only as its vector.
--
-- No HNSW/IVFFlat index on purpose: every lookup is restricted to ONE member's exact partition (a handful of rows,
-- capped per member by AI_SEMANTIC_CACHE_MAX_ENTRIES_PER_USER). An approximate index would scan the whole table's
-- graph and then post-filter by member, which loses recall when the filter is that selective. A B-tree on the
-- partition columns followed by an exact distance sort over the few matching rows is both exact and fast.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS ai_semantic_cache_entries (
  id              uuid         PRIMARY KEY,
  -- Deleting a member deletes their cache index rows; their Redis payloads expire with the TTL and are unreachable.
  user_id         uuid         NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  feature         varchar(40)  NOT NULL CHECK (feature IN ('coach_chat', 'coach_chat_stream')),
  -- HMAC of everything that must match exactly (prompt version, generation model, embedding space, the member's
  -- fitness context, memories and guard signature). Keyed with the server secret, so it reveals none of them.
  partition_key   varchar(64)  NOT NULL,
  -- model:taskType:dimensions; vectors from different spaces are never compared.
  embedding_space varchar(160) NOT NULL,
  embedding       vector(768)  NOT NULL,
  created_at      timestamptz  NOT NULL DEFAULT now(),
  expires_at      timestamptz  NOT NULL,
  CONSTRAINT ck_ai_semantic_cache_expiry CHECK (expires_at > created_at)
);

-- Lookup: equality on the scope columns, then an exact cosine-distance sort over the few matching rows.
CREATE INDEX IF NOT EXISTS idx_ai_semantic_cache_scope
  ON ai_semantic_cache_entries (user_id, feature, partition_key, embedding_space, expires_at);

-- Per-member eviction (oldest first beyond the cap).
CREATE INDEX IF NOT EXISTS idx_ai_semantic_cache_user_created
  ON ai_semantic_cache_entries (user_id, created_at DESC);

-- Global pruning of expired rows.
CREATE INDEX IF NOT EXISTS idx_ai_semantic_cache_expires
  ON ai_semantic_cache_entries (expires_at);
