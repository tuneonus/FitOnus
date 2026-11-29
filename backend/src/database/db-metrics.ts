import { LatencyWindow, MAX_LATENCY_SAMPLES, type LatencySummary } from '../shared/metrics/latency-window.js';

export const DEFAULT_SLOW_QUERY_THRESHOLD_MS = 250;
export const MAX_DB_SERIES = 64;
export const DB_OVERFLOW_LABEL = '_other';

export type SqlOperation = 'select' | 'insert' | 'update' | 'delete' | 'cte' | 'tx' | 'other';

export interface SqlClassification {
  readonly operation: SqlOperation;
  readonly target: string;
  readonly label: string;
}

export interface DbOperationMetricsSnapshot {
  readonly count: number;
  readonly errorCount: number;
  readonly slowCount: number;
  readonly latency: LatencySummary;
}

export interface DatabaseMetricsSnapshot {
  readonly persistence: {
    readonly scope: 'process_memory';
    readonly persistent: false;
    readonly resetsOnRestart: true;
    readonly latencyWindowSamples: number;
  };
  readonly totalQueries: number;
  readonly successCount: number;
  readonly errorCount: number;
  readonly slowQueryCount: number;
  readonly poolErrorCount: number;
  readonly slowQueryThresholdMs: number;
  readonly latency: LatencySummary;
  readonly byOperation: Record<string, DbOperationMetricsSnapshot>;
  readonly cardinality: {
    readonly operations: number;
    readonly maxSeries: number;
  };
}

interface DbOpSeries {
  count: number;
  errorCount: number;
  slowCount: number;
  latency: LatencyWindow;
}

const SAFE_IDENTIFIER_RE = /^[a-z_][a-z0-9_]{0,48}$/;

function stripLeadingSqlComments(sql: string): string {
  let remaining = sql.trimStart();
  while (remaining.length > 0) {
    if (remaining.startsWith('--')) {
      const nl = remaining.indexOf('\n');
      remaining = nl >= 0 ? remaining.slice(nl + 1).trimStart() : '';
      continue;
    }
    if (remaining.startsWith('/*')) {
      const end = remaining.indexOf('*/');
      remaining = end >= 0 ? remaining.slice(end + 2).trimStart() : '';
      continue;
    }
    break;
  }
  return remaining;
}

