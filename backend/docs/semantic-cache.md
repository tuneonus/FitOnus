# Semantic response cache (AI Coach)

An opt-in cache that answers an AI Coach question from an earlier answer **the same member** received for a question
with the **same meaning**, asked with **exactly the same fitness context**, instead of calling Gemini again. Off by
default (`AI_SEMANTIC_CACHE_ENABLED=false`). Code: `src/shared/ai/semantic-cache/` (feature-agnostic) and
`src/modules/coach/{domain/semantic-cache-policy.ts,application/services/coach-semantic-cache.ts}` (coach rules).

## Architecture decision

**Context.** Every coach request sends the member's profile, today's nutrition, goals, memories and conversation
history to Gemini. No AI endpoint in this codebase produces an answer that is independent of the caller, so an
answer is never safe to reuse for a different member.

**Decision.**

| Question | Decision | Why |
| --- | --- | --- |
| Whose answers can be reused? | Only the same member's, partitioned by an exact fingerprint of the context the model saw | A cross-member tier would need a context-free generation path (a prompt without `UserFitnessContext`); that is an API/product change, not a cache. |
| Where is the similarity search? | PostgreSQL + pgvector (`ai_semantic_cache_entries`, migration 0034) | pgvector is already the vector store (knowledge base, migration 0029); the managed Redis (Render Key Value) has no vector search module. |
| Where are answers stored? | Redis (Phase 02 gateway), AES-256-GCM encrypted, one key per entry with its own TTL | Native per-key expiry, sub-millisecond reads, and answer text never lands in the system-of-record database or its backups. |
| Which index? | No HNSW/IVFFlat; B-tree on the scope columns + exact cosine sort | Every lookup filters to one member's partition (a few rows, capped at 200). An approximate index searches the global graph and post-filters, losing recall when the filter is that selective. Exact search over ~200 rows measured p95 2.3 ms locally. |
| Which embedding? | The RETRIEVAL_QUERY vector the RAG step already computes (`KnowledgeService.searchHybridWithEmbedding`) | One embedding call per request instead of two. Embedding is only done separately when RAG did not run. |
| Where does it intercept? | Inside `AiUsageGate.run`, after context assembly, immediately before `generateCoachResponse` / `streamReply` | Authentication, feature flag, burst limiter and daily quota apply to cache hits exactly as to model calls, and the fingerprint covers exactly what the model would see. |

```
POST /coach/chat or /coach/chat/stream        (auth, validation, rate limit: unchanged)
  │
  ▼ AiUsageGate.run (feature flag, burst limit, daily quota)  ── a hit never skips this
  │
  ├─ persist user message (unchanged)
  ├─ message policy (evaluateCoachCacheRequest) ── ineligible → bypass, normal flow
  ├─ context assembly (profile, today, memories, history, RAG)   ← RAG embedding captured
  ├─ history present? → bypass
  │
  ▼ SemanticResponseCache.lookup
  │   partition = HMAC(user, feature, promptVersion, generationModel, embeddingSpace,
  │                    canonical(context, memories, timezone, guard signature))
  │   pgvector: nearest top-K in (user, feature, partition, embeddingSpace), unexpired
  │   similarity ≥ threshold? → Redis GET → decrypt → validate owner/scope/versions/expiry/shape
  │
  ├── HIT  → same response shape (stream: start, delta, complete) → persist → memory job
  └── MISS → Gemini (unchanged) → answer eligible? → Redis SET (PX) → pgvector INSERT
```

## Exact-match vs semantic caching

An **exact-match** cache keys on the request text (or its hash): "How much protein should I eat?" and "How much
protein do I need?" are two different keys, so paraphrases never hit. A **semantic** cache keys on meaning: each
question becomes an embedding (a 768-number vector from `gemini-embedding-001`), and a cached answer is reused when
the new question's vector points in nearly the same direction. It catches paraphrases, at the price of possible false
hits: two questions can be close in embedding space and still need different answers. This implementation is a
hybrid: **semantic** on the question wording, **exact** on everything else (context, memories, versions, guard
signature).

## Cosine similarity

`cos(a, b) = (a · b) / (‖a‖ ‖b‖)`, in [-1, 1]: 1 means the same direction (same meaning), around 0 unrelated.
pgvector's `<=>` operator returns cosine **distance** `1 - cos`; the index query computes
`1 - (embedding <=> $query)`. Magnitude is ignored, which suits embeddings whose length carries no meaning. Vectors are
only compared within one embedding space (`model:taskType:dimensions`); vectors from two models have no meaningful
similarity.

## Threshold selection

Default **0.95** (allowed 0.85 to 0.9999). It was chosen conservatively, **not calibrated on production traffic**:
paraphrases of the same fitness question are typically above 0.9 with Gemini embeddings, but so can be questions
that differ in one decisive word ("protein to lose weight" vs "to gain weight"). A false hit (a confident answer to a
different question, possibly health-related) costs far more than a miss (one ordinary model call).

