import { describe, expect, it } from 'vitest';
import { RedisKeyspace } from '../../../src/shared/redis/redis-keyspace.js';
import { RedisMetricsRegistry, type RedisOperation } from '../../../src/shared/redis/redis-metrics.js';
import { HmacKeyedHasher } from '../../../src/shared/security/hmac-keyed-hasher.js';

const hasher = new HmacKeyedHasher('test-only-hmac-secret-for-keyed-hashing-0123456789');

describe('RedisKeyspace', () => {
  const keyspace = new RedisKeyspace('onusfit:test', hasher);

  it('builds <prefix>:<namespace>:<scope>:<digest> with a fixed-length digest', () => {
    const key = keyspace.key('rl', 'login', '203.0.113.9|asha@example.com');
    expect(key).toMatch(/^onusfit:test:rl:login:[A-Za-z0-9_-]{43}$/);
    expect(keyspace.key('rl', 'login', 'x'.repeat(10_000))).toHaveLength(key.length);
  });

  it('never writes the identifier (e-mail, IP, user id, client key) into the key', () => {
    const key = keyspace.key('rl', 'login', '203.0.113.9|asha@example.com');
    expect(key).not.toContain('asha');
    expect(key).not.toContain('203.0.113.9');
  });

  it('is deterministic per (namespace, scope, identifier) and separates scopes and namespaces', () => {
    const a = keyspace.key('rl', 'login', 'id');
    expect(keyspace.key('rl', 'login', 'id')).toBe(a);
    expect(keyspace.key('rl', 'register', 'id').split(':').pop()).not.toBe(a.split(':').pop());
    expect(keyspace.key('lock', 'login', 'id').split(':').pop()).not.toBe(a.split(':').pop());
  });

  it('differs per HMAC secret, so digests cannot be precomputed without the server secret', () => {
    const other = new RedisKeyspace(
      'onusfit:test',
      new HmacKeyedHasher('another-secret-another-secret-0123456789'),
    );
    expect(other.key('rl', 'login', 'id')).not.toBe(keyspace.key('rl', 'login', 'id'));
  });

  it('rejects scopes that are not fixed code labels', () => {
    expect(() => keyspace.key('rl', 'Login', 'id')).toThrow(/Invalid Redis key scope/);
    expect(() => keyspace.key('rl', 'a:b', 'id')).toThrow(/Invalid Redis key scope/);
    expect(() => keyspace.key('rl', '', 'id')).toThrow(/Invalid Redis key scope/);
  });
});

describe('RedisMetricsRegistry', () => {
  it('counts operations, errors and timeouts per operation with latency summaries', () => {
    const metrics = new RedisMetricsRegistry();
    metrics.recordOperation({ operation: 'rate_limit.hit', durationMs: 2, outcome: 'ok' });
    metrics.recordOperation({
      operation: 'rate_limit.hit',
      durationMs: 501,
      outcome: 'error',
      errorClass: 'timeout',
    });
    metrics.recordOperation({
      operation: 'lock.acquire',
      durationMs: 1,
      outcome: 'error',
      errorClass: 'connection',
    });
    const snap = metrics.getSnapshot();
    expect(snap.totals).toEqual({
      operations: 3,
      errors: 2,
      timeouts: 1,
      errorsByClass: { timeout: 1, connection: 1, reply: 0, other: 0 },
    });
    expect(snap.byOperation['rate_limit.hit']).toMatchObject({ count: 2, errors: 1, timeouts: 1 });
    expect(snap.byOperation['rate_limit.hit']?.latency.count).toBe(2);
  });

  it('keeps cardinality bounded: unknown operation labels are dropped, never stored verbatim', () => {
    const metrics = new RedisMetricsRegistry();
    for (let i = 0; i < 1_000; i += 1) {
      metrics.recordOperation({ operation: `user:${i}` as RedisOperation, durationMs: 1, outcome: 'ok' });
    }
    expect(Object.keys(metrics.getSnapshot().byOperation)).toEqual([]);
  });

  it('tracks availability, pool status, health checks, fallbacks and fail-closed refusals', () => {
    const metrics = new RedisMetricsRegistry();
    expect(metrics.getSnapshot().availability).toMatchObject({ state: 'disabled', available: false });
    expect(metrics.getSnapshot().pool).toEqual({ connections: 0, ready: 0, offlineQueue: false });

    metrics.setState('connecting');
    metrics.setState('ready', new Date('2026-11-26T10:00:00Z'));
    metrics.recordHealthCheck(true, 1.5);
    metrics.recordHealthCheck(false, 0);
    metrics.recordFallback('http_rate_limit');
    metrics.recordFallback('http_rate_limit');
    metrics.recordFailClosed('tool_replay');
    metrics.recordConnectionEvent('reconnecting');

    const snap = metrics.getSnapshot();
    expect(snap.availability).toMatchObject({
      state: 'ready',
      available: true,
      lastStateChangeAt: '2026-11-26T10:00:00.000Z',
      healthChecks: 2,
      healthCheckFailures: 1,
      healthCheckSuccessRate: 0.5,
    });
    expect(snap.pool).toEqual({ connections: 1, ready: 1, offlineQueue: false });
    expect(snap.fallbacks).toEqual({ http_rate_limit: 2 });
    expect(snap.failClosedRejections).toEqual({ tool_replay: 1 });
    expect(snap.connection.reconnectAttempts).toBe(1);

    metrics.reset();
    expect(metrics.getSnapshot().totals.operations).toBe(0);
    expect(metrics.getSnapshot().availability.state).toBe('disabled');
  });
});