function cleanTargetIdentifier(raw: string | undefined): string {
  if (!raw) return 'unknown';
  const unquoted = raw.replace(/["`]/g, '').toLowerCase();
  const bare = unquoted.includes('.') ? unquoted.split('.').pop() : unquoted;
  return bare && SAFE_IDENTIFIER_RE.test(bare) ? bare : 'unknown';
}

/**
 * Derives a low-cardinality SQL classification (operation + primary table) without inspecting parameters.
 */
export function classifySqlQuery(sqlText: string): SqlClassification {
  const cleaned = stripLeadingSqlComments(sqlText);
  if (!cleaned) {
    return { operation: 'other', target: 'unknown', label: 'other:unknown' };
  }

  const head = cleaned.split(/\s+/, 1)[0]?.toLowerCase() ?? 'other';
  let operation: SqlOperation = 'other';
  if (head === 'select') operation = 'select';
  else if (head === 'insert') operation = 'insert';
  else if (head === 'update') operation = 'update';
  else if (head === 'delete') operation = 'delete';
  else if (head === 'with') operation = 'cte';
  else if (head === 'begin' || head === 'commit' || head === 'rollback') operation = 'tx';

  let rawTarget: string | undefined;
  if (operation === 'insert') {
    rawTarget = /\binsert\s+into\s+([a-z0-9_."`]+)/i.exec(cleaned)?.[1];
  } else if (operation === 'update') {
    rawTarget = /\bupdate\s+([a-z0-9_."`]+)/i.exec(cleaned)?.[1];
  } else if (operation === 'delete') {
    rawTarget = /\bdelete\s+from\s+([a-z0-9_."`]+)/i.exec(cleaned)?.[1];
  } else if (operation === 'select' || operation === 'cte') {
    rawTarget = /\bfrom\s+([a-z0-9_."`]+)/i.exec(cleaned)?.[1];
  }

  const target = operation === 'tx' ? 'transaction' : cleanTargetIdentifier(rawTarget);
  return {
    operation,
    target,
    label: `${operation}:${target}`,
  };
}

/**
 * Bounded-cardinality in-memory collector for PostgreSQL query duration and slow-query tracking.
 */
export class DatabaseMetricsRegistry {
  private readonly maxSeries: number;
  readonly slowQueryThresholdMs: number;
  private overallLatency = new LatencyWindow();
  private totalQueries = 0;
  private successCount = 0;
  private errorCount = 0;
  private slowQueryCount = 0;
  private poolErrorCount = 0;
  private byOperation = new Map<string, DbOpSeries>();

  constructor(options: { maxSeries?: number; slowQueryThresholdMs?: number } = {}) {
    this.maxSeries = Math.max(4, options.maxSeries ?? MAX_DB_SERIES);
    const threshold = options.slowQueryThresholdMs ?? DEFAULT_SLOW_QUERY_THRESHOLD_MS;
    this.slowQueryThresholdMs =
      Number.isFinite(threshold) && threshold > 0 ? threshold : DEFAULT_SLOW_QUERY_THRESHOLD_MS;
  }

  reset(): void {
    this.overallLatency = new LatencyWindow();
    this.totalQueries = 0;
    this.successCount = 0;
    this.errorCount = 0;
    this.slowQueryCount = 0;
    this.poolErrorCount = 0;
    this.byOperation.clear();
  }

  recordPoolError(): void {
    this.poolErrorCount += 1;
  }

  recordQuery(input: { label: string; durationMs: number; success: boolean; isSlow?: boolean }): void {
    const safeDuration = Number.isFinite(input.durationMs) ? Math.max(0, input.durationMs) : 0;
    const isSlow = input.isSlow ?? safeDuration >= this.slowQueryThresholdMs;

    this.totalQueries += 1;
    if (input.success) this.successCount += 1;
    else this.errorCount += 1;
    if (isSlow) this.slowQueryCount += 1;
    this.overallLatency.add(safeDuration);

    const clean = input.label.trim().slice(0, 64) || DB_OVERFLOW_LABEL;
    const key =
      this.byOperation.has(clean) || this.byOperation.size < this.maxSeries ? clean : DB_OVERFLOW_LABEL;
    let series = this.byOperation.get(key);
    if (!series) {
      series = { count: 0, errorCount: 0, slowCount: 0, latency: new LatencyWindow() };
      this.byOperation.set(key, series);
    }
    series.count += 1;
    if (!input.success) series.errorCount += 1;
    if (isSlow) series.slowCount += 1;
    series.latency.add(safeDuration);
  }

  getSnapshot(): DatabaseMetricsSnapshot {
    const byOperation: Record<string, DbOperationMetricsSnapshot> = {};
    for (const [k, s] of this.byOperation.entries()) {
      byOperation[k] = {
        count: s.count,
        errorCount: s.errorCount,
        slowCount: s.slowCount,
        latency: s.latency.summary(),
      };
    }
    return {
      persistence: {
        scope: 'process_memory',
        persistent: false,
        resetsOnRestart: true,
        latencyWindowSamples: MAX_LATENCY_SAMPLES,
      },
      totalQueries: this.totalQueries,
      successCount: this.successCount,
      errorCount: this.errorCount,
      slowQueryCount: this.slowQueryCount,
      poolErrorCount: this.poolErrorCount,
      slowQueryThresholdMs: this.slowQueryThresholdMs,
      latency: this.overallLatency.summary(),
      byOperation,
      cardinality: {
        operations: this.byOperation.size,
        maxSeries: this.maxSeries,
      },
    };
  }
}

export const defaultDbMetrics = new DatabaseMetricsRegistry();