Mitigations besides the threshold:

- **Guard signature** (`coachQuestionGuardSignature`): numbers, negation, contrastive terms (lose/gain, before/after,
  more/less, morning/night, men/women, vegan/vegetarian, ...) and script/language (English, Tamil, Tanglish) must
  match exactly. "3 sets" vs "5 sets" or "should I" vs "should I not" never share an entry, and an English answer is
  never served for a Tamil question.
- **Top-K validation**: up to `AI_SEMANTIC_CACHE_TOP_K` candidates above the threshold are tried best-first; each must
  pass full payload validation.

**How to tune:** `semanticCache.similarity.bestCandidateHistogram` (in `defaultAiMetrics`) counts the best candidate's
similarity for every lookup. Before lowering the threshold, label a sample of real question pairs from each bucket as
"same answer is correct" or not, and only lower it to a bucket where false hits are negligible. Run with
`AI_SEMANTIC_CACHE_ROLLOUT_PERCENT` small while doing so.

## What is cached (eligibility)

Only plain, read-only coach answers. Everything else goes to the model every time.

| Stage | Rule (bypass/skip reason) |
| --- | --- |
| Message | 12-500 characters (`message_length`); not a greeting or a personal metric lookup (`intent_not_cacheable`) |
| Message | no pain or injury (`injury_or_pain`), no medical/clinical topic: medication, pregnancy, diabetes, blood pressure, eating disorders, self-harm, dosage, ... (`sensitive_health`) |
| Message | no e-mail, phone number or self-identifying details (`personal_data`) |
| Message | not an assessment of the member's own record: "am I...", "my progress", "I ate..." (`personal_assessment`) |
| Message | not time-dependent: today, tonight, now, recently, innaiku, இன்று, ... (`time_sensitive`) |
| Context | no conversation history in the request (`has_history`): follow-ups only mean something with earlier turns |
| Answer | no tool calls (`tool_calls`), no blocks (`blocks`), no medical note (`medical_note`), non-empty |
| Answer | produced by the primary model, not the fallback (`fallback_model`), with provider usage reported (`incomplete`) |
| Answer (stream) | stream mode `direct` (`not_direct_mode`), no tool-calling status events (`tool_activity`) |
| Answer | at most `AI_SEMANTIC_CACHE_MAX_RESPONSE_BYTES` (`too_large`) |

Fresh database state is guaranteed by the context fingerprint: logging a meal, water, a workout, a weight, changing a
goal or a memory changes the fingerprint, so older answers stop matching immediately.

## Security

- **Member isolation, three layers:** the SQL filters `user_id`; the partition key HMAC includes the user id; the
  decrypted payload carries its owner and is rejected unless it equals the caller (`owner_mismatch`, tested by copying
  one member's payload over another's key).
- **Authorization and safety on hits:** the lookup runs inside `AiUsageGate.run`, after authentication and request
  validation. A disabled feature, a burst limit or an exhausted quota refuses a would-be hit exactly like a model call.
  Sensitive questions never reach the cache (see eligibility). Cached text is re-redacted with
  `redactUnsafeStreamText` on the way out.
- **Data minimisation:** PostgreSQL stores only the vector, scope metadata and timestamps (no question or answer text;
  tested). Redis stores the answer encrypted (AES-256-GCM, HKDF sub-key of `HMAC_SECRET`, domain `semantic-cache:v1`),
  under `scache:entry:<HMAC(entry id)>`. The partition key is an HMAC, so it reveals nothing about the context.
- **Integrity:** GCM authentication rejects any payload edited in Redis (`payload_unreadable`); the payload's id, scope,
  versions and expiry must agree with the index row. Rejected entries are deleted.
- **Logs** (`ai.semantic_cache`) hold feature, outcome, reason, similarity, durations and estimates only: never the
  question, answer, user id, partition key or entry id (tested).
- **Quota semantics are unchanged:** a hit still consumes one `coach_chat` unit (it is still one coach message). Making
  hits free is a product decision; it would need the gate to release the reserved unit after a hit.

## Invalidation

