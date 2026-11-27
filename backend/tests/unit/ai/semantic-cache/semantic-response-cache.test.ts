import { beforeEach, describe, expect, it } from 'vitest';
import { RedisKeyspace } from '../../../../src/shared/redis/redis-keyspace.js';
import { RedisMetricsRegistry } from '../../../../src/shared/redis/redis-metrics.js';
import { HmacKeyedHasher } from '../../../../src/shared/security/hmac-keyed-hasher.js';
import {
  DISABLED_SEMANTIC_CACHE,
  type SemanticCacheConfig,
} from '../../../../src/shared/ai/semantic-cache/semantic-cache-config.js';
import { SemanticCacheMetrics } from '../../../../src/shared/ai/semantic-cache/semantic-cache-metrics.js';
import {
  RedisSemanticCacheStore,
  SemanticCacheCipher,
  type SemanticCachePayload,
} from '../../../../src/shared/ai/semantic-cache/redis-semantic-cache-store.js';
import { SemanticResponseCache } from '../../../../src/shared/ai/semantic-cache/semantic-response-cache.js';
import type {
  CachedGenerationUsage,
  SemanticCacheRequest,
  SemanticCacheStoreTicket,
} from '../../../../src/shared/ai/semantic-cache/semantic-cache.types.js';
import { createCapturingLogger } from '../../../helpers/capture-logger.js';
import { FakeRedisGateway } from '../../../helpers/fake-redis-gateway.js';
import {
  InMemorySemanticCacheIndex,
  queryEmbedding,
  unitVector,
  vectorWithSimilarity,
} from '../../../helpers/semantic-cache-fakes.js';

const SECRET = 'test-hmac-secret-that-is-at-least-32-characters-long';
const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const MODEL = 'gemini-3.5-flash-lite';
const ENABLED: SemanticCacheConfig = { ...DISABLED_SEMANTIC_CACHE, enabled: true };
const USAGE: CachedGenerationUsage = {
  model: MODEL,
  inputTokens: 1_200,
  outputTokens: 300,
  cachedTokens: 0,
  thinkingTokens: 50,
};

interface Answer {
  text: string;
}
const parseAnswer = (value: unknown): Answer | null =>
  value && typeof (value as Answer).text === 'string' ? (value as Answer) : null;

function setup(config: Partial<SemanticCacheConfig> = {}) {
  const redis = new FakeRedisGateway();
  const index = new InMemorySemanticCacheIndex();
  index.clock = redis.clock;
  const hasher = new HmacKeyedHasher(SECRET);
  const keyspace = new RedisKeyspace('onusfit:test', hasher);
  const metrics = new SemanticCacheMetrics();
  const redisMetrics = new RedisMetricsRegistry();
  const capture = createCapturingLogger();
  let ids = 0;
  const cache = new SemanticResponseCache({
    config: { ...ENABLED, ...config },
    index,
    payloads: new RedisSemanticCacheStore(redis, keyspace),
    cipher: new SemanticCacheCipher(SECRET),
    hasher,
    estimateCostUsd: (_model, input, output) => (input * 0.1 + output * 0.4) / 1_000_000,
    logger: capture.logger,
    metrics,
    redisMetrics,
    now: () => redis.clock,
    newId: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
  });
  const advance = (ms: number) => {
    redis.advance(ms);
    index.advance(ms);
  };
  return { cache, redis, index, metrics, redisMetrics, capture, keyspace, advance };
}

const BASE = unitVector(1);
const request = (overrides: Partial<SemanticCacheRequest> = {}): SemanticCacheRequest => ({
  userId: ALICE,
  feature: 'coach_chat',
  generationModel: MODEL,
  exactMatchMaterial: '{"context":"same"}',
  embedding: queryEmbedding(BASE),
  embeddingComputedForCache: false,
  ...overrides,
});

/** Looks up (expecting a miss), stores `text` under the returned ticket, and returns the ticket. */
async function seed(
  cache: SemanticResponseCache,
  text: string,
  overrides: Partial<SemanticCacheRequest> = {},
): Promise<SemanticCacheStoreTicket> {
  const result = await cache.lookup(request(overrides), parseAnswer);
  if (result.kind !== 'miss') throw new Error(`expected a miss, got ${result.kind}`);
  const stored = await cache.store(result.ticket, { text }, USAGE);
  expect(stored).toEqual({ stored: true });
  return result.ticket;
}

