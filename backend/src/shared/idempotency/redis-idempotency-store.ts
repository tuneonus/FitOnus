import { randomUUID } from 'node:crypto';
import { RedisOperationError, RedisScript, type RedisGateway } from '../redis/redis-gateway.js';
import type { RedisKeyspace } from '../redis/redis-keyspace.js';

/**
 * Claim-or-read in one atomic step. Either this caller creates the record (status in_progress, its token, a lease
 * TTL) or it gets back the record someone else holds. Doing both in one script removes the race in which the other
 * holder releases between a failed claim and a separate read.
 */
export const IDEMPOTENCY_CLAIM = new RedisScript(
  'idempotency_claim',
  `if redis.call('EXISTS', KEYS[1]) == 0 then
  redis.call('HSET', KEYS[1], 'fp', ARGV[1], 'status', 'in_progress', 'token', ARGV[2])
  redis.call('PEXPIRE', KEYS[1], ARGV[3])
  return {1}
end
return {0, redis.call('HGET', KEYS[1], 'fp') or '', redis.call('HGET', KEYS[1], 'status') or '', redis.call('HGET', KEYS[1], 'response') or ''}`,
);

/** Owner-only transition in_progress -> completed, with the result and a retention TTL. */
export const IDEMPOTENCY_COMPLETE = new RedisScript(
  'idempotency_complete',
  `if redis.call('HGET', KEYS[1], 'token') ~= ARGV[1] or redis.call('HGET', KEYS[1], 'status') ~= 'in_progress' then
  return 0
end
redis.call('HSET', KEYS[1], 'status', 'completed', 'response', ARGV[2])
redis.call('HDEL', KEYS[1], 'token')
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1`,
);

/** Owner-only delete of an unfinished claim, so a retry can run at once instead of waiting for the lease. */
export const IDEMPOTENCY_RELEASE = new RedisScript(
  'idempotency_release',
  `if redis.call('HGET', KEYS[1], 'token') == ARGV[1] and redis.call('HGET', KEYS[1], 'status') == 'in_progress' then
  return redis.call('DEL', KEYS[1])
end
return 0`,
);

export interface RedisIdempotencyRef {
  /** Whose key this is (the user id). Part of the hashed key, so one user can never read or block another's. */
  scope: string;
  /** Fixed operation label from code, e.g. "coach.stream". */
  operation: string;
  /** The client's Idempotency-Key. */
  key: string;
}

export type RedisIdempotencyClaim =
  | { kind: 'claimed'; token: string }
  | { kind: 'in_progress'; fingerprintMatches: boolean }
  | { kind: 'completed'; fingerprintMatches: boolean; response: string };

/**
 * Redis-backed idempotency records for work that is NOT a PostgreSQL transaction (currently: streamed coach
 * replies, whose "result" is a sequence of events sent while the work runs).
 *
 * Transactional mutations keep using `IdempotencyService` + `PgIdempotencyStore`: there the stored result commits in
 * the same transaction as the business writes, which Redis cannot offer. Do not swap this in for those.
 *
 * Lifecycle: claim (in_progress, lease TTL) -> complete (completed, retention TTL) or release (deleted). A crashed
 * owner's claim disappears when its lease runs out. Results are opaque strings; callers decide what is stored
 * (the coach stream encrypts its replay).
 */
export class RedisIdempotencyStore {
  constructor(
    private readonly gateway: RedisGateway,
    private readonly keyspace: RedisKeyspace,
  ) {}

  async claim(
    ref: RedisIdempotencyRef,
    fingerprint: string,
    leaseMs: number,
  ): Promise<RedisIdempotencyClaim> {
    const token = randomUUID();
    const reply = await this.gateway.evalScript(
      'idempotency.claim',
      IDEMPOTENCY_CLAIM,
      [this.recordKey(ref)],
      [fingerprint, token, String(leaseMs)],
    );
    if (!Array.isArray(reply) || (reply[0] !== 1 && reply[0] !== 0)) {
      throw new RedisOperationError('idempotency.claim', 'reply');
    }
    if (reply[0] === 1) return { kind: 'claimed', token };

    const [, storedFingerprint, status, response] = reply as [number, unknown, unknown, unknown];
    const fingerprintMatches = storedFingerprint === fingerprint;
    if (status === 'completed' && typeof response === 'string') {
      return { kind: 'completed', fingerprintMatches, response };
    }
    return { kind: 'in_progress', fingerprintMatches };
  }

  /** False when the claim was lost (lease expired and someone else claimed, or it was released). */
  async complete(
    ref: RedisIdempotencyRef,
    token: string,
    response: string,
    retentionMs: number,
  ): Promise<boolean> {
    const reply = await this.gateway.evalScript(
      'idempotency.complete',
      IDEMPOTENCY_COMPLETE,
      [this.recordKey(ref)],
      [token, response, String(retentionMs)],
    );
    return reply === 1;
  }

  async release(ref: RedisIdempotencyRef, token: string): Promise<boolean> {
    const reply = await this.gateway.evalScript(
      'idempotency.release',
      IDEMPOTENCY_RELEASE,
      [this.recordKey(ref)],
      [token],
    );
    return reply === 1;
  }

  private recordKey(ref: RedisIdempotencyRef): string {
    // A newline cannot appear in a user id, so (scope, key) pairs never collide. The whole identifier is HMAC'd,
    // so neither the user id nor the client's key is stored in clear and their length does not matter.
    return this.keyspace.key('idem', ref.operation, `${ref.scope}\n${ref.key}`);
  }
}