| Trigger | Effect |
| --- | --- |
| TTL (`AI_SEMANTIC_CACHE_TTL_SECONDS`, default 1 h) | Redis key expires (PX); index row filtered by `expires_at > now()` and pruned on later stores |
| Member data changes | Different context fingerprint: old entries never match again |
| `AI_SEMANTIC_CACHE_PROMPT_VERSION` bump | Different partition: every older entry stops matching at once |
| Admin console changes the coach model | Different partition (generation model is part of it) |
| Python embedding model changes | Lookups bypass (`embedding_model_mismatch`) until `AI_SEMANTIC_CACHE_EMBEDDING_MODEL` is updated; vectors from two models are never compared |
| Knowledge base ingest/reindex/status/metadata/delete | `KnowledgeService.onCorpusChanged` drops every coach entry (`invalidateFeatures`) |
| Member deletes a memory, clears memories, or turns memory off | `ManageMemoriesUseCase` erases that member's entries and payloads |
| Member account deleted | `ON DELETE CASCADE` removes index rows; payloads become unreachable and expire within the TTL |
| Stale/tampered entry found during lookup | Deleted (index row and payload) |
| Operator, all at once | `DELETE FROM ai_semantic_cache_entries;` (payloads become unreachable and expire), or bump the prompt version |

## Failure handling

Everything is fail-open and never turns a failure into a hit.

| Failure | Result |
| --- | --- |
| Redis not ready | Lookup bypassed (`redis_unavailable`, counted as a Redis fallback for component `semantic_cache`); store skipped |
| Redis error mid-lookup | Miss (`lookup_error`), model answers |
| PostgreSQL/pgvector error | Miss (`lookup_error`); store writes nothing (an already-written payload is deleted) |
| 5 consecutive lookup failures/timeouts | Circuit opens for 30 s (`circuit_open`): no lookups, no added latency |
| Lookup slower than `AI_SEMANTIC_CACHE_LOOKUP_TIMEOUT_MS` | Miss (`lookup_timeout`); the late result is ignored |
| Embedding failed in RAG | Bypass (`embedding_unavailable`); the cache does not embed a second time on the request path |
| Payload missing, unreadable, foreign, expired, wrong version, invalid shape | Candidate rejected and deleted; next candidate tried |
| Store fails | Answer already returned; nothing cached |

Store order is Redis first, index second, so a reader can never see an index row before its payload exists.

## Observability

`defaultAiMetrics.getSnapshot().semanticCache` (process memory, resets on restart, same model as the Phase 01 metrics):
lookups, hits, misses, hit rate (per feature), bypasses/misses/rejections/store skips by reason, errors by stage,
invalidations, hit similarity (average, minimum), best-candidate similarity histogram, latency (lookup, embedding,
vector search, Redis read/write, store: p50/p95/p99), and savings. Redis operations are labelled
`semantic_cache.get|set|delete` in the Redis metrics.

## Cost

- **Actual:** the provider usage ledger (`gemini_usage_events`) is unchanged and records only calls that happened;
  a hit adds no row. That is the billing-relevant truth.
- **Estimated savings** (`savings`, `basis: estimated_from_original_generation_usage`,
  `actualProviderBilling: not_available`): each hit is assumed to have avoided a call costing what the original
  generation cost (its provider-reported tokens), priced with the admin pricing table. The avoided call never
  happened, so its exact usage is unknowable.
- **Overhead:** reusing the RAG embedding means eligible requests normally add **no** embedding call; calls made only
  for the cache are counted (`cacheOnlyEmbeddingCalls`, `cacheOnlyEmbeddingInputTokens`). Every eligible miss adds one
  lookup and one store (latency below).

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `AI_SEMANTIC_CACHE_ENABLED` | `false` | Master switch. `true` requires `REDIS_URL` (config error otherwise). |
| `AI_SEMANTIC_CACHE_SIMILARITY_THRESHOLD` | `0.95` | Minimum cosine similarity (0.85 to 0.9999). |
| `AI_SEMANTIC_CACHE_TOP_K` | `3` | Candidates examined per lookup (1 to 10). |
| `AI_SEMANTIC_CACHE_TTL_SECONDS` | `3600` | Entry lifetime (60 to 86400). |
| `AI_SEMANTIC_CACHE_MAX_RESPONSE_BYTES` | `16384` | Larger answers are not cached. |
| `AI_SEMANTIC_CACHE_MAX_ENTRIES_PER_USER` | `200` | Oldest entries beyond this are evicted on store. |
| `AI_SEMANTIC_CACHE_EMBEDDING_MODEL` | `gemini-embedding-001` | Model the AI backend must report; otherwise bypass. |
| `AI_SEMANTIC_CACHE_PROMPT_VERSION` | `coach-v1` | Bump when the coach prompt or answer format changes. |
| `AI_SEMANTIC_CACHE_ROLLOUT_PERCENT` | `100` | Share of members (stable per member, HMAC bucket). |
| `AI_SEMANTIC_CACHE_LOOKUP_TIMEOUT_MS` | `250` | Budget for vector search + Redis read. |

## Performance benchmarks

Reproduce: `node --import tsx scripts/benchmarks/semantic-cache-benchmark.ts --admin-url=<local postgres> --redis-url=<local redis>`
(local hosts only; it creates and drops its own `bench_*` database). Fixed seed 2026: 10 members x 5 question
families; each family is 1 original (miss), 3 paraphrases at cosine 0.955-0.99 (hits) and 1 near-miss at 0.90
(miss): 250 requests, 150 expected hits, **0 unexpected outcomes** in every run.