describe('SemanticResponseCache', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  describe('similarity matching', () => {
    it('1. serves an exact semantic match (same vector)', async () => {
      await seed(s.cache, 'Aim for 1.6 g of protein per kg.');
      const result = await s.cache.lookup(request(), parseAnswer);
      expect(result.kind).toBe('hit');
      if (result.kind !== 'hit') return;
      expect(result.value).toEqual({ text: 'Aim for 1.6 g of protein per kg.' });
      expect(result.similarity).toBeCloseTo(1, 6);
      expect(result.usage).toEqual(USAGE);
    });

    it('2. serves a similar-meaning question above the threshold (cosine 0.97)', async () => {
      await seed(s.cache, 'cached answer');
      const similar = vectorWithSimilarity(BASE, 0.97, 7);
      const result = await s.cache.lookup(request({ embedding: queryEmbedding(similar) }), parseAnswer);
      expect(result.kind).toBe('hit');
      if (result.kind === 'hit') expect(result.similarity).toBeCloseTo(0.97, 4);
    });

    it('3. rejects a different-meaning question (cosine 0.62) as a miss', async () => {
      await seed(s.cache, 'cached answer');
      const different = vectorWithSimilarity(BASE, 0.62, 8);
      const result = await s.cache.lookup(request({ embedding: queryEmbedding(different) }), parseAnswer);
      expect(result).toMatchObject({ kind: 'miss', reason: 'below_threshold' });
      if (result.kind === 'miss') expect(result.bestSimilarity).toBeCloseTo(0.62, 4);
    });

    it('4. applies the threshold inclusively and is configurable', async () => {
      const strict = setup({ similarityThreshold: 0.98 });
      await seed(strict.cache, 'cached answer');
      const justBelow = queryEmbedding(vectorWithSimilarity(BASE, 0.975, 9));
      const justAbove = queryEmbedding(vectorWithSimilarity(BASE, 0.985, 10));
      expect((await strict.cache.lookup(request({ embedding: justBelow }), parseAnswer)).kind).toBe('miss');
      expect((await strict.cache.lookup(request({ embedding: justAbove }), parseAnswer)).kind).toBe('hit');

      // The same 0.975 question is a hit under the default 0.95 threshold.
      await seed(s.cache, 'cached answer');
      expect((await s.cache.lookup(request({ embedding: justBelow }), parseAnswer)).kind).toBe('hit');
    });

    it('serves the most similar of the top-K candidates', async () => {
      const far = await seed(s.cache, 'far', {
        embedding: queryEmbedding(vectorWithSimilarity(BASE, 0.96, 11)),
      });
      // Stored straight from a ticket: a lookup for it would (correctly) hit 'far' first.
      await s.cache.store({ ...far, vector: vectorWithSimilarity(BASE, 0.99, 12) }, { text: 'near' }, USAGE);
      const result = await s.cache.lookup(request(), parseAnswer);
      expect(result.kind === 'hit' && result.value.text).toBe('near');
    });

    it('never compares across exact-match partitions (different fitness context)', async () => {
      await seed(s.cache, 'answer for context A', { exactMatchMaterial: '{"context":"A"}' });
      const result = await s.cache.lookup(request({ exactMatchMaterial: '{"context":"B"}' }), parseAnswer);
      expect(result).toMatchObject({ kind: 'miss', reason: 'no_candidates' });
    });
  });

  describe('hit / miss', () => {
    it('5. a hit returns the stored answer and records an avoided Gemini call with ESTIMATED savings', async () => {
      await seed(s.cache, 'cached');
      await s.cache.lookup(request(), parseAnswer);
      const snap = s.metrics.getSnapshot();
      expect(snap).toMatchObject({ lookups: 2, hits: 1, misses: 1, stores: 1, hitRate: 0.5 });
      expect(snap.savings).toMatchObject({
        basis: 'estimated_from_original_generation_usage',
        actualProviderBilling: 'not_available',
        geminiCallsAvoided: 1,
        hitsWithUsageData: 1,
        estimatedInputTokensSaved: 1_200,
        estimatedOutputTokensSaved: 300,
        estimatedThinkingTokensSaved: 50,
      });
      expect(snap.savings.estimatedCostUsdSaved).toBeCloseTo((1_200 * 0.1 + 300 * 0.4) / 1_000_000, 9);
      const hit = s.capture.events('ai.semantic_cache').find((e) => e.outcome === 'hit');
      expect(hit).toMatchObject({ feature: 'coach_chat', estimatedTokensSaved: 1_550 });
      expect(hit?.savingsBasis).toBe('estimated_from_original_generation_usage');
    });

    it('6. a miss returns a ticket and storing it makes the next lookup a hit', async () => {
      const first = await s.cache.lookup(request(), parseAnswer);
      expect(first).toMatchObject({ kind: 'miss', reason: 'no_candidates', bestSimilarity: null });
      if (first.kind !== 'miss') return;
      expect(await s.cache.store(first.ticket, { text: 'fresh' }, USAGE)).toEqual({ stored: true });
      expect((await s.cache.lookup(request(), parseAnswer)).kind).toBe('hit');
    });

    it('bypasses entirely when disabled or outside the rollout', async () => {
      const off = setup({ enabled: false });
      expect(await off.cache.lookup(request(), parseAnswer)).toEqual({ kind: 'bypass', reason: 'disabled' });
      expect(off.index.searches).toBe(0);

      const none = setup({ rolloutPercent: 0 });
      expect(await none.cache.lookup(request(), parseAnswer)).toEqual({
        kind: 'bypass',
        reason: 'rollout_excluded',
      });
    });

    it('assigns rollout buckets stably per member', () => {
      const half = setup({ rolloutPercent: 50 });
      const users = Array.from({ length: 400 }, (_, i) => `user-${i}`);
      const first = users.map((u) => half.cache.inRollout(u));
      expect(users.map((u) => half.cache.inRollout(u))).toEqual(first);
      const share = first.filter(Boolean).length / users.length;
      expect(share).toBeGreaterThan(0.4);
      expect(share).toBeLessThan(0.6);
    });
  });

  describe('expiry and invalidation', () => {
    it('7. an entry past its TTL is never served', async () => {
      const short = setup({ ttlSeconds: 60 });
      await seed(short.cache, 'cached');
      short.advance(59_000);
      expect((await short.cache.lookup(request(), parseAnswer)).kind).toBe('hit');
      short.advance(2_000);
      expect((await short.cache.lookup(request(), parseAnswer)).kind).toBe('miss');
    });

    it('7b. rejects a payload whose own expiry passed even if the index row is still live', async () => {
      await seed(s.cache, 'cached');
      // The index row is still live (e.g. the DB clock lags the app clock), but the payload's own expiry applies.
      const key = s.keyspace.key('scache', 'entry', [...s.index.rows.keys()][0]!);
      const sealed = s.redis.rawValue(key) as string;
      const cipher = new SemanticCacheCipher(SECRET);
      const payload = cipher.open(sealed)!;
      const expired: SemanticCachePayload = { ...payload, expiresAt: s.redis.clock - 1 };
      await new RedisSemanticCacheStore(s.redis, s.keyspace).put(payload.id, cipher.seal(expired), 60_000);
      const result = await s.cache.lookup(request(), parseAnswer);
      expect(result).toMatchObject({ kind: 'miss', reason: 'candidates_invalid' });
      expect(s.metrics.getSnapshot().rejectedCandidatesByReason).toEqual({ expired: 1 });
    });

    it("8. invalidateUser removes the member's index rows and payloads, and only theirs", async () => {
      await seed(s.cache, 'alice');
      await seed(s.cache, 'bob', { userId: BOB });
      await s.cache.invalidateUser(ALICE);
      expect((await s.cache.lookup(request(), parseAnswer)).kind).toBe('miss');
      expect((await s.cache.lookup(request({ userId: BOB }), parseAnswer)).kind).toBe('hit');
      expect(s.redis.keys()).toHaveLength(1);
      expect(s.metrics.getSnapshot().invalidations.user).toBe(1);
    });

    it('8b. invalidateFeatures drops a whole tier (e.g. the knowledge base changed)', async () => {
      await seed(s.cache, 'sync');
      await seed(s.cache, 'stream', { feature: 'coach_chat_stream' });
      await s.cache.invalidateFeatures(['coach_chat'], 'knowledge_changed');
      expect((await s.cache.lookup(request(), parseAnswer)).kind).toBe('miss');
      expect((await s.cache.lookup(request({ feature: 'coach_chat_stream' }), parseAnswer)).kind).toBe('hit');
    });

    it('14. a prompt-version bump stops every older entry from matching', async () => {
      const v1 = setup({ promptVersion: 'coach-v1' });
      await seed(v1.cache, 'v1 answer');
      const v2 = new SemanticResponseCache({
        config: { ...ENABLED, promptVersion: 'coach-v2' },
        index: v1.index,
        payloads: new RedisSemanticCacheStore(v1.redis, v1.keyspace),
        cipher: new SemanticCacheCipher(SECRET),
        hasher: new HmacKeyedHasher(SECRET),
        metrics: new SemanticCacheMetrics(),
        now: () => v1.redis.clock,
      });
      expect(await v2.lookup(request(), parseAnswer)).toMatchObject({
        kind: 'miss',
        reason: 'no_candidates',
      });
    });

    it('14b. a generation-model change (admin console) stops older entries from matching', async () => {
      await seed(s.cache, 'flash-lite answer');
      const result = await s.cache.lookup(request({ generationModel: 'gemini-3.5-pro' }), parseAnswer);
      expect(result).toMatchObject({ kind: 'miss', reason: 'no_candidates' });
    });

    it('14c. bypasses when the embedding model is not the configured one (different vector space)', async () => {
      await seed(s.cache, 'cached');
      const other = queryEmbedding(BASE, { model: 'text-embedding-005' });
      expect(await s.cache.lookup(request({ embedding: other }), parseAnswer)).toEqual({
        kind: 'bypass',
        reason: 'embedding_model_mismatch',
      });
      const wrongDims = queryEmbedding(BASE.slice(0, 256), { dimensions: 256 });
      expect((await s.cache.lookup(request({ embedding: wrongDims }), parseAnswer)).kind).toBe('bypass');
    });
  });

  describe('isolation and integrity', () => {
    it("9. never serves one member's answer to another, even for an identical question and context", async () => {
      await seed(s.cache, 'alice private answer');
      const result = await s.cache.lookup(request({ userId: BOB }), parseAnswer);
      expect(result).toMatchObject({ kind: 'miss', reason: 'no_candidates' });
    });

    it("9b. rejects a payload copied under another member's entry (owner sealed inside the ciphertext)", async () => {
      await seed(s.cache, 'alice private answer');
      const aliceId = [...s.index.rows.keys()][0]!;
      // Bob stores his own entry, then an attacker with Redis access overwrites Bob's payload with Alice's.
      await seed(s.cache, 'bob answer', { userId: BOB });
      const bobId = [...s.index.rows.values()].find((r) => r.userId === BOB)!.id;
      s.redis.copyKey(s.keyspace.key('scache', 'entry', aliceId), s.keyspace.key('scache', 'entry', bobId));
      const result = await s.cache.lookup(request({ userId: BOB }), parseAnswer);
      expect(result.kind).toBe('miss');
      expect(s.metrics.getSnapshot().rejectedCandidatesByReason).toEqual({ owner_mismatch: 1 });
      // The tampered entry was removed, not left to be re-read.
      expect(s.index.rows.has(bobId)).toBe(false);
    });

    it('rejects a payload that does not decrypt (edited in Redis)', async () => {
      await seed(s.cache, 'cached');
      const id = [...s.index.rows.keys()][0]!;
      await new RedisSemanticCacheStore(s.redis, s.keyspace).put(
        id,
        '{"iv":"00","authTag":"00","ciphertext":"00"}',
        60_000,
      );
      expect(await s.cache.lookup(request(), parseAnswer)).toMatchObject({
        kind: 'miss',
        reason: 'candidates_invalid',
      });
      expect(s.metrics.getSnapshot().rejectedCandidatesByReason).toEqual({ payload_unreadable: 1 });
    });

    it('treats a missing payload (evicted by Redis) as a miss and removes the stale index row', async () => {
      await seed(s.cache, 'cached');
      const id = [...s.index.rows.keys()][0]!;
      await new RedisSemanticCacheStore(s.redis, s.keyspace).delete([id]);
      expect(await s.cache.lookup(request(), parseAnswer)).toMatchObject({
        kind: 'miss',
        reason: 'candidates_invalid',
      });
      expect(s.index.rows.size).toBe(0);
    });

    it('rejects a value the feature parser does not accept', async () => {
      await seed(s.cache, 'cached');
      const result = await s.cache.lookup(request(), () => null);
      expect(result).toMatchObject({ kind: 'miss', reason: 'candidates_invalid' });
      expect(s.metrics.getSnapshot().rejectedCandidatesByReason).toEqual({ invalid_value: 1 });
    });

    it('stores answers encrypted, under HMAC-derived keys that contain no ids', async () => {
      await seed(s.cache, 'Protein helps recovery.');
      const [key] = s.redis.keys();
      const id = [...s.index.rows.keys()][0]!;
      expect(key).toMatch(/^onusfit:test:scache:entry:[A-Za-z0-9_-]{43}$/);
      expect(key).not.toContain(id);
      const raw = s.redis.rawValue(key!) as string;
      expect(raw).not.toContain('Protein');
      expect(raw).not.toContain(ALICE);
    });

    it('logs metadata only: never the answer, user id, partition key or exact-match material', async () => {
      await seed(s.cache, 'SECRET ANSWER TEXT', { exactMatchMaterial: '{"weightKg":81.5}' });
      await s.cache.lookup(request({ exactMatchMaterial: '{"weightKg":81.5}' }), parseAnswer);
      const text = s.capture.text();
      expect(text).toContain('ai.semantic_cache');
      expect(text).not.toContain('SECRET ANSWER TEXT');
      expect(text).not.toContain(ALICE);
      expect(text).not.toContain('81.5');
    });
  });

  describe('failure handling (fail-open)', () => {
    it('10. Redis unavailable: bypasses lookup and skips store, never throws', async () => {
      const ticket = await seed(s.cache, 'cached');
      s.redis.available = false;
      expect(await s.cache.lookup(request(), parseAnswer)).toEqual({
        kind: 'bypass',
        reason: 'redis_unavailable',
      });
      expect(await s.cache.store(ticket, { text: 'x' }, USAGE)).toEqual({
        stored: false,
        reason: 'redis_unavailable',
      });
      expect(s.redisMetrics.getSnapshot().fallbacks).toEqual({ semantic_cache: 2 });
    });

    it('10b. Redis failing mid-lookup: a miss (never a hit), error recorded', async () => {
      await seed(s.cache, 'cached');
      s.redis.failWith = 'timeout';
      expect(await s.cache.lookup(request(), parseAnswer)).toMatchObject({
        kind: 'miss',
        reason: 'lookup_error',
      });
      expect(s.metrics.getSnapshot().errorsByStage).toEqual({ redis_read: 1 });
    });

    it('10c. Redis failing on write: the answer is simply not cached', async () => {
      const result = await s.cache.lookup(request(), parseAnswer);
      if (result.kind !== 'miss') throw new Error('expected miss');
      s.redis.failWith = 'connection';
      expect(await s.cache.store(result.ticket, { text: 'x' }, USAGE)).toEqual({
        stored: false,
        reason: 'store_error',
      });
      expect(s.index.rows.size).toBe(0);
    });

    it('11. pgvector/PostgreSQL unavailable: lookup is a miss and store leaves no orphaned payload', async () => {
      s.index.failWith = new Error('extension "vector" is not available');
      const result = await s.cache.lookup(request(), parseAnswer);
      expect(result).toMatchObject({ kind: 'miss', reason: 'lookup_error' });
      if (result.kind !== 'miss') return;
      expect(await s.cache.store(result.ticket, { text: 'x' }, USAGE)).toEqual({
        stored: false,
        reason: 'store_error',
      });
      expect(s.redis.keys()).toEqual([]); // payload written first, then removed when the index insert failed
      expect(s.metrics.getSnapshot().errorsByStage).toEqual({ vector_search: 1, index_write: 1 });
    });

    it('11b. opens a circuit after repeated failures and bypasses until it closes', async () => {
      s.index.failWith = new Error('down');
      for (let i = 0; i < 5; i++) await s.cache.lookup(request(), parseAnswer);
      expect(await s.cache.lookup(request(), parseAnswer)).toEqual({
        kind: 'bypass',
        reason: 'circuit_open',
      });
      expect(s.index.searches).toBe(5);
      s.index.failWith = null;
      s.advance(30_001);
      expect((await s.cache.lookup(request(), parseAnswer)).kind).toBe('miss');
    });

    it('abandons a lookup slower than the timeout and reports a miss', async () => {
      const slow = setup({ lookupTimeoutMs: 20 });
      slow.index.searchDelayMs = 200;
      expect(await slow.cache.lookup(request(), parseAnswer)).toMatchObject({
        kind: 'miss',
        reason: 'lookup_timeout',
      });
    });

    it('does not store an answer from a different model than the ticket (e.g. a fallback model)', async () => {
      const result = await s.cache.lookup(request(), parseAnswer);
      if (result.kind !== 'miss') throw new Error('expected miss');
      const stored = await s.cache.store(
        result.ticket,
        { text: 'x' },
        { ...USAGE, model: 'gemini-3.1-flash-lite' },
      );
      expect(stored).toEqual({ stored: false, reason: 'model_mismatch' });
    });

    it('does not store answers above the size limit', async () => {
      const small = setup({ maxResponseBytes: 1_024 });
      const result = await small.cache.lookup(request(), parseAnswer);
      if (result.kind !== 'miss') throw new Error('expected miss');
      expect(await small.cache.store(result.ticket, { text: 'x'.repeat(2_000) }, USAGE)).toEqual({
        stored: false,
        reason: 'too_large',
      });
    });
  });

  describe('concurrency and bounds', () => {
    it('13. concurrent identical misses store one entry (near-duplicate skip) and every later lookup hits', async () => {
      const lookups = await Promise.all(
        Array.from({ length: 8 }, () => s.cache.lookup(request(), parseAnswer)),
      );
      expect(lookups.every((r) => r.kind === 'miss')).toBe(true);
      const stores = await Promise.all(
        lookups.map((r) => {
          if (r.kind !== 'miss') throw new Error('expected miss');
          return s.cache.store(r.ticket, { text: 'one' }, USAGE);
        }),
      );
      expect(stores.filter((r) => r.stored)).toHaveLength(1);
      expect(stores.filter((r) => !r.stored && r.reason === 'near_duplicate')).toHaveLength(7);
      expect(s.index.rows.size).toBe(1);
      expect(s.redis.keys()).toHaveLength(1); // skipped duplicates leave no payload behind
      const hits = await Promise.all(Array.from({ length: 8 }, () => s.cache.lookup(request(), parseAnswer)));
      expect(hits.every((r) => r.kind === 'hit' && r.value.text === 'one')).toBe(true);
    });

    it("13b. concurrent lookups by different members never see each other's entries", async () => {
      await seed(s.cache, 'alice');
      await seed(s.cache, 'bob', { userId: BOB });
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          s.cache.lookup(request({ userId: i % 2 ? BOB : ALICE }), parseAnswer),
        ),
      );
      results.forEach((r, i) => {
        expect(r.kind === 'hit' && r.value.text).toBe(i % 2 ? 'bob' : 'alice');
      });
    });

    it('evicts the oldest entries beyond the per-member cap, payloads included', async () => {
      const capped = setup({ maxEntriesPerUser: 10 });
      for (let i = 0; i < 12; i++) {
        await seed(capped.cache, `answer ${i}`, { embedding: queryEmbedding(unitVector(100 + i)) });
        capped.advance(1);
      }
      expect(capped.index.rows.size).toBe(10);
      expect(capped.redis.keys()).toHaveLength(10);
    });
  });
});
