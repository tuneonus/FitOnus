import { describe, expect, it, vi } from 'vitest';
import { InMemoryStreamDedupStore } from '../../../src/modules/coach/application/services/in-memory-stream-dedup-store.js';
import type { UserContextRepository } from '../../../src/modules/coach/application/ports.js';
import type {
  CoachChatStreamRequest,
  CoachChatStreamService,
} from '../../../src/modules/coach/application/stream-ports.js';
import { StreamCoachChatUseCase } from '../../../src/modules/coach/application/use-cases/stream-coach-chat.js';
import type { CoachStreamEvent } from '../../../src/modules/coach/domain/coach-stream.types.js';
import type { UserFitnessContext } from '../../../src/modules/coach/domain/coach.types.js';
import {
  FailoverStreamDedupStore,
  MAX_REPLAY_BYTES,
  RedisStreamDedupStore,
  StreamReplayCipher,
} from '../../../src/modules/coach/infrastructure/redis-stream-dedup-store.js';
import { RedisIdempotencyStore } from '../../../src/shared/idempotency/redis-idempotency-store.js';
import { RedisKeyspace } from '../../../src/shared/redis/redis-keyspace.js';
import { RedisDistributedLock } from '../../../src/shared/redis/redis-lock.js';
import { RedisMetricsRegistry } from '../../../src/shared/redis/redis-metrics.js';
import { HmacKeyedHasher } from '../../../src/shared/security/hmac-keyed-hasher.js';
import { allowAllAiUsageGate } from '../../helpers/ai-usage-gate.js';
import { FakeRedisGateway } from '../../helpers/fake-redis-gateway.js';

const SECRET = 'test-only-hmac-secret-0123456789abcdef';
const keyspace = new RedisKeyspace('onusfit:test', new HmacKeyedHasher(SECRET));
const HEALTH_TEXT = 'Your resting heart rate of 54 bpm and the knee injury mean we keep squats light.';

const events = (text = HEALTH_TEXT): CoachStreamEvent[] => [
  { type: 'start', traceId: 't', seq: 1, timestamp: '2026-11-26T00:00:00Z' } as CoachStreamEvent,
  {
    type: 'delta',
    traceId: 't',
    seq: 2,
    textDelta: text,
    timestamp: '2026-11-26T00:00:01Z',
  } as CoachStreamEvent,
];

/** One API instance's dedup store: its own memory fallback, sharing `gateway` with its peers. */
function instanceStore(gateway: FakeRedisGateway, metrics = new RedisMetricsRegistry()) {
  const primary = new RedisStreamDedupStore({
    idempotency: new RedisIdempotencyStore(gateway, keyspace),
    lock: new RedisDistributedLock(gateway, keyspace),
    cipher: new StreamReplayCipher(SECRET),
  });
  return new FailoverStreamDedupStore({
    primary,
    fallback: new InMemoryStreamDedupStore(),
    isAvailable: () => gateway.isAvailable(),
    metrics,
  });
}

const idemRequest = { userId: 'user-1', idempotencyKey: 'idem-1', digest: 'digest-1' };

