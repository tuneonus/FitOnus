import type { CoachStreamEvent } from '../../domain/coach-stream.types.js';
import type {
  CoachStreamDedupStore,
  StreamDedupBegin,
  StreamDedupLease,
  StreamDedupRequest,
} from '../stream-ports.js';

export const STREAM_REPLAY_TTL_MS = 5 * 60 * 1000;
const MAX_REPLAY_ENTRIES = 256;

interface CompletedReplayEntry {
  readonly digest: string;
  readonly expiresAt: number;
  readonly events: readonly CoachStreamEvent[];
}

class MemoryLease implements StreamDedupLease {
  readonly backend = 'memory';
  constructor(
    readonly dedupKey: string,
    readonly replayKey: string | null,
    readonly digest: string,
  ) {}
}

/**
 * This process's in-flight set and replay cache (the original implementation). Exact for one instance; with several
 * instances each keeps its own, so it is the fallback behind the Redis store, and the default when Redis is off.
 */
export class InMemoryStreamDedupStore implements CoachStreamDedupStore {
  private readonly inFlightKeys = new Set<string>();
  private readonly completedReplays = new Map<string, CompletedReplayEntry>();

  begin(request: StreamDedupRequest): Promise<StreamDedupBegin> {
    this.pruneExpiredReplays();
    const idemKey = request.idempotencyKey?.trim();
    const clientMsgId = request.clientMessageId?.trim();
    const replayKey = idemKey ? `${request.userId}:idem:${idemKey}` : null;

    if (replayKey) {
      const replay = this.completedReplays.get(replayKey);
      if (replay) {
        return Promise.resolve(
          replay.digest === request.digest
            ? { kind: 'replay', events: replay.events }
            : { kind: 'key_reused' },
        );
      }
    }

    const dedupKey = replayKey ?? (clientMsgId ? `${request.userId}:cid:${clientMsgId}` : null);
    if (!dedupKey) return Promise.resolve({ kind: 'claimed', lease: null });
    if (this.inFlightKeys.has(dedupKey)) return Promise.resolve({ kind: 'in_progress' });
    this.inFlightKeys.add(dedupKey);
    return Promise.resolve({ kind: 'claimed', lease: new MemoryLease(dedupKey, replayKey, request.digest) });
  }

  finish(lease: StreamDedupLease | null, completedEvents: readonly CoachStreamEvent[] | null): Promise<void> {
    if (!(lease instanceof MemoryLease)) return Promise.resolve();
    this.inFlightKeys.delete(lease.dedupKey);
    if (lease.replayKey && completedEvents) {
      this.completedReplays.set(lease.replayKey, {
        digest: lease.digest,
        expiresAt: Date.now() + STREAM_REPLAY_TTL_MS,
        events: completedEvents,
      });
      if (this.completedReplays.size > MAX_REPLAY_ENTRIES) {
        const oldestKey = this.completedReplays.keys().next().value;
        if (oldestKey) this.completedReplays.delete(oldestKey);
      }
    }
    return Promise.resolve();
  }

  private pruneExpiredReplays(): void {
    const now = Date.now();
    for (const [key, entry] of this.completedReplays) {
      if (entry.expiresAt <= now) this.completedReplays.delete(key);
    }
  }
}
