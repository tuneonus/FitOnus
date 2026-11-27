import { LatencyWindow, MAX_LATENCY_SAMPLES, type LatencySummary } from '../metrics/latency-window.js';

/**
 * Every Redis call is labelled with one of these. A closed set (never a key, user id or command argument), so the
 * number of series is fixed no matter how much traffic flows through.
 */
export const REDIS_OPERATIONS = [
  'ping',
  'rate_limit.hit',
  'rate_limit.decrement',
  'rate_limit.reset',
  'lock.acquire',
  'lock.release',
  'idempotency.claim',
  'idempotency.find',
  'idempotency.complete',
  'idempotency.release',
  'replay.check',
  'semantic_cache.get',
  'semantic_cache.set',
  'semantic_cache.delete',
] as const;
export type RedisOperation = (typeof REDIS_OPERATIONS)[number];

/** The features that depend on Redis. Fallback and fail-closed counters are kept per component. */
export const REDIS_COMPONENTS = [
  'http_rate_limit',
  'ai_rate_limit',
  'coach_stream_dedup',
  'tool_replay',
  'semantic_cache',
] as const;
export type RedisComponent = (typeof REDIS_COMPONENTS)[number];

export type RedisErrorClass = 'timeout' | 'connection' | 'reply' | 'other';

/** `disabled`: REDIS_URL is not set. `connecting`: first connection not made yet. */
export type RedisConnectionState = 'disabled' | 'connecting' | 'ready' | 'reconnecting' | 'closed';

export interface RedisOperationSnapshot {
  readonly count: number;
  readonly errors: number;
  readonly timeouts: number;
  readonly latency: LatencySummary;
}

export interface RedisMetricsSnapshot {
  readonly persistence: {
    readonly scope: 'process_memory';
    readonly persistent: false;
    readonly resetsOnRestart: true;
    readonly latencyWindowSamples: number;
  };
  readonly availability: {
    readonly state: RedisConnectionState;
    readonly available: boolean;
    readonly lastStateChangeAt: string | null;
    readonly healthChecks: number;
    readonly healthCheckFailures: number;
    /** Successful health checks / all health checks since start; null before the first check. */
    readonly healthCheckSuccessRate: number | null;
    readonly healthCheckLatency: LatencySummary;
  };
  /**
   * One multiplexed connection: Redis executes commands on a single thread, so pipelining every non-blocking
   * command over one socket is the recommended "pool" for this workload (see docs/redis.md).
   */
  readonly pool: {
    readonly connections: number;
    readonly ready: number;
    readonly offlineQueue: false;
  };
  readonly connection: {
    readonly connects: number;
    readonly readyEvents: number;
    readonly reconnectAttempts: number;
    readonly connectionErrors: number;
  };
  readonly totals: {
    readonly operations: number;
    readonly errors: number;
    readonly timeouts: number;
    readonly errorsByClass: Record<RedisErrorClass, number>;
  };
  readonly byOperation: Partial<Record<RedisOperation, RedisOperationSnapshot>>;
  /** Requests served by the in-process fallback because Redis was unavailable (fail-open components). */
  readonly fallbacks: Partial<Record<RedisComponent, number>>;
  /** Requests refused because Redis was unavailable (fail-closed components). */
  readonly failClosedRejections: Partial<Record<RedisComponent, number>>;
}

interface OperationSeries {
  count: number;
  errors: number;
  timeouts: number;
  latency: LatencyWindow;
}

const OPERATIONS = new Set<string>(REDIS_OPERATIONS);
const COMPONENTS = new Set<string>(REDIS_COMPONENTS);

/** Bounded-cardinality, process-local Redis metrics (same model as the Phase 01 AI and database registries). */
export class RedisMetricsRegistry {
  private state: RedisConnectionState = 'disabled';
  private lastStateChangeAt: Date | null = null;
  private healthChecks = 0;
  private healthCheckFailures = 0;
  private healthLatency = new LatencyWindow();
  private connects = 0;
  private readyEvents = 0;
  private reconnectAttempts = 0;
  private connectionErrors = 0;
  private errorsByClass: Record<RedisErrorClass, number> = { timeout: 0, connection: 0, reply: 0, other: 0 };
  private readonly operations = new Map<RedisOperation, OperationSeries>();
  private readonly fallbacks = new Map<RedisComponent, number>();
  private readonly failClosed = new Map<RedisComponent, number>();