Measured 2026-11-26 on a developer laptop: PostgreSQL 16.15 + pgvector 0.6.0 and Redis 7.0.15 on loopback, PostgreSQL
with `fsync=off`, Node 24.22. Three runs, p50 / p95 / p99 in ms (range across runs):

| Path | p50 | p95 | p99 |
| --- | --- | --- | --- |
| B. Cache hit (vector search + Redis read + decrypt + validate) | 1.61-1.74 | 2.01-2.36 | 2.45-2.83 |
| C. Cache miss overhead (lookup + Redis write + index insert), excluding generation | 3.55-3.85 | 4.38-5.12 | 4.78-7.16 |
| Vector search (exact, member partition of 5-10 rows) | 1.11-1.20 | 1.42-1.66 | 1.65-1.91 |
| Redis read | 0.31-0.34 | 0.41-0.48 | 0.53-0.59 |
| Redis write | 0.31-0.34 | 0.47-0.50 | 0.52-0.65 |
| Index insert (near-duplicate check + eviction, one transaction) | 1.91-2.04 | 2.33-2.82 | 2.71-3.92 |

Worst-case partition (1 member, 200 entries = the per-member cap, 500 requests): hit 2.27 / 2.92 / 3.24, vector
search 1.81 / 2.32 / 2.70, miss overhead 4.70 / 5.81 / 6.70.

**Not measured** (no live AI backend or Gemini key was used): A. a normal Gemini request, embedding latency, the hit
path's end-to-end saving, and real token/cost savings. Run the benchmark with
`--live --confirm-live --ai-url=<python ai backend>` (calls Gemini, billed; capped by `--max-gemini-calls`) to measure
A, B and C end to end. Local numbers exclude network round trips to a managed PostgreSQL (Neon) and Redis (Render
Key Value), which add per-operation latency in production, and `fsync=off` makes local writes faster than production.

## Testing

- Unit: `tests/unit/ai/semantic-cache/` (orchestrator: similarity, threshold, hit/miss, TTL, invalidation, isolation,
  tampering, Redis/pgvector failure, circuit breaker, timeout, concurrency, cap), `tests/unit/coach/semantic-cache-policy.test.ts`
  (eligibility incl. sensitive bypass, guard signature, fingerprint), `tests/unit/coach/coach-semantic-cache.test.ts`
  (both use cases, gate on hits, memory erasure, knowledge invalidation).
- Integration (real PostgreSQL + pgvector): `tests/integration/repositories/pg-semantic-cache-index.test.ts`,
  `tests/integration/http/coach-semantic-cache.http.test.ts` (HTTP end to end, quota, ledger, no text stored).
- Real Redis: `tests/integration/redis/semantic-cache-redis.test.ts` runs when `REDIS_TEST_URL` points at a local
  server (skipped otherwise); the HTTP test also uses it when set.

```
TEST_DATABASE_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres REDIS_TEST_URL=redis://127.0.0.1:6379 npm run test:int
```

The PostgreSQL server must have the `vector` extension available (CI uses `pgvector/pgvector:pg17`).

## Deployment

1. Apply migration 0034 (needs the `vector` extension, already required by 0029).
2. Configure `REDIS_URL` (see [redis.md](redis.md)); the same `HMAC_SECRET` on every instance (keys and encryption
   derive from it; rotating it makes existing entries unreadable, which is a safe miss).
3. Set `AI_SEMANTIC_CACHE_ENABLED=true` with `AI_SEMANTIC_CACHE_ROLLOUT_PERCENT` low (e.g. 10), watch
   `semanticCache` hit rate, best-candidate histogram, rejections and member feedback, then widen.
4. Bump `AI_SEMANTIC_CACHE_PROMPT_VERSION` in the same release as any coach prompt change in `ai-backend/`.

## Limitations

- Per-member only: expected hit rates are modest (a member re-asking an equivalent question while their context is
  unchanged). No production hit rate has been measured.
- The threshold and guard vocabulary are heuristics, not calibrated on labelled production data.
- Eligibility patterns cover English, Tamil script and common Tanglish; other phrasing of sensitive topics can slip
  through the message policy (the answer-side checks and the model's own guardrails still apply to the original
  generation).
- Two truly concurrent identical misses can both insert (near-duplicate check is not a lock): one redundant row.
- A disliked answer is not automatically evicted (no link from message feedback to cache entries yet).
- Payloads of a deleted account or a dropped tier stay in Redis (encrypted, unreachable) until their TTL.
- Metrics are process-local and reset on restart, like the other Phase 01 registries.