describe('Redis stream dedup across instances', () => {
  it('replays a completed stream on ANOTHER instance without regenerating it', async () => {
    const gateway = new FakeRedisGateway();
    const a = instanceStore(gateway);
    const b = instanceStore(gateway);

    const begun = await a.begin(idemRequest);
    if (begun.kind !== 'claimed') throw new Error('expected claim');
    await expect(b.begin(idemRequest)).resolves.toEqual({ kind: 'in_progress' });
    await a.finish(begun.lease, events());

    await expect(b.begin(idemRequest)).resolves.toEqual({ kind: 'replay', events: events() });
    await expect(b.begin({ ...idemRequest, digest: 'different-message' })).resolves.toEqual({
      kind: 'key_reused',
    });
  });

  it('releases the claim when the stream did not complete, so a retry runs at once', async () => {
    const gateway = new FakeRedisGateway();
    const a = instanceStore(gateway);
    const b = instanceStore(gateway);
    const begun = await a.begin(idemRequest);
    if (begun.kind !== 'claimed') throw new Error('expected claim');
    await a.finish(begun.lease, null);
    await expect(b.begin(idemRequest)).resolves.toMatchObject({ kind: 'claimed' });
  });

  it('guards client-message-id streams with a lock: one at a time across instances, freed on finish', async () => {
    const gateway = new FakeRedisGateway();
    const a = instanceStore(gateway);
    const b = instanceStore(gateway);
    const req = { userId: 'user-1', clientMessageId: 'cid-1', digest: 'd' };
    const begun = await a.begin(req);
    if (begun.kind !== 'claimed') throw new Error('expected claim');
    await expect(b.begin(req)).resolves.toEqual({ kind: 'in_progress' });
    await a.finish(begun.lease, events());
    await expect(b.begin(req)).resolves.toMatchObject({ kind: 'claimed' });
    expect(gateway.keys().every((k) => k.includes(':lock:coach-stream:'))).toBe(true);
  });

  it('does not touch Redis for requests without any key', async () => {
    const gateway = new FakeRedisGateway();
    await expect(instanceStore(gateway).begin({ userId: 'u', digest: 'd' })).resolves.toEqual({
      kind: 'claimed',
      lease: null,
    });
    expect(gateway.calls).toHaveLength(0);
  });

  it('isolates users: another user with the same idempotency key is independent', async () => {
    const gateway = new FakeRedisGateway();
    const store = instanceStore(gateway);
    await store.begin(idemRequest);
    await expect(store.begin({ ...idemRequest, userId: 'user-2' })).resolves.toMatchObject({
      kind: 'claimed',
    });
  });
});

describe('replay storage security', () => {
  async function completed(gateway: FakeRedisGateway) {
    const store = instanceStore(gateway);
    const begun = await store.begin(idemRequest);
    if (begun.kind !== 'claimed') throw new Error('expected claim');
    await store.finish(begun.lease, events());
    const [key] = gateway.keys();
    return { store, key: key! };
  }

  it('stores the replay encrypted: no reply text, user id or client key in Redis', async () => {
    const gateway = new FakeRedisGateway();
    const { key } = await completed(gateway);
    const stored = JSON.stringify([...(gateway.rawValue(key) as Map<string, string>)]);
    expect(stored).not.toContain('resting heart rate');
    expect(stored).not.toContain('knee');
    expect(key).not.toContain('user-1');
    expect(key).not.toContain('idem-1');
    expect(stored).toMatch(/ciphertext/);
  });

  it('refuses (in_progress) instead of replaying a tampered record', async () => {
    const gateway = new FakeRedisGateway();
    const { store, key } = await completed(gateway);
    const sealed = JSON.parse((gateway.rawValue(key) as Map<string, string>).get('response')!) as Record<
      string,
      string
    >;
    const original = sealed.ciphertext!;
    // Flip the first hex digit to a value it is guaranteed not to have.
    sealed.ciphertext = `${original[0] === 'a' ? 'b' : 'a'}${original.slice(1)}`;
    gateway.setHashField(key, 'response', JSON.stringify(sealed));
    await expect(store.begin(idemRequest)).resolves.toEqual({ kind: 'in_progress' });
  });

  it("never replays one user's record to another even if the record is copied under their key", async () => {
    const gateway = new FakeRedisGateway();
    const { store, key } = await completed(gateway);
    const victimKey = keyspace.key('idem', 'coach.stream', 'user-2\nidem-1');
    gateway.copyKey(key, victimKey);
    await expect(store.begin({ ...idemRequest, userId: 'user-2' })).resolves.toEqual({ kind: 'in_progress' });
  });

  it('cannot be opened with a different server secret', () => {
    const sealed = new StreamReplayCipher(SECRET).seal('owner', events());
    expect(new StreamReplayCipher('another-secret-another-secret-0123').open('owner', sealed)).toBeNull();
    expect(new StreamReplayCipher(SECRET).open('owner', sealed)).toEqual(events());
  });

  it('does not store oversized replays (bounded memory); the retry simply runs again', async () => {
    const gateway = new FakeRedisGateway();
    const store = instanceStore(gateway);
    const begun = await store.begin(idemRequest);
    if (begun.kind !== 'claimed') throw new Error('expected claim');
    await store.finish(begun.lease, events('x'.repeat(MAX_REPLAY_BYTES)));
    expect(gateway.keys()).toEqual([]);
  });
});

