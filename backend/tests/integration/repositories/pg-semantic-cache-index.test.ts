import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Database } from '../../../src/database/transaction.js';
import { PgSemanticCacheIndex } from '../../../src/shared/ai/semantic-cache/pg-semantic-cache-index.js';
import type { SemanticCacheIndexEntry } from '../../../src/shared/ai/semantic-cache/semantic-cache.types.js';
import { cosineSimilarity } from '../../../src/shared/ai/vector.js';
import { seedUser } from '../../helpers/test-app.js';
import { createTestDatabase, type TestDatabase } from '../../helpers/test-database.js';
import { unitVector, vectorWithSimilarity } from '../../helpers/semantic-cache-fakes.js';

/**
 * The semantic cache index SQL against real PostgreSQL + pgvector (migration 0034): cosine similarity from the `<=>`
 * operator, scoping by member and partition, expiry, near-duplicate skip, per-member cap, invalidation and the
 * ON DELETE CASCADE from users. Requires the pgvector extension (CI: pgvector/pgvector:pg17).
 */
describe('PgSemanticCacheIndex (PostgreSQL + pgvector)', () => {
  let db: TestDatabase;
  let index: PgSemanticCacheIndex;
  let alice: string;
  let bob: string;
  const BASE = unitVector(7);

  const entry = (overrides: Partial<SemanticCacheIndexEntry> = {}): SemanticCacheIndexEntry => ({
    id: randomUUID(),
    userId: alice,
    feature: 'coach_chat',
    partitionKey: 'partition-a',
    embeddingSpace: 'gemini-embedding-001:RETRIEVAL_QUERY:768',
    vector: BASE,
    ttlSeconds: 3_600,
    ...overrides,
  });
  const scope = (overrides: Partial<SemanticCacheIndexEntry> = {}) => {
    const e = entry(overrides);
    return {
      userId: e.userId,
      feature: e.feature,
      partitionKey: e.partitionKey,
      embeddingSpace: e.embeddingSpace,
      vector: e.vector,
      limit: 5,
    };
  };
  const opts = { maxEntriesPerUser: 200, duplicateDistance: 0.002 };

  beforeAll(async () => {
    db = await createTestDatabase();
    index = new PgSemanticCacheIndex(new Database(db.pool));
    alice = (await seedUser(db.pool)).id;
    bob = (await seedUser(db.pool)).id;
  });
  afterAll(async () => {
    await db.drop();
  });
  beforeEach(async () => {
    await db.pool.query('DELETE FROM ai_semantic_cache_entries');
  });

  it('returns cosine similarity computed by pgvector, most similar first', async () => {
    const near = vectorWithSimilarity(BASE, 0.97, 1);
    const far = vectorWithSimilarity(BASE, 0.6, 2);
    await index.insert(entry({ vector: far }), opts);
    await index.insert(entry({ vector: near }), opts);
    const found = await index.findNearest(scope());
    expect(found).toHaveLength(2);
    expect(found[0]!.similarity).toBeCloseTo(cosineSimilarity(BASE, near), 5);
    expect(found[0]!.similarity).toBeCloseTo(0.97, 4);
    expect(found[1]!.similarity).toBeCloseTo(0.6, 4);
  });

  it('honours the limit (top-K)', async () => {
    for (let i = 0; i < 6; i++) await index.insert(entry({ vector: unitVector(100 + i) }), opts);
    expect(await index.findNearest({ ...scope(), limit: 3 })).toHaveLength(3);
  });

  it('scopes every lookup to one member, feature, partition and embedding space', async () => {
    await index.insert(entry(), opts);
    expect(await index.findNearest(scope({ userId: bob }))).toEqual([]);
    expect(await index.findNearest(scope({ feature: 'coach_chat_stream' }))).toEqual([]);
    expect(await index.findNearest(scope({ partitionKey: 'partition-b' }))).toEqual([]);
    expect(await index.findNearest(scope({ embeddingSpace: 'other-model:RETRIEVAL_QUERY:768' }))).toEqual([]);
    expect(await index.findNearest(scope())).toHaveLength(1);
  });

  it('never returns expired rows (database clock)', async () => {
    const e = entry();
    await index.insert(e, opts);
    await db.pool.query(
      `UPDATE ai_semantic_cache_entries SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 second' WHERE id = $1`,
      [e.id],
    );
    expect(await index.findNearest(scope())).toEqual([]);
    expect(await index.pruneExpired(100)).toEqual([e.id]);
  });

  it("skips a near-duplicate in the same scope but not in another member's", async () => {
    expect((await index.insert(entry(), opts)).inserted).toBe(true);
    expect(
      (await index.insert(entry({ vector: vectorWithSimilarity(BASE, 0.9995, 3) }), opts)).inserted,
    ).toBe(false);
    expect((await index.insert(entry({ userId: bob }), opts)).inserted).toBe(true);
  });

  it('keeps at most maxEntriesPerUser live entries, evicting the oldest', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const e = entry({ vector: unitVector(200 + i) });
      ids.push(e.id);
      const result = await index.insert(e, { ...opts, maxEntriesPerUser: 3 });
      if (i >= 3) expect(result.removedIds).toHaveLength(1);
    }
    const { rows } = await db.pool.query<{ id: string }>(
      'SELECT id FROM ai_semantic_cache_entries WHERE user_id = $1',
      [alice],
    );
    expect(rows.map((r) => r.id).sort()).toEqual(ids.slice(2).sort());
  });

  it('deletes by member and by feature, returning the ids for payload clean-up', async () => {
    const a = entry();
    const b = entry({ userId: bob, feature: 'coach_chat_stream' });
    await index.insert(a, opts);
    await index.insert(b, opts);
    expect(await index.deleteForUser(alice)).toEqual([a.id]);
    expect(await index.deleteForFeatures(['coach_chat_stream'])).toEqual([b.id]);
    expect(await index.deleteByIds([randomUUID()])).toBe(0);
  });

  it('deleting a member cascades to their cache rows', async () => {
    const carol = (await seedUser(db.pool)).id;
    await index.insert(entry({ userId: carol }), opts);
    await db.pool.query('DELETE FROM users WHERE id = $1', [carol]);
    expect(await index.findNearest(scope({ userId: carol }))).toEqual([]);
  });

  it('stores no question or answer text, only the vector and metadata', async () => {
    const { rows } = await db.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'ai_semantic_cache_entries' ORDER BY ordinal_position`,
    );
    expect(rows.map((r) => r.column_name)).toEqual([
      'id',
      'user_id',
      'feature',
      'partition_key',
      'embedding_space',
      'embedding',
      'created_at',
      'expires_at',
    ]);
  });

  it('handles concurrent inserts of different questions for the same member', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => index.insert(entry({ vector: unitVector(300 + i) }), opts)),
    );
    expect(results.every((r) => r.inserted)).toBe(true);
    expect(await index.findNearest({ ...scope(), limit: 25 })).toHaveLength(10);
  });
});
