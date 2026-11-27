import { AppError } from '../errors/app-error.js';
import type { Logger } from '../logging/logger.js';
import { RedisScript, replyInteger, type RedisGateway } from './redis-gateway.js';
import type { RedisKeyspace } from './redis-keyspace.js';
import { defaultRedisMetrics, type RedisComponent, type RedisMetricsRegistry } from './redis-metrics.js';

/** Remembers a token id until the token expires: 1 = first use, 0 = replay. */
export const TOKEN_FIRST_USE = new RedisScript(
  'token_first_use',
  `if redis.call('SET', KEYS[1], '1', 'NX', 'PX', ARGV[1]) then return 1 end
return 0`,
);

/** Kept slightly longer than the token itself, so a token still accepted under clock skew cannot be replayed. */
const CLOCK_SKEW_MARGIN_MS = 5_000;

/**
 * Cluster-wide single-use check for short-lived signed tokens (their `jti`). The record lives exactly as long as
 * the token could still verify, so memory use is bounded by the token issue rate x lifetime.
 */
export class RedisOneTimeTokenGuard {
  constructor(
    private readonly gateway: RedisGateway,
    private readonly keyspace: RedisKeyspace,
    private readonly scope: string,
  ) {}

  isAvailable(): boolean {
    return this.gateway.isAvailable();
  }

  /** True on first use. Throws `RedisOperationError` when Redis cannot answer (callers must then refuse). */
  async firstUse(tokenId: string, expiresAtSeconds: number, nowMs: number = Date.now()): Promise<boolean> {
    const ttlMs = Math.max(1_000, Math.ceil(expiresAtSeconds * 1_000 - nowMs) + CLOCK_SKEW_MARGIN_MS);
    const key = this.keyspace.key('jti', this.scope, tokenId);
    const reply = await this.gateway.evalScript('replay.check', TOKEN_FIRST_USE, [key], [String(ttlMs)]);
    return replyInteger(reply, 'replay.check') === 1;
  }
}

/** Port used by token-verifying middleware: true on a token id's first use, false on replay. */
export interface TokenReplayGuard {
  checkAndStore(tokenId: string, expiresAtSeconds: number): Promise<boolean>;
}

export const TOKEN_REPLAY_UNAVAILABLE_MESSAGE = 'Service token verification is temporarily unavailable.';

/**
 * Replay protection shared by every instance, failing CLOSED. Accepting a token without being able to tell whether
 * another instance already accepted it would silently turn single-use tokens into multi-use ones, so when Redis
 * cannot answer the request is refused with 503 (the AI backend treats a failed tool call as "no data" and the
 * coach still answers). The local cache is checked first: it is free and catches same-instance replays.
 */
export class ClusterTokenReplayGuard implements TokenReplayGuard {
  private refusingLogged = false;
  private readonly metrics: RedisMetricsRegistry;

  constructor(
    private readonly deps: {
      redis: RedisOneTimeTokenGuard;
      local: { checkAndStore(tokenId: string, expiresAtSeconds: number): boolean };
      component: RedisComponent;
      metrics?: RedisMetricsRegistry;
      logger?: Logger;
    },
  ) {
    this.metrics = deps.metrics ?? defaultRedisMetrics;
  }

  async checkAndStore(tokenId: string, expiresAtSeconds: number): Promise<boolean> {
    if (!this.deps.local.checkAndStore(tokenId, expiresAtSeconds)) return false;
    if (this.deps.redis.isAvailable()) {
      try {
        const first = await this.deps.redis.firstUse(tokenId, expiresAtSeconds);
        this.refusingLogged = false;
        return first;
      } catch {
        // Counted by the connection; refuse below.
      }
    }
    this.metrics.recordFailClosed(this.deps.component);
    if (!this.refusingLogged) {
      this.refusingLogged = true;
      this.deps.logger?.error(
        { component: this.deps.component },
        'Refusing service tokens while Redis is unavailable (replay protection is fail-closed)',
      );
    }
    throw new AppError('unavailable', 'SERVICE_UNAVAILABLE', TOKEN_REPLAY_UNAVAILABLE_MESSAGE);
  }
}
