import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { classifySqlQuery, DatabaseMetricsRegistry } from '../../../src/database/db-metrics.js';
import { Database, PgUnitOfWork } from '../../../src/database/transaction.js';
import { createCapturingLogger } from '../../helpers/capture-logger.js';

function createFakePool(impl?: (sql: string) => Promise<pg.QueryResult>) {
  const queries: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
  const client = {
    query: vi.fn(async (sql: string, values?: readonly unknown[]) => {
      queries.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 } as unknown as pg.QueryResult;
      }
      return impl ? impl(sql) : ({ rows: [{ ok: true }], rowCount: 1 } as unknown as pg.QueryResult);
    }),
    release: vi.fn(),
  };
  const pool = Object.assign(new EventEmitter(), {
    query: vi.fn(async (sql: string, values?: readonly unknown[]) => {
      queries.push({ sql, values });
      return impl ? impl(sql) : ({ rows: [{ ok: true }], rowCount: 1 } as unknown as pg.QueryResult);
    }),
    connect: vi.fn(async () => client),
  });
  return { pool: pool as unknown as pg.Pool, client, queries };
}

describe('classifySqlQuery', () => {
  it('derives low-cardinality operation and table without parameters', () => {
    expect(classifySqlQuery('SELECT id FROM public.knowledge_chunks WHERE document_id = $1')).toEqual({
      operation: 'select',
      target: 'knowledge_chunks',
      label: 'select:knowledge_chunks',
    });
    expect(classifySqlQuery('-- comment\n/* meta */ INSERT INTO coach_messages (id) VALUES ($1)')).toEqual({
      operation: 'insert',
      target: 'coach_messages',
      label: 'insert:coach_messages',
    });
    expect(classifySqlQuery('UPDATE users SET name = $1 WHERE id = $2')).toEqual({
      operation: 'update',
      target: 'users',
      label: 'update:users',
    });
    expect(classifySqlQuery('DELETE FROM auth_sessions WHERE id = $1')).toEqual({
      operation: 'delete',
      target: 'auth_sessions',
      label: 'delete:auth_sessions',
    });
    expect(classifySqlQuery('WITH ranked AS (SELECT id FROM food_items) SELECT * FROM ranked')).toEqual({
      operation: 'cte',
      target: 'food_items',
      label: 'cte:food_items',
    });
  });
});

describe('Database SQL latency instrumentation', () => {
  it('measures query duration, warns on slow queries without leaking SQL or params, and preserves transaction behavior', async () => {
    const metrics = new DatabaseMetricsRegistry({ slowQueryThresholdMs: 15 });
    const capture = createCapturingLogger();
    const { pool, client } = createFakePool(async (sql) => {
      if (sql.includes('slow_table')) {
        await new Promise((r) => setTimeout(r, 25));
      }
      return { rows: [{ id: 1 }], rowCount: 1 } as unknown as pg.QueryResult;
    });

    const db = new Database(pool, { metrics, logger: capture.logger });
    const uow = new PgUnitOfWork(db);

    await db.query('SELECT id FROM users WHERE email = $1', ['secret-user@example.com']);
    await uow.run(async () => {
      await db.query('SELECT id FROM slow_table WHERE secret_note = $1', ['PRIVATE_PARAM_XYZ']);
    });

    expect(client.release).toHaveBeenCalledWith(false);

    const snap = metrics.getSnapshot();
    expect(snap.persistence.scope).toBe('process_memory');
    expect(snap.persistence.persistent).toBe(false);
    expect(snap.totalQueries).toBe(2);
    expect(snap.successCount).toBe(2);
    expect(snap.errorCount).toBe(0);
    expect(snap.slowQueryCount).toBe(1);
    expect(snap.byOperation['select:users']?.count).toBe(1);
    expect(snap.byOperation['select:slow_table']?.slowCount).toBe(1);
    expect(snap.latency.p95Ms).toBeGreaterThanOrEqual(snap.latency.p50Ms);

    const serializedLogs = capture.text();
    expect(serializedLogs).not.toContain('PRIVATE_PARAM_XYZ');
    expect(serializedLogs).not.toContain('secret-user@example.com');
    expect(serializedLogs).not.toContain('SELECT id FROM slow_table');
    const slowEvents = capture.events('db.query.slow');
    expect(slowEvents).toHaveLength(1);
    expect(slowEvents[0]?.['label']).toBe('select:slow_table');
    expect(slowEvents[0]?.['inTransaction']).toBe(true);
  });

  it('records errors without swallowing them and fails open if logger throws', async () => {
    const metrics = new DatabaseMetricsRegistry({ slowQueryThresholdMs: 1 });
    const throwingLogger = {
      warn: vi.fn(() => {
        throw new Error('logger broken');
      }),
    };
    const { pool } = createFakePool(async () => {
      throw new Error('db constraint error');
    });

    const db = new Database(pool, {
      metrics,
      logger: throwingLogger as never,
    });

    await expect(db.query('INSERT INTO notes (body) VALUES ($1)', ['x'])).rejects.toThrow(
      'db constraint error',
    );
    const snap = metrics.getSnapshot();
    expect(snap.totalQueries).toBe(1);
    expect(snap.errorCount).toBe(1);
    expect(snap.byOperation['insert:notes']?.errorCount).toBe(1);
  });

  it('bounds cardinality to maxSeries via _other overflow bucket', () => {
    const metrics = new DatabaseMetricsRegistry({ maxSeries: 4 });
    for (let i = 0; i < 10; i++) {
      metrics.recordQuery({ label: `select:table_${i}`, durationMs: 2, success: true });
    }
    const snap = metrics.getSnapshot();
    expect(snap.cardinality.operations).toBeLessThanOrEqual(5);
    expect(snap.byOperation['_other']).toBeDefined();
  });
});
