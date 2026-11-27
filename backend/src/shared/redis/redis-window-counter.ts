import { RedisScript, replyInteger, replyIntegers, type RedisGateway } from './redis-gateway.js';

/**
 * Fixed-window hit counter, the same algorithm as express-rate-limit's MemoryStore and the in-process AI limiter,
 * so moving a limiter to Redis changes where the count lives, not what the limit means.
 *
 * INCR and the expiry run in one script: with separate commands, a crash (or a lost connection) between INCR and
 * PEXPIRE would leave a counter with no TTL that never resets. The script also re-arms a missing TTL on every hit,
 * so a key that somehow lost its expiry recovers on its next use instead of locking a client out forever.
 * The window's end comes from Redis's clock (PTTL), so instances with skewed clocks agree on it.
 */
export const FIXED_WINDOW_HIT = new RedisScript(
  'fixed_window_hit',
  `local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}`,
);

/** Undoes one hit (express-rate-limit's skipFailedRequests); never below zero, never touches the TTL. */
export const FIXED_WINDOW_DECREMENT = new RedisScript(
  'fixed_window_decrement',
  `local current = tonumber(redis.call('GET', KEYS[1]) or '0')
if current > 0 then return redis.call('DECR', KEYS[1]) end
return 0`,
);

export const DELETE_KEY = new RedisScript('delete_key', `return redis.call('DEL', KEYS[1])`);

export interface WindowHit {
  /** Hits in the current window, this one included. */
  count: number;
  /** When the window ends (epoch ms). */
  resetAt: number;
}

export class RedisWindowCounter {
  constructor(private readonly gateway: RedisGateway) {}

  async hit(key: string, windowMs: number, now: number = Date.now()): Promise<WindowHit> {
    const reply = await this.gateway.evalScript(
      'rate_limit.hit',
      FIXED_WINDOW_HIT,
      [key],
      [String(windowMs)],
    );
    const [count = 0, ttlMs = windowMs] = replyIntegers(reply, 2, 'rate_limit.hit');
    return { count, resetAt: now + Math.max(0, ttlMs) };
  }

  async decrement(key: string): Promise<void> {
    replyInteger(
      await this.gateway.evalScript('rate_limit.decrement', FIXED_WINDOW_DECREMENT, [key], []),
      'rate_limit.decrement',
    );
  }

  async reset(key: string): Promise<void> {
    replyInteger(
      await this.gateway.evalScript('rate_limit.reset', DELETE_KEY, [key], []),
      'rate_limit.reset',
    );
  }
}
