import { hkdfSync } from 'node:crypto';
import type {
  RedisIdempotencyRef,
  RedisIdempotencyStore,
} from '../../../shared/idempotency/redis-idempotency-store.js';
import type { Logger } from '../../../shared/logging/logger.js';
import type { LockHandle, RedisDistributedLock } from '../../../shared/redis/redis-lock.js';
import { defaultRedisMetrics, type RedisMetricsRegistry } from '../../../shared/redis/redis-metrics.js';
import { decryptSecret, encryptSecret } from '../../../shared/security/encryption.js';
import { STREAM_REPLAY_TTL_MS } from '../application/services/in-memory-stream-dedup-store.js';
import type {
  CoachStreamDedupStore,
  StreamDedupBegin,
  StreamDedupLease,
  StreamDedupRequest,
} from '../application/stream-ports.js';
import type { CoachStreamEvent } from '../domain/coach-stream.types.js';

const IDEMPOTENCY_OPERATION = 'coach.stream';
const LOCK_SCOPE = 'coach-stream';
/**
 * How long a claim survives a crashed instance. Python stops a stream at its deadline (AI_BACKEND_TIMEOUT_MS,
 * at most 28 s), so a live stream never comes close; a dead holder blocks retries of that one request for at most this.
 */
export const STREAM_DEDUP_LEASE_MS = 120_000;
/** Replays bigger than this are not stored (the retry then runs again, as after an instance restart today). */
export const MAX_REPLAY_BYTES = 256 * 1024;

/**
 * Encrypts stored replays. A replay is a coach reply, which can describe the member's health, diet and training, so
 * it is never written to Redis in clear (Redis may be a third-party managed service, its memory can be dumped, and
 * it is not where member data is meant to live). AES-256-GCM authenticates as well as hides: a modified record
 * fails to open. The plaintext also carries the record's owner, so a record copied under another user's key is
 * rejected rather than replayed to the wrong member.
 */
export class StreamReplayCipher {
  private readonly key: string;

  constructor(secret: string) {
    // Domain-separated sub-key: the HMAC secret itself is never used directly as an encryption key.
    this.key = Buffer.from(
      hkdfSync('sha256', secret, 'onusfit-redis', 'coach-stream-replay:v1', 32),
    ).toString('hex');
  }

  seal(owner: string, events: readonly CoachStreamEvent[]): string {
    return JSON.stringify(encryptSecret(JSON.stringify({ o: owner, e: events }), this.key));
  }

  /** The events, or null when the record does not decrypt, belongs to someone else or is malformed. */
  open(owner: string, sealed: string): readonly CoachStreamEvent[] | null {
    try {
      const parsed = JSON.parse(decryptSecret(sealed, this.key)) as { o?: unknown; e?: unknown };
      if (parsed.o !== owner || !Array.isArray(parsed.e)) return null;
      const events = parsed.e as unknown[];
      return events.every((event) => typeof (event as { type?: unknown } | null)?.type === 'string')
        ? (events as CoachStreamEvent[])
        : null;
    } catch {
      return null;
    }
  }
}

class RedisIdempotencyLease implements StreamDedupLease {
  readonly backend = 'redis';
  constructor(
    readonly ref: RedisIdempotencyRef,
    readonly token: string,
  ) {}
}

class RedisLockLease implements StreamDedupLease {
  readonly backend = 'redis';
  constructor(readonly handle: LockHandle) {}
}

/**
 * Cluster-wide version of `InMemoryStreamDedupStore`:
 * - Idempotency-Key requests: an atomic idempotency record (claim -> complete with an encrypted replay, or release).
 * - Client-message-id requests (no replay, only "not twice at once"): a distributed lock.
 * Throws `RedisOperationError` from `begin` when Redis fails; `FailoverStreamDedupStore` applies the policy.
 */
export class RedisStreamDedupStore implements CoachStreamDedupStore {
  constructor(
    private readonly deps: {
      idempotency: RedisIdempotencyStore;
      lock: RedisDistributedLock;
      cipher: StreamReplayCipher;
      logger?: Logger;
      leaseMs?: number;
      replayTtlMs?: number;
    },
  ) {}

