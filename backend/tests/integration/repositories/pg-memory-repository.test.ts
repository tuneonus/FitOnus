import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Database } from '../../../src/database/transaction.js';
import { PgMemoryRepository } from '../../../src/modules/coach/infrastructure/pg-memory-repository.js';
import type { MemoryEmbedding } from '../../../src/modules/coach/application/ports.js';
import { seedUser } from '../../helpers/test-app.js';
import { createTestDatabase, type TestDatabase } from '../../helpers/test-database.js';
import { queryEmbedding, unitVector, vectorWithSimilarity } from '../../helpers/semantic-cache-fakes.js';

/**
 * Phase 06 agent memory SQL against real PostgreSQL + pgvector (migration 0036): vector similarity scoped to one
 * member and one embedding space, supersession on approval, pending-suggestion replacement, expiry and retention
 * cleanup, embedding invalidation on edit, the consent-gated embedding backfill and hybrid context ranking.
 */
describe('PgMemoryRepository — Phase 06 lifecycle (PostgreSQL + pgvector)', () => {
  const SPACE = 'gemini-embedding-001:RETRIEVAL_DOCUMENT:768';
  const BASE = unitVector(11);
  const emb = (vector: number[], space = SPACE): MemoryEmbedding => ({ vector, space });

  let db: TestDatabase;
  let repo: PgMemoryRepository;
  let alice: string;
  let bob: string;

  const statusOf = async (id: string) =>
    (
      await db.pool.query<{ status: string; superseded_by_id: string | null }>(
        'SELECT status, superseded_by_id FROM coach_memories WHERE id = $1',
        [id],
      )
    ).rows[0];
  const age = (id: string, days: number) =>
    db.pool.query(`UPDATE coach_memories SET updated_at = now() - make_interval(days => $2) WHERE id = $1`, [
      id,
      days,
    ]);

  beforeAll(async () => {
    db = await createTestDatabase();
    repo = new PgMemoryRepository(new Database(db.pool));
    alice = (await seedUser(db.pool)).id;
    bob = (await seedUser(db.pool)).id;
    await repo.setMemoryEnabled(alice, true);
    await repo.setMemoryEnabled(bob, true);
  });
  afterAll(async () => {
    await db.drop();
  });
  beforeEach(async () => {
    await db.pool.query('DELETE FROM coach_memories');
  });

  it('enforces that an embedding is always stored with its embedding space', async () => {
    const m = await repo.createMemory(alice, { category: 'food', text: 'Likes oats', status: 'active' });
    await expect(
      db.pool.query(`UPDATE coach_memories SET embedding = $2::vector WHERE id = $1`, [
        m.id,
        `[${BASE.join(',')}]`,
      ]),
    ).rejects.toThrow(/coach_memories_embedding_space_check/);
  });

  it('finds near-duplicates by cosine similarity, only within one member and one embedding space', async () => {
    const near = await repo.createMemory(alice, {
      category: 'food',
      text: 'Avoids eggs',
      status: 'active',
      embedding: emb(vectorWithSimilarity(BASE, 0.96, 1)),
    });
    await repo.createMemory(alice, {
      category: 'food',
      text: 'Far fact',
      status: 'active',
      embedding: emb(vectorWithSimilarity(BASE, 0.5, 2)),
    });
    await repo.createMemory(alice, {
      category: 'food',
      text: 'Other model',
      status: 'active',
      embedding: emb(BASE, 'other-model:RETRIEVAL_DOCUMENT:768'),
    });

    const found = await repo.findSimilarMemories(alice, emb(BASE), { minSimilarity: 0.92, limit: 5 });
    expect(found.map((f) => f.id)).toEqual([near.id]);
    expect(found[0]!.similarity).toBeCloseTo(0.96, 4);

    expect(await repo.findSimilarMemories(bob, emb(BASE), { minSimilarity: 0.1, limit: 5 })).toEqual([]);
    expect(
      await repo.findSimilarMemories(alice, emb(BASE), { minSimilarity: 0.92, excludeIds: [near.id], limit: 5 }),
    ).toEqual([]);
  });

  it('compares against pending suggestions and recent dismissals, but not old dismissals or superseded rows', async () => {
    const pending = await repo.createMemory(alice, {
      category: 'food',
      text: 'Pending fact',
      status: 'pending_approval',
      embedding: emb(BASE),
    });
    const dismissed = await repo.createMemory(alice, {
      category: 'food',
      text: 'Dismissed fact',
      status: 'dismissed',
      embedding: emb(vectorWithSimilarity(BASE, 0.99, 3)),
    });
    const oldDismissed = await repo.createMemory(alice, {
      category: 'food',
      text: 'Old dismissed fact',
      status: 'dismissed',
      embedding: emb(vectorWithSimilarity(BASE, 0.98, 4)),
    });
    await age(oldDismissed.id, 91);
    await repo.createMemory(alice, {
      category: 'food',
      text: 'Superseded fact',
      status: 'superseded',
      embedding: emb(vectorWithSimilarity(BASE, 0.97, 5)),
    });

    const found = await repo.findSimilarMemories(alice, emb(BASE), { minSimilarity: 0.9, limit: 10 });
    expect(found.map((f) => f.id).sort()).toEqual([pending.id, dismissed.id].sort());

    const refs = await repo.getDedupReferences(alice);
    expect(refs.map((r) => r.text)).toEqual(['Pending fact', 'Dismissed fact']);
  });

  it('getDedupReferences returns every active memory (no 5-item context cap), active first', async () => {
    for (let i = 0; i < 8; i++) {
      await repo.createMemory(alice, { category: 'goals', text: `Goal ${i}`, status: 'active' });
    }
    await repo.createMemory(alice, { category: 'goals', text: 'Suggested goal', status: 'pending_approval' });
    const refs = await repo.getDedupReferences(alice);
    expect(refs).toHaveLength(9);
    expect(refs.slice(0, 8).every((r) => r.status === 'active')).toBe(true);
    expect(refs[8]).toMatchObject({ status: 'pending_approval', text: 'Suggested goal' });
  });

  it('supersedes the active memory only when the newer suggestion is approved, atomically', async () => {
    const vegan = await repo.createMemory(alice, { category: 'food', text: 'Vegan', status: 'active' });
    const eggs = await repo.createMemory(alice, {
      category: 'food',
      text: 'Eats eggs now',
      status: 'pending_approval',
      supersedesMemoryId: vegan.id,
      sourceConversationId: null,
    });
    expect((await statusOf(vegan.id))!.status).toBe('active');

    const expiresAt = new Date(Date.now() + 86_400_000);
    const approved = await repo.approveSuggestion(alice, eggs.id, expiresAt);
    expect(approved).toMatchObject({ id: eggs.id, status: 'active' });
    expect(new Date(approved!.expiresAt!).getTime()).toBe(expiresAt.getTime());
    expect(await statusOf(vegan.id)).toEqual({ status: 'superseded', superseded_by_id: eggs.id });

    // Not pending any more: a second approval is refused
    expect(await repo.approveSuggestion(alice, eggs.id, null)).toBeNull();

    const list = await repo.listMemories(alice);
    expect(list.items.map((i) => i.text)).toEqual(['Eats eggs now']);
  });

  it('dismissing a superseding suggestion leaves the old memory active', async () => {
    const vegan = await repo.createMemory(alice, { category: 'food', text: 'Vegan', status: 'active' });
    const eggs = await repo.createMemory(alice, {
      category: 'food',
      text: 'Eats eggs now',
      status: 'pending_approval',
      supersedesMemoryId: vegan.id,
    });
    expect(await repo.dismissSuggestion(alice, eggs.id)).toBe(true);
    expect((await statusOf(vegan.id))!.status).toBe('active');
  });

  it('a newer suggestion immediately retires the pending suggestion it supersedes', async () => {
    const three = await repo.createMemory(alice, {
      category: 'workout',
      text: 'Trains 3 days a week',
      status: 'pending_approval',
    });
    const five = await repo.createMemory(alice, {
      category: 'workout',
      text: 'Trains 5 days a week',
      status: 'pending_approval',
      supersedesMemoryId: three.id,
    });
    expect(await statusOf(three.id)).toEqual({ status: 'superseded', superseded_by_id: five.id });
    expect((await repo.listMemories(alice)).suggestions.map((s) => s.text)).toEqual(['Trains 5 days a week']);
  });

  it('never links or retires another member’s memory', async () => {
    const bobs = await repo.createMemory(bob, { category: 'food', text: 'Bob fact', status: 'pending_approval' });
    const mine = await repo.createMemory(alice, {
      category: 'food',
      text: 'Alice fact',
      status: 'pending_approval',
      supersedesMemoryId: bobs.id,
    });
    expect((await statusOf(bobs.id))!.status).toBe('pending_approval');
    const link = await db.pool.query('SELECT supersedes_memory_id FROM coach_memories WHERE id = $1', [mine.id]);
    expect(link.rows[0].supersedes_memory_id).toBeNull();
    expect(await repo.approveSuggestion(bob, mine.id, null)).toBeNull();
  });

  it('refuses to approve an expired suggestion', async () => {
    const s = await repo.createMemory(alice, {
      category: 'food',
      text: 'Old suggestion',
      status: 'pending_approval',
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    expect(await repo.approveSuggestion(alice, s.id, null)).toBeNull();
  });

  it('an edit clears the embedding only when the text changes, and only edits visible memories', async () => {
    const m = await repo.createMemory(alice, {
      category: 'food',
      text: 'Likes oats',
      status: 'active',
      embedding: emb(BASE),
    });
    const embeddingOf = async () =>
      (await db.pool.query('SELECT embedding_space FROM coach_memories WHERE id = $1', [m.id])).rows[0]
        .embedding_space as string | null;

    await repo.updateMemory(alice, m.id, { text: 'Likes oats', sensitive: false, status: 'active' });
    expect(await embeddingOf()).toBe(SPACE);

    const edited = await repo.updateMemory(alice, m.id, {
      text: 'Likes oats with knee pain',
      sensitive: true,
      status: 'pending_approval',
    });
    expect(edited).toMatchObject({ sensitive: true, status: 'pending_approval' });
    expect(await embeddingOf()).toBeNull();

    await repo.dismissSuggestion(alice, m.id);
    expect(await repo.updateMemory(alice, m.id, { text: 'x', sensitive: false, status: 'active' })).toBeNull();
    expect(await repo.updateMemory(bob, m.id, { text: 'x', sensitive: false, status: 'active' })).toBeNull();
  });

  it('backfills embeddings for consenting members only, and never over a concurrent edit', async () => {
    const carol = (await seedUser(db.pool)).id; // no consent
    const a = await repo.createMemory(alice, { category: 'food', text: 'Needs embedding', status: 'active' });
    await repo.createMemory(carol, { category: 'food', text: 'No consent', status: 'active' });

    const missing = await repo.listMemoriesMissingEmbedding(10);
    expect(missing).toEqual([{ id: a.id, userId: alice, text: 'Needs embedding' }]);

    expect(await repo.saveMemoryEmbedding(alice, a.id, 'Stale text', emb(BASE))).toBe(false);
    expect(await repo.saveMemoryEmbedding(bob, a.id, 'Needs embedding', emb(BASE))).toBe(false);
    expect(await repo.saveMemoryEmbedding(alice, a.id, 'Needs embedding', emb(BASE))).toBe(true);
    expect(await repo.listMemoriesMissingEmbedding(10)).toEqual([]);
  });

  it('drops stored embeddings when memory consent is withdrawn, and does not backfill them while it is off', async () => {
    const a = await repo.createMemory(alice, {
      category: 'food',
      text: 'Embedded fact',
      status: 'active',
      embedding: emb(BASE),
    });
    const b = await repo.createMemory(bob, { category: 'food', text: 'Bob fact', status: 'active', embedding: emb(BASE) });
    const spaceOf = async (id: string) =>
      (await db.pool.query('SELECT embedding IS NULL AS empty, embedding_space FROM coach_memories WHERE id = $1', [id]))
        .rows[0] as { empty: boolean; embedding_space: string | null };

    await repo.setMemoryEnabled(alice, false);
    expect(await spaceOf(a.id)).toEqual({ empty: true, embedding_space: null });
    expect(await spaceOf(b.id)).toEqual({ empty: false, embedding_space: SPACE });
    expect(await repo.listMemoriesMissingEmbedding(10)).toEqual([]);

    await repo.setMemoryEnabled(alice, true);
    expect(await repo.listMemoriesMissingEmbedding(10)).toEqual([{ id: a.id, userId: alice, text: 'Embedded fact' }]);
  });

  it('purges expired memories and old dismissed/superseded rows, reporting members who lost active memories', async () => {
    const past = new Date(Date.now() - 1000).toISOString();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const expiredActive = await repo.createMemory(alice, {
      category: 'progress',
      text: 'Expired progress',
      status: 'active',
      expiresAt: past,
    });
    const expiredPending = await repo.createMemory(bob, {
      category: 'food',
      text: 'Expired suggestion',
      status: 'pending_approval',
      expiresAt: past,
    });
    const live = await repo.createMemory(alice, {
      category: 'progress',
      text: 'Live progress',
      status: 'active',
      expiresAt: future,
    });
    const oldDismissed = await repo.createMemory(bob, { category: 'food', text: 'Old', status: 'dismissed' });
    await age(oldDismissed.id, 91);
    const recentDismissed = await repo.createMemory(bob, { category: 'food', text: 'Recent', status: 'dismissed' });
    const oldSuperseded = await repo.createMemory(alice, { category: 'food', text: 'Older', status: 'superseded' });
    await age(oldSuperseded.id, 91);

    const result = await repo.purgeExpiredMemories();
    expect(result.deleted).toBe(4);
    expect(result.usersWithExpiredActiveMemories).toEqual([alice]);

    const remaining = (await db.pool.query<{ id: string }>('SELECT id FROM coach_memories')).rows.map((r) => r.id);
    expect(remaining.sort()).toEqual([live.id, recentDismissed.id].sort());
    expect(remaining).not.toContain(expiredActive.id);
    expect(remaining).not.toContain(expiredPending.id);
  });

  it('ranks context memories by pgvector similarity to the query embedding (hybrid retrieval)', async () => {
    await repo.createMemory(alice, {
      category: 'food',
      text: 'Prefers plant-based protein shakes',
      status: 'active',
      embedding: emb(vectorWithSimilarity(BASE, 0.85, 6)),
    });
    await repo.createMemory(alice, {
      category: 'workout',
      text: 'Likes heavy deadlifts',
      status: 'active',
      embedding: emb(vectorWithSimilarity(BASE, 0.1, 7)),
    });

    const ranked = await repo.getActiveMemoriesForContext(
      alice,
      'What should I have after the gym?',
      300,
      queryEmbedding(BASE),
    );
    expect(ranked[0]).toBe('[FOOD]: Prefers plant-based protein shakes');

    // A query embedding from another model is never compared: recency order (most recent first)
    const otherModel = await repo.getActiveMemoriesForContext(
      alice,
      'What should I have after the gym?',
      300,
      queryEmbedding(BASE, { model: 'other-model' }),
    );
    expect(otherModel[0]).toBe('[WORKOUT]: Likes heavy deadlifts');
  });
});
