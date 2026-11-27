import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import type pg from 'pg';
import type { UnitOfWork } from '../shared/application/unit-of-work.js';
import type { Logger } from '../shared/logging/logger.js';
import { classifySqlQuery, type DatabaseMetricsRegistry, defaultDbMetrics } from './db-metrics.js';

export type QueryResultRow = pg.QueryResultRow;

export interface DatabaseOptions {
  metrics?: DatabaseMetricsRegistry | undefined;
  logger?: Logger | undefined;
  slowQueryThresholdMs?: number | undefined;
}

/** The only query surface repositories receive. */
export interface SqlExecutor {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<pg.QueryResult<R>>;
}

/**
 * Pool wrapper that routes queries to the active transaction client, if any.
 *
 * Repositories never pick a connection themselves, so code running inside
 * `transaction()` cannot accidentally use a second connection outside it.
 */
interface TransactionContext {
  client: pg.PoolClient;
  /** Tail of the per-transaction query chain; one connection runs one query at a time. */
  tail: Promise<unknown>;
}

export class Database implements SqlExecutor {
  private readonly context = new AsyncLocalStorage<TransactionContext>();
  private readonly metrics: DatabaseMetricsRegistry;
  private readonly logger: Logger | undefined;
  private readonly slowQueryThresholdMs: number;

  constructor(
    private readonly pool: pg.Pool,
    options: DatabaseOptions = {},
  ) {
    this.metrics = options.metrics ?? defaultDbMetrics;
    this.logger = options.logger;
    const rawThreshold = options.slowQueryThresholdMs ?? this.metrics.slowQueryThresholdMs;
    this.slowQueryThresholdMs =
      Number.isFinite(rawThreshold) && rawThreshold > 0 ? rawThreshold : this.metrics.slowQueryThresholdMs;
  }

  private async runMeasuredQuery<R extends QueryResultRow>(
    text: string,
    inTransaction: boolean,
    execute: () => Promise<pg.QueryResult<R>>,
  ): Promise<pg.QueryResult<R>> {
    const startedAt = performance.now();
    let success = true;
    try {
      return await execute();
    } catch (error) {
      success = false;
      throw error;
    } finally {
      const durationMs = performance.now() - startedAt;
      try {
        const classified = classifySqlQuery(text);
        const isSlow = durationMs >= this.slowQueryThresholdMs;
        this.metrics.recordQuery({
          label: classified.label,
          durationMs,
          success,
          isSlow,
        });
        if (isSlow) {
          this.logger?.warn(
            {
              event: 'db.query.slow',
              operation: classified.operation,
              target: classified.target,
              label: classified.label,
              durationMs: Math.round(durationMs * 100) / 100,
              thresholdMs: this.slowQueryThresholdMs,
              inTransaction,
              success,
            },
            'Slow database query detected',
          );
        }
      } catch {
        // Fail-open observability: telemetry must never alter or abort database operations.
      }
    }
  }

  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values: readonly unknown[] = [],
  ): Promise<pg.QueryResult<R>> {
    const transaction = this.context.getStore();
    if (!transaction) {
      return this.runMeasuredQuery(text, false, () => this.pool.query<R>(text, [...values]));
    }

    // Concurrent calls inside a transaction (e.g. Promise.all) are queued, not interleaved.
    const result = transaction.tail.then(() =>
      this.runMeasuredQuery(text, true, () => transaction.client.query<R>(text, [...values])),
    );
    transaction.tail = result.catch(() => undefined);
    return result;
  }

  get inTransaction(): boolean {
    return this.context.getStore() !== undefined;
  }

  async transaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.context.getStore()) return work();

    const client = await this.pool.connect();
    const context: TransactionContext = { client, tail: Promise.resolve() };
    let discardClient = false;
    try {
      await client.query('BEGIN');
      const result = await this.context.run(context, work);
      await context.tail;
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await context.tail; // let queued queries settle before ROLLBACK uses the connection
        await client.query('ROLLBACK');
      } catch {
        // The connection is in an unknown state; destroy it instead of returning it to the pool.
        discardClient = true;
      }
      throw error;
    } finally {
      client.release(discardClient);
    }
  }

  /** Readiness probe: resolves when the database answers within `timeoutMs`. */
  async ping(timeoutMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Database ping timed out')), timeoutMs);
    });
    try {
      await Promise.race([this.pool.query('SELECT 1'), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

export class PgUnitOfWork implements UnitOfWork {
  constructor(private readonly database: Database) {}

  run<T>(work: () => Promise<T>): Promise<T> {
    return this.database.transaction(work);
  }
}