  async begin(request: StreamDedupRequest): Promise<StreamDedupBegin> {
    const leaseMs = this.deps.leaseMs ?? STREAM_DEDUP_LEASE_MS;
    const idemKey = request.idempotencyKey?.trim();
    if (idemKey) {
      const ref: RedisIdempotencyRef = {
        scope: request.userId,
        operation: IDEMPOTENCY_OPERATION,
        key: idemKey,
      };
      const claim = await this.deps.idempotency.claim(ref, request.digest, leaseMs);
      if (claim.kind === 'claimed')
        return { kind: 'claimed', lease: new RedisIdempotencyLease(ref, claim.token) };
      if (claim.kind === 'in_progress') return { kind: 'in_progress' };
      if (!claim.fingerprintMatches) return { kind: 'key_reused' };
      const events = this.deps.cipher.open(this.owner(ref), claim.response);
      if (events) return { kind: 'replay', events };
      // Unreadable (e.g. the HMAC secret was rotated): refusing is safer than generating a second reply. The record
      // expires with its retention TTL.
      this.deps.logger?.warn('Coach stream replay record could not be opened; answering in-progress');
      return { kind: 'in_progress' };
    }

    const clientMsgId = request.clientMessageId?.trim();
    if (!clientMsgId) return { kind: 'claimed', lease: null };
    const handle = await this.deps.lock.acquire(LOCK_SCOPE, `${request.userId}\n${clientMsgId}`, leaseMs);
    return handle ? { kind: 'claimed', lease: new RedisLockLease(handle) } : { kind: 'in_progress' };
  }

  async finish(
    lease: StreamDedupLease | null,
    completedEvents: readonly CoachStreamEvent[] | null,
  ): Promise<void> {
    try {
      if (lease instanceof RedisLockLease) {
        await this.deps.lock.release(lease.handle);
        return;
      }
      if (!(lease instanceof RedisIdempotencyLease)) return;
      if (completedEvents) {
        const sealed = this.deps.cipher.seal(this.owner(lease.ref), completedEvents);
        if (Buffer.byteLength(sealed, 'utf8') <= MAX_REPLAY_BYTES) {
          await this.deps.idempotency.complete(
            lease.ref,
            lease.token,
            sealed,
            this.deps.replayTtlMs ?? STREAM_REPLAY_TTL_MS,
          );
          return;
        }
      }
      await this.deps.idempotency.release(lease.ref, lease.token);
    } catch {
      // The lease TTL frees the slot; the connection already counted the failure.
      this.deps.logger?.warn(
        'Could not finish coach stream dedup record in Redis; it will expire on its own',
      );
    }
  }

  owns(lease: StreamDedupLease | null): boolean {
    return lease instanceof RedisLockLease || lease instanceof RedisIdempotencyLease;
  }

  private owner(ref: RedisIdempotencyRef): string {
    return `${ref.scope}\n${ref.key}`;
  }
}

/**
 * Redis first; this instance's memory when Redis is unavailable (fail-open). Duplicate protection then only spans
 * one instance until Redis returns, which is the behaviour before Redis existed. Spending stays capped by the
 * PostgreSQL daily AI quota, so this is a cost/UX safeguard, not a security boundary.
 */
export class FailoverStreamDedupStore implements CoachStreamDedupStore {
  private degradedLogged = false;
  private readonly metrics: RedisMetricsRegistry;

  constructor(
    private readonly deps: {
      primary: RedisStreamDedupStore;
      fallback: CoachStreamDedupStore;
      isAvailable: () => boolean;
      metrics?: RedisMetricsRegistry;
      logger?: Logger;
    },
  ) {
    this.metrics = deps.metrics ?? defaultRedisMetrics;
  }

  async begin(request: StreamDedupRequest): Promise<StreamDedupBegin> {
    if (!request.idempotencyKey?.trim() && !request.clientMessageId?.trim())
      return { kind: 'claimed', lease: null };
    if (this.deps.isAvailable()) {
      try {
        const result = await this.deps.primary.begin(request);
        this.degradedLogged = false;
        return result;
      } catch {
        // Counted by the connection; fall back below.
      }
    }
    this.metrics.recordFallback('coach_stream_dedup');
    if (!this.degradedLogged) {
      this.degradedLogged = true;
      this.deps.logger?.warn(
        'Coach stream dedup using per-instance memory while Redis is unavailable (fail-open)',
      );
    }
    return this.deps.fallback.begin(request);
  }

  finish(lease: StreamDedupLease | null, completedEvents: readonly CoachStreamEvent[] | null): Promise<void> {
    // A lease is finished by the store that issued it, even if Redis changed state in between.
    return this.deps.primary.owns(lease)
      ? this.deps.primary.finish(lease, completedEvents)
      : this.deps.fallback.finish(lease, completedEvents);
  }
}
