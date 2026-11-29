import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Database } from '../../../src/database/transaction.js';
import { DISABLED_SEMANTIC_CACHE } from '../../../src/shared/ai/semantic-cache/semantic-cache-config.js';
import { SemanticCacheMetrics } from '../../../src/shared/ai/semantic-cache/semantic-cache-metrics.js';
import { PgSemanticCacheIndex } from '../../../src/shared/ai/semantic-cache/pg-semantic-cache-index.js';
import {
  RedisSemanticCacheStore,
  SemanticCacheCipher,
} from '../../../src/shared/ai/semantic-cache/redis-semantic-cache-store.js';
import { SemanticResponseCache } from '../../../src/shared/ai/semantic-cache/semantic-response-cache.js';
import { parseRedisConfig } from '../../../src/shared/redis/redis-config.js';
import { RedisConnection } from '../../../src/shared/redis/redis-connection.js';
import { RedisKeyspace } from '../../../src/shared/redis/redis-keyspace.js';
import { HmacKeyedHasher } from '../../../src/shared/security/hmac-keyed-hasher.js';
import { seedUser } from '../../helpers/test-app.js';
import { createTestDatabase, type TestDatabase } from '../../helpers/test-database.js';
import { queryEmbedding, unitVector, vectorWithSimilarity } from '../../helpers/semantic-cache-fakes.js';

/**
 * The semantic cache against a REAL Redis server (and, for the end-to-end case, real PostgreSQL + pgvector).
 * Runs only when REDIS_TEST_URL points at a local server, e.g. `REDIS_TEST_URL=redis://127.0.0.1:6379`.
 * Every key is written under a random prefix, so a shared development Redis is not disturbed.
 */
const url = process.env.REDIS_TEST_URL;
const local = url ? ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(url).hostname) : false;
const SECRET = 'test-hmac-secret-that-is-at-least-32-characters-long';
const MODEL = 'gemini-3.5-flash-lite';

describe.skipIf(!url || !local)('semantic cache with a real Redis server', () => {
  let connection: RedisConnection;
  let keyspace: RedisKeyspace;
  let store: RedisSemanticCacheStore;
  let db: TestDatabase;

  beforeAll(async () => {
    const parsed = parseRedisConfig(
      { REDIS_URL: url, REDIS_KEY_PREFIX: `itest-${randomBytes(4).toString('hex')}` },
      { isProduction: false, nodeEnv: 'test' },
    );
    if (!parsed.config) throw new Error(parsed.issues.join('; '));
    connection = new RedisConnection(parsed.config);
    expect(await connection.start()).toBe(true);
    keyspace = new RedisKeyspace(parsed.config.keyPrefix, new HmacKeyedHasher(SECRET));
    store = new RedisSemanticCacheStore(connection, keyspace);
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await connection?.stop();
    await db?.drop();
  });

  it('round-trips a payload, returns null for a missing key and deletes', async () => {
    await store.put('entry-1', 'sealed-payload', 60_000);
    expect(await store.get('entry-1')).toBe('sealed-payload');
    expect(await store.get('entry-missing')).toBeNull();
    await store.delete(['entry-1', 'entry-missing']);
    expect(await store.get('entry-1')).toBeNull();
  });

  it('expires a payload with its TTL (PX set atomically with the value)', async () => {
    await store.put('entry-ttl', 'short-lived', 80);
    expect(await store.get('entry-ttl')).toBe('short-lived');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await store.get('entry-ttl')).toBeNull();
  });

  it('end to end: miss, store, semantic hit, member isolation, invalidation (Redis + pgvector)', async () => {
    const alice = (await seedUser(db.pool)).id;
    const bob = (await seedUser(db.pool)).id;
    const metrics = new SemanticCacheMetrics();
    const hasher = new HmacKeyedHasher(SECRET);
    const cache = new SemanticResponseCache({
      config: { ...DISABLED_SEMANTIC_CACHE, enabled: true },
      index: new PgSemanticCacheIndex(new Database(db.pool)),
      payloads: store,
      cipher: new SemanticCacheCipher(SECRET),
      hasher,
      metrics,
    });
    const base = unitVector(5);
    const req = (userId: string, vector: readonly number[]) => ({
      userId,
      feature: 'coach_chat' as const,
      generationModel: MODEL,
      exactMatchMaterial: '{"ctx":1}',
      embedding: queryEmbedding(vector),
      embeddingComputedForCache: false,
    });
    const parse = (v: unknown) =>
      v && typeof (v as { text?: unknown }).text === 'string' ? (v as { text: string }) : null;

    const miss = await cache.lookup(req(alice, base), parse);
    expect(miss.kind).toBe('miss');
    if (miss.kind !== 'miss') return;
    const usage = { model: MODEL, inputTokens: 800, outputTokens: 200, cachedTokens: 0, thinkingTokens: 0 };
    expect(await cache.store(miss.ticket, { text: 'lentils and paneer' }, usage)).toEqual({ stored: true });

    const hit = await cache.lookup(req(alice, vectorWithSimilarity(base, 0.97, 6)), parse);
    expect(hit.kind === 'hit' && hit.value.text).toBe('lentils and paneer');
    expect((await cache.lookup(req(bob, base), parse)).kind).toBe('miss');
    expect((await cache.lookup(req(alice, vectorWithSimilarity(base, 0.7, 7)), parse)).kind).toBe('miss');

    await cache.invalidateUser(alice);
    expect((await cache.lookup(req(alice, base), parse)).kind).toBe('miss');
    expect(metrics.getSnapshot()).toMatchObject({ hits: 1, stores: 1 });
  });
});
