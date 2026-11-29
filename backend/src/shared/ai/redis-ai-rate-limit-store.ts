import type { Logger } from '../logging/logger.js';
import type { RedisGateway } from '../redis/redis-gateway.js';
import type { RedisKeyspace } from '../redis/redis-keyspace.js';
import { defaultRedisMetrics, type RedisMetricsRegistry } from '../redis/redis-metrics.js';
import { RedisWindowCounter } from '../redis/redis-window-counter.js';
import { InMemoryAiRateLimitStore, type AiRateLimitStore, type RateLimitHit } from './ai-rate-limit.js';

/**
 * Shared per-user AI burst counters (the `AiRateLimitStore` port in ai-rate-limit.ts), so a user's burst budget is
 * exact across every API instance instead of N x the limit.
 *
 * Fail-open to this instance's in-memory counters when Redis cannot answer: the burst limit protects capacity,
 * while the hard cap on spend is the daily AI quota, an atomic PostgreSQL counter that Redis does not touch.
 */
export class RedisAiRateLimitStore implements AiRateLimitStore {
  private readonly counter: RedisWindowCounter;
  private readonly fallback = new InMemoryAiRateLimitStore();
  private readonly metrics: RedisMetricsRegistry;
  private degradedLogged = false;

  constructor(
    private readonly deps: {
      gateway: RedisGateway;
      keyspace: RedisKeyspace;
      metrics?: RedisMetricsRegistry;
      logger?: Logger;
    },
  ) {
    this.counter = new RedisWindowCounter(deps.gateway);
    this.metrics = deps.metrics ?? defaultRedisMetrics;
  }

  async hit(key: string, windowMs: number): Promise<RateLimitHit> {
    if (this.deps.gateway.isAvailable()) {
      try {
        const hit = await this.counter.hit(this.deps.keyspace.key('ai-rl', 'burst', key), windowMs);
        this.degradedLogged = false;
        return hit;
      } catch {
        // Counted by the connection's metrics; fall through to the per-instance counter.
      }
    }
    this.metrics.recordFallback('ai_rate_limit');
    if (!this.degradedLogged) {
      this.degradedLogged = true;
      this.deps.logger?.warn(
        'AI burst limiter using per-instance counters while Redis is unavailable (fail-open)',
      );
    }
    return this.fallback.hit(key, windowMs);
  }
}
