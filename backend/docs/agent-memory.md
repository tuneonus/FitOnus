# AI Coach agent memory

Long-term memory for the AI Coach: facts a member wants the coach to remember (goals, preferences, injuries).
Code lives in `src/modules/coach`. Rules are in `domain/memory-lifecycle.ts` and `domain/memory-sensitivity.ts`.
Background work runs in `application/services/memory-extraction-worker.ts`. SQL lives in
`infrastructure/pg-memory-repository.ts`. Schema: migrations `0013`, `0033`, `0036`.

## Memory kinds

| Kind | Where | Lifetime |
| --- | --- | --- |
| Short-term (dialogue) | `coach_messages`, budgeted to 10 turns / 650 tokens per request | The conversation |
| Long-term (facts) | `coach_memories`, one atomic fact per row | Until deleted, expired or superseded (below) |
| Workflow state | LangGraph checkpoints, schema `ai_checkpoints` (Phase 05, Python) | The workflow thread |

Checkpoints hold one workflow run's graph state. Facts that should outlive a thread belong in `coach_memories`, and
they reach every request through context assembly. Nothing copies data between the two stores.

## Consent and approval

- AI memory is strictly opt-in: `user_settings.ai_memory_enabled = true` and a non-null `ai_memory_consented_at`.
  Without consent, no memory reaches a prompt, nothing is extracted, and nothing is embedded.
- Turning memory off or clearing it cancels pending extraction jobs and erases cached coach answers.
- Extracted facts are only ever stored as `pending_approval`. Sensitive health content (English, Tamil and Tanglish
  detectors) is never stored automatically.
- **Edits are re-checked.** An edit that adds health content marks the memory `sensitive`. If the memory was
  active, it goes back to `pending_approval` until the member approves it again. An edit never removes the
  sensitive flag. Only active memories and pending suggestions can be edited.

## Lifecycle

```
extracted ─► pending_approval ──approve──► active ──expires──► (deleted)
                  │   │                       │
                  │   └─dismiss─► dismissed ──90 days──► (deleted)
                  └─expires (30 days)─► (deleted)
active ──a newer fact is approved──► superseded ──90 days──► (deleted)
```

| Policy | Value | Constant |
| --- | --- | --- |
| Unanswered suggestion | Deleted after 30 days | `PENDING_SUGGESTION_TTL_DAYS` |
| Approved extracted memory, `progress` | Expires 180 days after approval | `EXTRACTED_MEMORY_TTL_DAYS` |
| Approved extracted memory, `conversations` | Expires 90 days after approval | `EXTRACTED_MEMORY_TTL_DAYS` |
| Other categories, and all manual memories | Never expire | — |
| Dismissed suggestion | Kept 90 days to block re-suggesting it, then deleted | `DISMISSED_RETENTION_DAYS` |
| Superseded memory | Kept 90 days for provenance, then deleted | `SUPERSEDED_RETENTION_DAYS` |

Every read filters out expired rows, so deletion timing only affects storage, not prompts.

## Conflict resolution (supersession)

The extractor may return `supersedesQuote` for a fact that changes an earlier one (for example "eats eggs now" vs
"vegan"). The worker resolves the quote against the member's memories (exact match, then containment, then at least
60% shared words; the same category wins ties).

- **Target is active:** the new suggestion stores `supersedes_memory_id`. The old memory stays in use until the
  member approves the new one. Approval then activates the new fact and marks the old one `superseded`
  (`superseded_by_id`) in one transaction. Dismissing the suggestion leaves the old memory unchanged.
- **Target is a pending suggestion:** it is replaced at once (status `superseded`), because the member never
  approved it.
- A quote that matches nothing is ignored. A candidate that only restates its target is dropped. Links never cross
  members: the insert keeps `supersedes_memory_id` only if the row belongs to the same member.

## Deduplication

A candidate is dropped when it duplicates any unexpired active memory, any pending suggestion, any suggestion
dismissed in the last 90 days, or another candidate in the same batch. The memory being superseded is excluded.

1. **Lexical:** containment, or at least 60% shared significant words (`isLexicalDuplicate`).
2. **Vector:** cosine similarity ≥ 0.92 to a stored memory embedding (`findSimilarMemories`, exact per-member
   scan), or to an earlier candidate in the batch.

The extractor also receives up to 50 existing memories (its contract limit), so it can skip known facts and quote
what a new fact replaces.

## Embeddings and hybrid retrieval

- Memories are embedded as `RETRIEVAL_DOCUMENT`, 768-d, through `PythonAiClient.embed` (`PythonMemoryEmbedder`).
  This is the same model and dimension as knowledge chunks. `embedding_space` (`model:taskType:dimensions`) is
  stored with every vector.
- Extracted suggestions are embedded at creation. Manual creates, edits and older rows are embedded by the worker's
  backfill. An edit that changes the text clears the embedding.
- At chat time, when RAG will run, the context assembler embeds the message once (`RETRIEVAL_QUERY`) and passes the
  same vector to memory ranking and to `searchHybridWithEmbedding`. This adds no embedding call. Metric lookups
  skip RAG and rank memories by keywords only.
- Ranking: intent boosts, plus 2 points per shared keyword, plus `similarity × 8` when similarity ≥ 0.6, over the
  member's 100 most recent active memories. Then at most 5 memories / 300 tokens are kept. On movement questions,
  injury and medical memories always rank first, whatever the scores.
- Vectors are compared only within the same model and dimension. A query from another model falls back to keyword
  ranking.
- Every embedding step fails open. If embedding fails, extraction uses lexical dedup only, and chat ranks memories
  by keywords, as before Phase 06.
- There is no HNSW index on memories. Lookups are filtered to one member first, and an approximate global index
  would filter after the search.

## Background maintenance

The extraction worker (`server.ts` starts it) runs a maintenance pass after a drain, at most once every 10 minutes
per API instance. Each step is independent and fails open, and logs never contain memory text.

1. `purgeExpiredMemories`: bounded delete (500 rows, `FOR UPDATE SKIP LOCKED`, safe with several instances). It
   reports members who lost an active memory, and their cached coach answers are erased (`invalidateUser`).
2. `pruneOldJobs`: deletes completed and cancelled extraction jobs older than 7 days.
3. Embedding backfill: up to 20 memories of consenting members, one embed call per member. The write is skipped if
   the text changed in the meantime.

## Tests

- Unit: `tests/unit/coach/memory-extraction-worker.test.ts`, `coach-memory.test.ts`, `context-assembler.test.ts`,
  `python-memory-embedder.test.ts` and `sensitive-memory-safety.test.ts`.
- SQL against real PostgreSQL + pgvector: `tests/integration/repositories/pg-memory-repository.test.ts`.
- Offline eval: `ai-backend/tests/evals/datasets/memory_benchmark.json` (`dedup` and `supersede` tags) with
  `evaluators/memory.py`, which reproduces the Node dedup and supersede rules.