describe('Redis unavailable', () => {
  it('fails open to per-instance memory and records the fallback', async () => {
    const gateway = new FakeRedisGateway();
    const metrics = new RedisMetricsRegistry();
    const store = instanceStore(gateway, metrics);
    gateway.available = false;

    const begun = await store.begin(idemRequest);
    expect(begun.kind).toBe('claimed');
    await expect(store.begin(idemRequest)).resolves.toEqual({ kind: 'in_progress' });
    if (begun.kind === 'claimed') await store.finish(begun.lease, events());
    await expect(store.begin(idemRequest)).resolves.toEqual({ kind: 'replay', events: events() });
    expect(metrics.getSnapshot().fallbacks.coach_stream_dedup).toBe(3);
  });

  it('finishes a Redis lease even if Redis fails meanwhile (never throws; the lease TTL cleans up)', async () => {
    const gateway = new FakeRedisGateway();
    const store = instanceStore(gateway);
    const begun = await store.begin(idemRequest);
    if (begun.kind !== 'claimed') throw new Error('expected claim');
    gateway.failWith = 'connection';
    await expect(store.finish(begun.lease, events())).resolves.toBeUndefined();
    gateway.failWith = null;
    gateway.advance(120_000);
    await expect(store.begin(idemRequest)).resolves.toMatchObject({ kind: 'claimed' });
  });

  it('falls back when a command fails mid-request (e.g. timeout)', async () => {
    const gateway = new FakeRedisGateway();
    const store = instanceStore(gateway);
    gateway.failNextCalls = 1;
    await expect(store.begin(idemRequest)).resolves.toMatchObject({ kind: 'claimed' });
  });
});

describe('StreamCoachChatUseCase with the shared store', () => {
  const context = { profile: {}, recentWorkouts: [], activeGoals: [] } as unknown as UserFitnessContext;

  function useCase(gateway: FakeRedisGateway, streamReply: CoachChatStreamService['streamReply']) {
    const userContextRepo: UserContextRepository = { getUserFitnessContext: () => Promise.resolve(context) };
    return new StreamCoachChatUseCase({
      userContextRepo,
      streamService: { streamReply },
      aiUsageGate: allowAllAiUsageGate(),
      streamingEnabled: true,
      dedupStore: instanceStore(gateway),
    });
  }

  it('a retry on another instance is replayed and the model is called once', async () => {
    const gateway = new FakeRedisGateway();
    const streamReply = vi.fn(
      async (_req: CoachChatStreamRequest, onEvent: (e: CoachStreamEvent) => Promise<void>) => {
        await onEvent({ type: 'start', traceId: 't', seq: 1, timestamp: 'x' } as CoachStreamEvent);
        await onEvent({
          type: 'delta',
          traceId: 't',
          seq: 2,
          textDelta: 'Hello',
          timestamp: 'x',
        } as CoachStreamEvent);
        await onEvent({
          type: 'complete',
          traceId: 't',
          seq: 3,
          response: { text: 'Hello', blocks: [], sources: [], followUps: [] },
          timestamp: 'x',
        } as unknown as CoachStreamEvent);
      },
    );
    const instanceA = useCase(gateway, streamReply);
    const instanceB = useCase(gateway, streamReply);
    const input = { userId: 'user-1', message: 'How do I start?', idempotencyKey: 'k-1' };

    const seenA: CoachStreamEvent[] = [];
    await instanceA.execute(input, { onEvent: async (e) => void seenA.push(e) });
    const seenB: CoachStreamEvent[] = [];
    await instanceB.execute(input, { onEvent: async (e) => void seenB.push(e) });

    expect(streamReply).toHaveBeenCalledTimes(1);
    expect(seenB).toEqual(seenA);
    await expect(
      instanceB.execute({ ...input, message: 'Different' }, { onEvent: () => Promise.resolve() }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('a concurrent duplicate on another instance gets 409 IDEMPOTENCY_REQUEST_IN_PROGRESS', async () => {
    const gateway = new FakeRedisGateway();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const instanceA = useCase(gateway, () => blocked);
    const instanceB = useCase(gateway, () => Promise.resolve());
    const input = { userId: 'user-1', message: 'Hi', idempotencyKey: 'k-2' };

    const running = instanceA.execute(input, { onEvent: () => Promise.resolve() });
    await vi.waitFor(() => expect(gateway.keys()).toHaveLength(1));
    await expect(instanceB.execute(input, { onEvent: () => Promise.resolve() })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
    });
    release();
    await running;
  });
});