  reset(): void {
    this.state = 'disabled';
    this.lastStateChangeAt = null;
    this.healthChecks = 0;
    this.healthCheckFailures = 0;
    this.healthLatency = new LatencyWindow();
    this.connects = 0;
    this.readyEvents = 0;
    this.reconnectAttempts = 0;
    this.connectionErrors = 0;
    this.errorsByClass = { timeout: 0, connection: 0, reply: 0, other: 0 };
    this.operations.clear();
    this.fallbacks.clear();
    this.failClosed.clear();
  }

  setState(state: RedisConnectionState, now: Date = new Date()): void {
    if (state === this.state) return;
    this.state = state;
    this.lastStateChangeAt = now;
  }

  recordConnectionEvent(event: 'connect' | 'ready' | 'reconnecting' | 'error'): void {
    if (event === 'connect') this.connects += 1;
    else if (event === 'ready') this.readyEvents += 1;
    else if (event === 'reconnecting') this.reconnectAttempts += 1;
    else this.connectionErrors += 1;
  }

  recordOperation(input: {
    operation: RedisOperation;
    durationMs: number;
    outcome: 'ok' | 'error';
    errorClass?: RedisErrorClass;
  }): void {
    // Labels come from a closed set; anything else is a programming error and is folded, never stored verbatim.
    if (!OPERATIONS.has(input.operation)) return;
    let series = this.operations.get(input.operation);
    if (!series) {
      series = { count: 0, errors: 0, timeouts: 0, latency: new LatencyWindow() };
      this.operations.set(input.operation, series);
    }
    series.count += 1;
    series.latency.add(Number.isFinite(input.durationMs) ? Math.max(0, input.durationMs) : 0);
    if (input.outcome === 'error') {
      const errorClass = input.errorClass ?? 'other';
      series.errors += 1;
      if (errorClass === 'timeout') series.timeouts += 1;
      this.errorsByClass[errorClass] += 1;
    }
  }

  recordHealthCheck(ok: boolean, durationMs: number): void {
    this.healthChecks += 1;
    if (!ok) this.healthCheckFailures += 1;
    else this.healthLatency.add(Math.max(0, durationMs));
  }

  recordFallback(component: RedisComponent): void {
    if (COMPONENTS.has(component)) this.fallbacks.set(component, (this.fallbacks.get(component) ?? 0) + 1);
  }

  recordFailClosed(component: RedisComponent): void {
    if (COMPONENTS.has(component)) this.failClosed.set(component, (this.failClosed.get(component) ?? 0) + 1);
  }

  getSnapshot(): RedisMetricsSnapshot {
    let operations = 0;
    let errors = 0;
    let timeouts = 0;
    const byOperation: Partial<Record<RedisOperation, RedisOperationSnapshot>> = {};
    for (const [name, series] of this.operations) {
      operations += series.count;
      errors += series.errors;
      timeouts += series.timeouts;
      byOperation[name] = {
        count: series.count,
        errors: series.errors,
        timeouts: series.timeouts,
        latency: series.latency.summary(),
      };
    }
    const ready = this.state === 'ready';
    return {
      persistence: {
        scope: 'process_memory',
        persistent: false,
        resetsOnRestart: true,
        latencyWindowSamples: MAX_LATENCY_SAMPLES,
      },
      availability: {
        state: this.state,
        available: ready,
        lastStateChangeAt: this.lastStateChangeAt?.toISOString() ?? null,
        healthChecks: this.healthChecks,
        healthCheckFailures: this.healthCheckFailures,
        healthCheckSuccessRate:
          this.healthChecks > 0
            ? Math.round(((this.healthChecks - this.healthCheckFailures) / this.healthChecks) * 10_000) /
              10_000
            : null,
        healthCheckLatency: this.healthLatency.summary(),
      },
      pool: {
        connections: this.state === 'disabled' || this.state === 'closed' ? 0 : 1,
        ready: ready ? 1 : 0,
        offlineQueue: false,
      },
      connection: {
        connects: this.connects,
        readyEvents: this.readyEvents,
        reconnectAttempts: this.reconnectAttempts,
        connectionErrors: this.connectionErrors,
      },
      totals: { operations, errors, timeouts, errorsByClass: { ...this.errorsByClass } },
      byOperation,
      fallbacks: Object.fromEntries(this.fallbacks),
      failClosedRejections: Object.fromEntries(this.failClosed),
    };
  }
}

/** Process-wide registry, like `defaultDbMetrics` and `defaultAiMetrics`. */
export const defaultRedisMetrics = new RedisMetricsRegistry();
