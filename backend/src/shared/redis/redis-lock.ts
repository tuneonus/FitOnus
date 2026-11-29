import { randomUUID } from 'node:crypto';
import { RedisScript, replyInteger, type RedisGateway } from './redis-gateway.js';
import type { RedisKeyspace } from './redis-keyspace.js';

/** `SET key token NX PX ttl`: create-if-absent and expiry in one atomic command. */
export const LOCK_ACQUIRE = new RedisScript(
  'lock_acquire',
  `if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 1 end
return 0`,
);

/**
 * Compare-and-delete. A plain DEL is unsafe: if this holder stalled past its TTL, the lock may already belong to
 * someone else, and DEL would release *their* lock. Deleting only when the stored token is ours, atomically, means
 * a holder can only ever release its own lock.
 */
export const LOCK_RELEASE = new RedisScript(
  'lock_release',
  `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`,
);

export interface LockHandle {
  readonly key: string;
  /** Random per acquisition; proves ownership on release. Never derived from user data. */
  readonly token: string;
}

/**
 * Single-instance Redis mutex with a TTL ("lease").
 *
 * Guarantees: at most one holder per resource at a time, as long as the holder finishes within the TTL; a crashed
 * holder's lock frees itself when the TTL runs out (expiration recovery); release never frees someone else's lock.
 *
 * Deliberately NOT provided: automatic renewal. A background renewal loop keeps extending a lock for a process
 * that may be stuck (GC pause, blocked event loop) and hides the very stalls the TTL exists to bound. Callers pick a
 * TTL longer than the guarded work can take (that work has its own deadline) instead.
 *
 * Use it as an efficiency lock (avoid doing expensive work twice), not as the only correctness guard: a holder that
 * outlives its TTL cannot be stopped. Anything that must never happen twice is also protected in PostgreSQL
 * (constraints, the transactional idempotency table, SKIP LOCKED leases, the atomic AI quota counter).
 */
export class RedisDistributedLock {
  constructor(
    private readonly gateway: RedisGateway,
    private readonly keyspace: RedisKeyspace,
  ) {}

  /** Returns a handle when acquired, null when someone else holds the lock. Throws `RedisOperationError` if Redis fails. */
  async acquire(scope: string, resource: string, ttlMs: number): Promise<LockHandle | null> {
    if (!Number.isInteger(ttlMs) || ttlMs < 1)
      throw new RangeError('Lock TTL must be a positive integer (ms)');
    const key = this.keyspace.key('lock', scope, resource);
    const token = randomUUID();
    const reply = await this.gateway.evalScript('lock.acquire', LOCK_ACQUIRE, [key], [token, String(ttlMs)]);
    return replyInteger(reply, 'lock.acquire') === 1 ? { key, token } : null;
  }

  /** True when this handle still owned the lock and released it; false when it had expired or been taken over. */
  async release(handle: LockHandle): Promise<boolean> {
    const reply = await this.gateway.evalScript('lock.release', LOCK_RELEASE, [handle.key], [handle.token]);
    return replyInteger(reply, 'lock.release') === 1;
  }
}
