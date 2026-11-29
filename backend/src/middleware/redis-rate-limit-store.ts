import { MemoryStore, type IncrementResponse, type Options, type Store } from 'express-rate-limit';
import { AppError } from '../shared/errors/app-error.js';
import type { Logger } from '../shared/logging/logger.js';
import type { RedisGateway } from '../shared/redis/redis-gateway.js';
import type { RedisKeyspace } from '../shared/redis/redis-keyspace.js';
import { defaultRedisMetrics, type RedisMetricsRegistry } from '../shared/redis/redis-metrics.js';
import { RedisWindowCounter } from '../shared/redis/redis-window-counter.js';

/**
 * What a limiter does when Redis cannot answer.
 * - `open`: keep limiting with this instance's in-memory counters (the pre-Redis behaviour). The budget becomes
 *   per-instance for the duration of the outage, which is acceptable where the limit protects capacity, not
 *   credentials.
 * - `closed`: refuse the request with 503. For endpoints that guard credentials or one-time codes, where an
 *   unenforced (or N-times larger) budget would make guessing attacks cheaper. Never a silent pass-through.
 */
export type RateLimitFailureMode = 'open' | 'closed';

export const RATE_LIMIT_UNAVAILABLE_MESSAGE = 'This action is temporarily unavailable. Try again shortly.';

export interface RedisRateLimitStoreOptions {
  /** Limiter name; becomes the key scope (e.g. "login"). Fixed in code. */
  name: string;
  failureMode: RateLimitFailureMode;
  gateway: RedisGateway;
  keyspace: RedisKeyspace;
  metrics?: RedisMetricsRegistry;
  logger?: Logger;
}

/**
 * express-rate-limit store whose counters live in Redis, so every API instance shares one budget per client.
 * One store per limiter (express-rate-limit refuses to share a store between limiters).
 */
export class RedisRateLimitStore implements Store {
  /** Counts are shared across instances; tells express-rate-limit's double-count check what to expect. */
  readonly localKeys = false;
  readonly prefix: string;
  private windowMs = 60_000;
  private readonly counter: RedisWindowCounter;
  private readonly fallback = new MemoryStore();
  private readonly metrics: RedisMetricsRegistry;
  private degradedLogged = false;

  constructor(private readonly options: RedisRateLimitStoreOptions) {
    this.prefix = `${options.name}:`;
    this.counter = new RedisWindowCounter(options.gateway);
    this.metrics = options.metrics ?? defaultRedisMetrics;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
    this.fallback.init(options);
  }

  async increment(key: string): Promise<IncrementResponse> {
    if (this.options.gateway.isAvailable()) {
      try {
        const { count, resetAt } = await this.counter.hit(this.redisKey(key), this.windowMs);
        this.degradedLogged = false;
        return { totalHits: count, resetTime: new Date(resetAt) };
      } catch {
        // Classified and counted by the connection; the policy below decides what the request sees.
      }
    }
    return this.degraded(key);
  }

  async decrement(key: string): Promise<void> {
    await this.fallback.decrement(key);
    if (!this.options.gateway.isAvailable()) return;
    // Best effort: a lost decrement only makes the limit marginally stricter until the window ends.
    await this.counter.decrement(this.redisKey(key)).catch(() => undefined);
  }

  async resetKey(key: string): Promise<void> {
    await this.fallback.resetKey(key);
    if (!this.options.gateway.isAvailable()) return;
    await this.counter.reset(this.redisKey(key)).catch(() => undefined);
  }

  shutdown(): void {
    this.fallback.shutdown();
  }

  private async degraded(key: string): Promise<IncrementResponse> {
    if (this.options.failureMode === 'closed') {
      this.metrics.recordFailClosed('http_rate_limit');
      this.logDegradedOnce('Rate limiter refusing requests while Redis is unavailable (fail-closed)');
      throw new AppError('unavailable', 'SERVICE_UNAVAILABLE', RATE_LIMIT_UNAVAILABLE_MESSAGE);
    }
    this.metrics.recordFallback('http_rate_limit');
    this.logDegradedOnce('Rate limiter using per-instance counters while Redis is unavailable (fail-open)');
    return this.fallback.increment(key);
  }

  /**
   * One line per limiter per outage, not one per request. Fail-closed is logged at error level because members are
   * being refused (they cannot sign in); fail-open at warn because requests are still served and limited.
   */
  private logDegradedOnce(message: string): void {
    if (this.degradedLogged) return;
    this.degradedLogged = true;
    const fields = { limiter: this.options.name, failureMode: this.options.failureMode };
    if (this.options.failureMode === 'closed') this.options.logger?.error(fields, message);
    else this.options.logger?.warn(fields, message);
  }

  private redisKey(key: string): string {
    return this.options.keyspace.key('rl', this.options.name, key);
  }
}
