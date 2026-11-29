import { describe, expect, it } from 'vitest';
import { RedisIdempotencyStore } from '../../../src/shared/idempotency/redis-idempotency-store.js';
import { RedisOperationError } from '../../../src/shared/redis/redis-gateway.js';
import { RedisKeyspace } from '../../../src/shared/redis/redis-keyspace.js';
import { RedisDistributedLock } from '../../../src/shared/redis/redis-lock.js';
import { HmacKeyedHasher } from '../../../src/shared/security/hmac-keyed-hasher.js';
import { FakeRedisGateway } from '../../helpers/fake-redis-gateway.js';

const keyspace = new RedisKeyspace(
  'onusfit:test',
  new HmacKeyedHasher('test-only-hmac-secret-0123456789abcdef'),
);

describe('RedisDistributedLock', () => {
  it('grants the lock to exactly one of many concurrent contenders', async () => {
    const gateway = new FakeRedisGateway();
    // Each contender is a separate lock object, as on separate instances.
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        new RedisDistributedLock(gateway, keyspace).acquire('job', 'r1', 10_000),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('uses a unique ownership token per acquisition and a TTL on the key', async () => {
    const gateway = new FakeRedisGateway();
    const lock = new RedisDistributedLock(gateway, keyspace);
    const first = await lock.acquire('job', 'r1', 5_000);
    await lock.release(first!);
    const second = await lock.acquire('job', 'r1', 5_000);
    expect(first!.token).not.toBe(second!.token);
    expect(gateway.pttl(second!.key)).toBe(5_000);
    expect(gateway.rawValue(second!.key)).toBe(second!.token);
  });

  it('release only frees the lock of its owner (no unsafe DEL)', async () => {
    const gateway = new FakeRedisGateway();
    const lock = new RedisDistributedLock(gateway, keyspace);
    const owner = await lock.acquire('job', 'r1', 5_000);
    const impostor = { key: owner!.key, token: 'not-the-owner' };
    await expect(lock.release(impostor)).resolves.toBe(false);
    await expect(lock.acquire('job', 'r1', 5_000)).resolves.toBeNull();
    await expect(lock.release(owner!)).resolves.toBe(true);
    await expect(lock.acquire('job', 'r1', 5_000)).resolves.not.toBeNull();
  });

  it('recovers from a crashed holder when the TTL expires, and the stale holder cannot release the new lock', async () => {
    const gateway = new FakeRedisGateway();
    const lock = new RedisDistributedLock(gateway, keyspace);
    const crashed = await lock.acquire('job', 'r1', 1_000);
    gateway.advance(1_000);
    const next = await lock.acquire('job', 'r1', 1_000);
    expect(next).not.toBeNull();
    await expect(lock.release(crashed!)).resolves.toBe(false);
    await expect(lock.acquire('job', 'r1', 1_000)).resolves.toBeNull();
  });

  it('isolates resources and rejects invalid TTLs', async () => {
    const lock = new RedisDistributedLock(new FakeRedisGateway(), keyspace);
    expect(await lock.acquire('job', 'r1', 1_000)).not.toBeNull();
    expect(await lock.acquire('job', 'r2', 1_000)).not.toBeNull();
    await expect(lock.acquire('job', 'r3', 0)).rejects.toThrow(RangeError);
    await expect(lock.acquire('job', 'r3', 1.5)).rejects.toThrow(RangeError);
  });

  it('surfaces Redis failures to the caller instead of pretending the lock was taken', async () => {
    const gateway = new FakeRedisGateway();
    gateway.failWith = 'connection';
    await expect(
      new RedisDistributedLock(gateway, keyspace).acquire('job', 'r1', 1_000),
    ).rejects.toBeInstanceOf(RedisOperationError);
  });
});

describe('RedisIdempotencyStore', () => {
  const ref = { scope: 'user-1', operation: 'coach.stream', key: 'idem-abc' };

  it('claims atomically: one winner among concurrent requests, the rest see in_progress', async () => {
    const gateway = new FakeRedisGateway();
    const results = await Promise.all(
      Array.from({ length: 25 }, () =>
        new RedisIdempotencyStore(gateway, keyspace).claim(ref, 'fp-1', 60_000),
      ),
    );
    expect(results.filter((r) => r.kind === 'claimed')).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'in_progress')).toHaveLength(24);
  });

  it('completes, then replays the stored response only for the same fingerprint', async () => {
    const gateway = new FakeRedisGateway();
    const store = new RedisIdempotencyStore(gateway, keyspace);
    const claim = await store.claim(ref, 'fp-1', 60_000);
    if (claim.kind !== 'claimed') throw new Error('expected claim');
    await expect(store.complete(ref, claim.token, 'stored-result', 300_000)).resolves.toBe(true);

    await expect(store.claim(ref, 'fp-1', 60_000)).resolves.toEqual({
      kind: 'completed',
      fingerprintMatches: true,
      response: 'stored-result',
    });
    await expect(store.claim(ref, 'fp-2', 60_000)).resolves.toMatchObject({
      kind: 'completed',
      fingerprintMatches: false,
    });
  });

  it('uses the lease TTL while running and the retention TTL once completed', async () => {
    const gateway = new FakeRedisGateway();
    const store = new RedisIdempotencyStore(gateway, keyspace);
    const claim = await store.claim(ref, 'fp-1', 60_000);
    const [key] = gateway.keys();
    expect(gateway.pttl(key!)).toBe(60_000);
    if (claim.kind !== 'claimed') throw new Error('expected claim');
    await store.complete(ref, claim.token, 'r', 300_000);
    expect(gateway.pttl(key!)).toBe(300_000);
    expect((gateway.rawValue(key!) as Map<string, string>).has('token')).toBe(false);
  });

  it('release lets a retry run at once; a non-owner can neither release nor complete', async () => {
    const gateway = new FakeRedisGateway();
    const store = new RedisIdempotencyStore(gateway, keyspace);
    const claim = await store.claim(ref, 'fp-1', 60_000);
    if (claim.kind !== 'claimed') throw new Error('expected claim');
    await expect(store.release(ref, 'someone-else')).resolves.toBe(false);
    await expect(store.complete(ref, 'someone-else', 'x', 1_000)).resolves.toBe(false);
    await expect(store.release(ref, claim.token)).resolves.toBe(true);
    await expect(store.claim(ref, 'fp-1', 60_000)).resolves.toMatchObject({ kind: 'claimed' });
  });

  it('recovers from a crashed owner: the lease expires and a retry can claim; the old owner can no longer complete', async () => {
    const gateway = new FakeRedisGateway();
    const store = new RedisIdempotencyStore(gateway, keyspace);
    const crashed = await store.claim(ref, 'fp-1', 1_000);
    if (crashed.kind !== 'claimed') throw new Error('expected claim');
    gateway.advance(1_000);
    const retry = await store.claim(ref, 'fp-1', 1_000);
    expect(retry.kind).toBe('claimed');
    await expect(store.complete(ref, crashed.token, 'late', 1_000)).resolves.toBe(false);
  });

  it('isolates users: the same client key under another user is independent', async () => {
    const gateway = new FakeRedisGateway();
    const store = new RedisIdempotencyStore(gateway, keyspace);
    await store.claim(ref, 'fp-1', 60_000);
    await expect(store.claim({ ...ref, scope: 'user-2' }, 'fp-1', 60_000)).resolves.toMatchObject({
      kind: 'claimed',
    });
    expect(gateway.keys().join()).not.toContain('user-1');
    expect(gateway.keys().join()).not.toContain('idem-abc');
  });
});
