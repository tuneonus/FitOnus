import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../helpers/test-database.js';

/**
 * Migration 0035 (AI Engineering Phase 05): the `ai_checkpoints` schema the Python AI backend writes LangGraph
 * checkpoints into. Its guarantees are enforced by PostgreSQL itself, so they are tested here directly:
 *   - no checkpoint row can exist without a registered thread, and none outlives its thread or its member;
 *   - the thread registry only holds well-formed ids, known workflows and consistent lease/status pairs.
 * The Python side (LangGraph + this schema, least-privileged role) is tested in
 * ai-backend/tests/test_checkpoint_postgres_integration.py.
 */

let db: TestDatabase;
let counter = 0;

beforeAll(async () => {
  db = await createTestDatabase();
}, 180_000);

afterAll(async () => {
  await db?.drop();
});

async function member(): Promise<string> {
  counter += 1;
  const { rows } = await db.pool.query<{ id: string }>(
    `INSERT INTO users (email, display_name, password_hash) VALUES ($1, 'Member', 'x') RETURNING id`,
    [`checkpoints${counter}-${Date.now()}@example.test`],
  );
  return rows[0]!.id;
}

async function thread(userId: string, overrides: { status?: string; lease?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  const status = overrides.status ?? 'awaiting_review';
  const leased = overrides.lease ?? status === 'running';
  await db.pool.query(
    `INSERT INTO ai_checkpoints.workflow_threads (thread_id, user_id, workflow, status, lease_id, lease_expires_at, expires_at)
     VALUES ($1, $2, 'workout_plan', $3, $4, $5, now() + interval '1 day')`,
    [id, userId, status, leased ? randomUUID() : null, leased ? new Date(Date.now() + 60_000) : null],
  );
  return id;
}

async function checkpointRows(threadId: string): Promise<void> {
  await db.pool.query(
    `INSERT INTO ai_checkpoints.checkpoints (thread_id, checkpoint_id, checkpoint) VALUES ($1, 'c1', '{}')`,
    [threadId],
  );
  await db.pool.query(
    `INSERT INTO ai_checkpoints.checkpoint_blobs (thread_id, channel, version, type, blob)
     VALUES ($1, 'request', '1', 'msgpack+aesgcm.k', '\\x00')`,
    [threadId],
  );
  await db.pool.query(
    `INSERT INTO ai_checkpoints.checkpoint_writes (thread_id, checkpoint_id, task_id, idx, channel, blob)
     VALUES ($1, 'c1', 't1', 0, '__interrupt__', '\\x00')`,
    [threadId],
  );
}

async function counts(threadId: string): Promise<number[]> {
  const result: number[] = [];
  for (const table of ['workflow_threads', 'checkpoints', 'checkpoint_blobs', 'checkpoint_writes']) {
    const { rows } = await db.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM ai_checkpoints.${table} WHERE thread_id = $1`,
      [threadId],
    );
    result.push(Number(rows[0]!.n));
  }
  return result;
}

const sqlState = (error: unknown): string | undefined => (error as { code?: string }).code;

describe('ai_checkpoints schema (migration 0035)', () => {
  it("records LangGraph's schema versions 0-9 so the Python service never runs DDL", async () => {
    const { rows } = await db.pool.query<{ v: number }>('SELECT v FROM ai_checkpoints.checkpoint_migrations ORDER BY v');
    expect(rows.map((r) => r.v)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('refuses checkpoint rows for a thread that was never registered', async () => {
    for (const sql of [
      `INSERT INTO ai_checkpoints.checkpoints (thread_id, checkpoint_id, checkpoint) VALUES ($1, 'c', '{}')`,
      `INSERT INTO ai_checkpoints.checkpoint_blobs (thread_id, channel, version, type) VALUES ($1, 'x', '1', 'empty')`,
      `INSERT INTO ai_checkpoints.checkpoint_writes (thread_id, checkpoint_id, task_id, idx, channel, blob)
       VALUES ($1, 'c', 't', 0, 'x', '\\x00')`,
    ]) {
      await expect(db.pool.query(sql, [randomUUID()])).rejects.toSatisfy((e) => sqlState(e) === '23503');
    }
  });

  it('deleting a member account erases their threads and every checkpoint row', async () => {
    const userId = await member();
    const threadId = await thread(userId);
    await checkpointRows(threadId);
    expect(await counts(threadId)).toEqual([1, 1, 1, 1]);
    await db.pool.query('DELETE FROM users WHERE id = $1', [userId]);
    expect(await counts(threadId)).toEqual([0, 0, 0, 0]);
  });

  it('deleting one thread erases its checkpoints and leaves the member and other threads alone', async () => {
    const userId = await member();
    const doomed = await thread(userId);
    const kept = await thread(userId);
    await checkpointRows(doomed);
    await checkpointRows(kept);
    await db.pool.query('DELETE FROM ai_checkpoints.workflow_threads WHERE thread_id = $1', [doomed]);
    expect(await counts(doomed)).toEqual([0, 0, 0, 0]);
    expect(await counts(kept)).toEqual([1, 1, 1, 1]);
  });

  it('only accepts canonical UUIDv4 ids, known workflows and statuses, and consistent leases', async () => {
    const userId = await member();
    const insert = (id: string, workflow: string, status: string, leased: boolean) =>
      db.pool.query(
        `INSERT INTO ai_checkpoints.workflow_threads (thread_id, user_id, workflow, status, lease_id, lease_expires_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() + interval '1 day')`,
        [id, userId, workflow, status, leased ? randomUUID() : null, leased ? new Date() : null],
      );
    const refusals: [string, string, string, boolean][] = [
      [randomUUID().toUpperCase(), 'workout_plan', 'awaiting_review', false], // not canonical
      ['not-a-uuid', 'workout_plan', 'awaiting_review', false],
      [randomUUID(), 'coach_chat', 'awaiting_review', false], // unknown workflow
      [randomUUID(), 'workout_plan', 'paused', false], // unknown status
      [randomUUID(), 'workout_plan', 'running', false], // running without a lease
      [randomUUID(), 'workout_plan', 'approved', true], // finished but still leased
    ];
    for (const [id, workflow, status, leased] of refusals) {
      await expect(insert(id, workflow, status, leased)).rejects.toSatisfy((e) => sqlState(e) === '23514');
    }
    await expect(insert(randomUUID(), 'workout_plan', 'running', true)).resolves.toBeDefined();
  });

  it('a thread needs an existing member', async () => {
    await expect(thread(randomUUID())).rejects.toSatisfy((e) => sqlState(e) === '23503');
  });
});
