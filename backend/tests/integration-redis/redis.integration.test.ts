import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createClient } from '@redis/client';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../../src/middleware/error-handler.js';
import { createRateLimiters } from '../../src/middleware/rate-limit.js';
import { InMemoryStreamDedupStore } from '../../src/modules/coach/application/services/in-memory-stream-dedup-store.js';
import type { CoachStreamEvent } from '../../src/modules/coach/domain/coach-stream.types.js';
import {
  FailoverStreamDedupStore,
  RedisStreamDedupStore,
  StreamReplayCipher,
} from '../../src/modules/coach/infrastructure/redis-stream-dedup-store.js';
import { ToolReplayCache } from '../../src/modules/coach/interface/internal-tools.routes.js';
import { createAiRateLimiter } from '../../src/shared/ai/ai-rate-limit.js';
import { RedisAiRateLimitStore } from '../../src/shared/ai/redis-ai-rate-limit-store.js';
import { RedisIdempotencyStore } from '../../src/shared/idempotency/redis-idempotency-store.js';
import type { RedisConfig } from '../../src/shared/redis/redis-config.js';
import { RedisConnection } from '../../src/shared/redis/redis-connection.js';
import type { RedisGateway } from '../../src/shared/redis/redis-gateway.js';
import { RedisKeyspace } from '../../src/shared/redis/redis-keyspace.js';
import { RedisDistributedLock } from '../../src/shared/redis/redis-lock.js';
import { RedisMetricsRegistry } from '../../src/shared/redis/redis-metrics.js';
import {
  ClusterTokenReplayGuard,
  RedisOneTimeTokenGuard,
} from '../../src/shared/redis/redis-one-time-token-guard.js';
import { RedisWindowCounter } from '../../src/shared/redis/redis-window-counter.js';
import { HmacKeyedHasher } from '../../src/shared/security/hmac-keyed-hasher.js';

const REDIS_URL = process.env.REDIS_TEST_URL?.trim();
const PREFIX = `onusfit:it-${randomUUID().slice(0, 8)}`;
const HMAC_SECRET = 'integration-test-hmac-secret-0123456789';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An app with one fail-closed (login) and one fail-open (devices) limiter, as one API instance would mount them. */
function limitedApp(gateway: RedisGateway, keyspace: RedisKeyspace, metrics?: RedisMetricsRegistry) {
  const limiters = createRateLimiters(
    { windowMs: 60_000, max: 1_000, authMax: 5 },
    { gateway, keyspace, ...(metrics ? { metrics } : {}) },
  );
  const app = express();
  app.use(express.json());
  app.post('/login', limiters.login, (_req, res) => {
    res.json({ ok: true });
  });
  app.post('/devices', limiters.notificationDevices, (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);
  return app;
}

function configFor(url: string, overrides: Partial<RedisConfig> = {}): RedisConfig {
  const parsed = new URL(url);
  return {
    url,
    tls: parsed.protocol === 'rediss:',
    host: parsed.hostname,
    keyPrefix: PREFIX,
    connectTimeoutMs: 2_000,
    commandTimeoutMs: 1_000,
    healthCheckIntervalMs: 60_000,
    maxReconnectDelayMs: 500,
    ...overrides,
  };
}

describe.skipIf(!REDIS_URL)('Redis integration (real server)', () => {
  const metrics = new RedisMetricsRegistry();
  const keyspace = new RedisKeyspace(PREFIX, new HmacKeyedHasher(HMAC_SECRET));
  let connection: RedisConnection;
  let admin: ReturnType<typeof createClient>;

  beforeAll(async () => {
    connection = new RedisConnection(configFor(REDIS_URL!), { metrics });
    expect(await connection.start()).toBe(true);
    admin = createClient({ url: REDIS_URL! });
    admin.on('error', () => undefined);
    await admin.connect();
  });

  afterAll(async () => {
    if (admin?.isReady) {
      for await (const keys of admin.scanIterator({ MATCH: `${PREFIX}:*`, COUNT: 500 })) {
        if (keys.length > 0) await admin.del(keys);
      }
      await admin.close();
    }
    await connection?.stop();
  });

  describe('fixed-window counter (Lua)', () => {
    it('counts 300 concurrent hits exactly once each, with one TTL for the window', async () => {
      const counter = new RedisWindowCounter(connection);
      const key = keyspace.key('rl', 'it', randomUUID());
      const hits = await Promise.all(Array.from({ length: 300 }, () => counter.hit(key, 60_000)));
      expect(hits.map((h) => h.count).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 300 }, (_, i) => i + 1),
      );
      const ttl = await admin.pTTL(key);
      expect(ttl).toBeGreaterThan(55_000);
      expect(ttl).toBeLessThanOrEqual(60_000);
    });

    it('starts a new window after expiry and re-arms a TTL that was removed', async () => {
      const counter = new RedisWindowCounter(connection);
      const key = keyspace.key('rl', 'it', randomUUID());
      await counter.hit(key, 200);
      await counter.hit(key, 200);
      await sleep(300);
      expect((await counter.hit(key, 200)).count).toBe(1);

      await admin.persist(key);
      expect(await admin.pTTL(key)).toBe(-1);
      await counter.hit(key, 5_000);
      expect(await admin.pTTL(key)).toBeGreaterThan(0);
    });

    it('decrement never goes below zero and keeps the TTL', async () => {
      const counter = new RedisWindowCounter(connection);
      const key = keyspace.key('rl', 'it', randomUUID());
      await counter.hit(key, 60_000);
      await counter.decrement(key);
      await counter.decrement(key);
      expect(await admin.get(key)).toBe('0');
      expect(await admin.pTTL(key)).toBeGreaterThan(0);
    });
  });

  it('two app instances share one login budget through real Redis', async () => {
    const makeApp = () => {
      const limiters = createRateLimiters(
        { windowMs: 60_000, max: 1_000, authMax: 3 },
        { gateway: connection, keyspace, metrics },
      );
      const app = express();
      app.use(express.json());
      app.post('/login', limiters.login, (_req, res) => {
        res.json({ ok: true });
      });
      app.use(errorHandler);
      return app;
    };
    const [a, b] = [makeApp(), makeApp()];
    const email = `${randomUUID()}@example.com`;
    const statuses = [];
    for (const app of [a, b, a, b]) statuses.push((await request(app).post('/login').send({ email })).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  describe('distributed lock', () => {
    it('admits exactly one of 100 concurrent contenders', async () => {
      const resource = randomUUID();
      const results = await Promise.all(
        Array.from({ length: 100 }, () =>
          new RedisDistributedLock(connection, keyspace).acquire('it', resource, 10_000),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('only the owner releases, and an expired lock is recoverable', async () => {
      const lock = new RedisDistributedLock(connection, keyspace);
      const resource = randomUUID();
      const held = await lock.acquire('it', resource, 200);
      expect(await lock.release({ key: held!.key, token: 'impostor' })).toBe(false);
      await sleep(300);
      const next = await lock.acquire('it', resource, 5_000);
      expect(next).not.toBeNull();
      expect(await lock.release(held!)).toBe(false);
      expect(await lock.release(next!)).toBe(true);
    });
  });

  describe('idempotency records', () => {
    it('one of 50 concurrent claims wins; completion is replayable; lease expiry frees a crashed claim', async () => {
      const store = new RedisIdempotencyStore(connection, keyspace);
      const ref = { scope: randomUUID(), operation: 'coach.stream', key: 'k' };
      const claims = await Promise.all(Array.from({ length: 50 }, () => store.claim(ref, 'fp', 60_000)));
      const winner = claims.find((c) => c.kind === 'claimed');
      expect(claims.filter((c) => c.kind === 'claimed')).toHaveLength(1);
      if (winner?.kind !== 'claimed') throw new Error('no winner');
      expect(await store.complete(ref, winner.token, 'result', 60_000)).toBe(true);
      expect(await store.claim(ref, 'fp', 60_000)).toEqual({
        kind: 'completed',
        fingerprintMatches: true,
        response: 'result',
      });

      const crashedRef = { ...ref, key: 'crashed' };
      const crashed = await store.claim(crashedRef, 'fp', 200);
      await sleep(300);
      expect((await store.claim(crashedRef, 'fp', 200)).kind).toBe('claimed');
      if (crashed.kind === 'claimed')
        expect(await store.complete(crashedRef, crashed.token, 'x', 1_000)).toBe(false);
    });
  });

  it('token guard accepts a token id once among 50 concurrent presentations', async () => {
    const guard = new RedisOneTimeTokenGuard(connection, keyspace, 'it');
    const jti = randomUUID();
    const exp = Math.floor(Date.now() / 1000) + 30;
    const results = await Promise.all(Array.from({ length: 50 }, () => guard.firstUse(jti, exp)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('recovers from SCRIPT FLUSH (NOSCRIPT) transparently', async () => {
    await admin.scriptFlush();
    const counter = new RedisWindowCounter(connection);
    await expect(counter.hit(keyspace.key('rl', 'it', randomUUID()), 60_000)).resolves.toMatchObject({
      count: 1,
    });
  });

  it('reconnects after the server drops the connection and serves commands again', async () => {
    const before = metrics.getSnapshot().connection.reconnectAttempts;
    await admin.sendCommand(['CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'yes']);
    // The kill reaches the client asynchronously: right after it, the client may still report "ready" on a socket the
    // server already closed (a command then fails with a connection error and its policy applies). So wait for the
    // client to notice the drop first (it starts reconnecting), then for it to be ready again.
    await vi.waitFor(
      () => expect(metrics.getSnapshot().connection.reconnectAttempts).toBeGreaterThan(before),
      { timeout: 10_000, interval: 10 },
    );
    await vi.waitFor(() => expect(connection.isAvailable()).toBe(true), { timeout: 10_000, interval: 10 });
    const counter = new RedisWindowCounter(connection);
    await expect(counter.hit(keyspace.key('rl', 'it', randomUUID()), 60_000)).resolves.toMatchObject({
      count: 1,
    });
  });

  describe('coach stream dedup (idempotency record + lock) across instances', () => {
    const events = [
      { type: 'start', traceId: 't', seq: 1, timestamp: '2026-11-26T00:00:00Z' },
      {
        type: 'delta',
        traceId: 't',
        seq: 2,
        textDelta: 'Your knee injury means light squats this week.',
        timestamp: '2026-11-26T00:00:01Z',
      },
    ] as unknown as CoachStreamEvent[];
    /** One API instance's store: Redis first, its own memory as the fail-open fallback. */
    const instance = () =>
      new FailoverStreamDedupStore({
        primary: new RedisStreamDedupStore({
          idempotency: new RedisIdempotencyStore(connection, keyspace),
          lock: new RedisDistributedLock(connection, keyspace),
          cipher: new StreamReplayCipher(HMAC_SECRET),
        }),
        fallback: new InMemoryStreamDedupStore(),
        isAvailable: () => connection.isAvailable(),
        metrics,
      });

    it('replays a completed stream on another instance and stores it encrypted', async () => {
      const userId = randomUUID();
      const req = { userId, idempotencyKey: 'idem-1', digest: 'digest-1' };
      const [a, b] = [instance(), instance()];
      const begun = await a.begin(req);
      if (begun.kind !== 'claimed') throw new Error('expected a claim');
      expect(await b.begin(req)).toEqual({ kind: 'in_progress' });
      await a.finish(begun.lease, events);

      expect(await b.begin(req)).toEqual({ kind: 'replay', events });
      expect(await b.begin({ ...req, digest: 'another message' })).toEqual({ kind: 'key_reused' });

      const raw = (await admin.hGetAll(
        keyspace.key('idem', 'coach.stream', `${userId}\nidem-1`),
      )) as unknown as Record<string, string | undefined>;
      expect(raw.status).toBe('completed');
      expect(raw.token).toBeUndefined();
      expect(raw.response).toMatch(/ciphertext/);
      expect(raw.response).not.toContain('knee');
    });

    it('lets one client-message-id stream run at a time across instances and frees it on finish', async () => {
      const req = { userId: randomUUID(), clientMessageId: 'cid-1', digest: 'd' };
      const [a, b] = [instance(), instance()];
      const begun = await a.begin(req);
      if (begun.kind !== 'claimed') throw new Error('expected a claim');
      expect(await b.begin(req)).toEqual({ kind: 'in_progress' });
      await a.finish(begun.lease, null);
      expect((await b.begin(req)).kind).toBe('claimed');
    });
  });

  it('AI burst limiter: one per-user budget across instances', async () => {
    const store = () => new RedisAiRateLimitStore({ gateway: connection, keyspace, metrics });
    const a = createAiRateLimiter({ limits: { meal_photo: 2 }, store: store() });
    const b = createAiRateLimiter({ limits: { meal_photo: 2 }, store: store() });
    const userId = randomUUID();
    await a.consume(userId, 'meal_photo');
    await b.consume(userId, 'meal_photo');
    await expect(a.consume(userId, 'meal_photo')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(b.consume(randomUUID(), 'meal_photo')).resolves.toBeUndefined();
  });

  it('tool-token replay check: a token id is accepted once across instances', async () => {
    const guard = () =>
      new ClusterTokenReplayGuard({
        redis: new RedisOneTimeTokenGuard(connection, keyspace, 'it-tools'),
        local: new ToolReplayCache(),
        component: 'tool_replay',
        metrics,
      });
    const [a, b] = [guard(), guard()];
    const jti = randomUUID();
    const exp = Math.floor(Date.now() / 1000) + 30;
    expect(await a.checkAndStore(jti, exp)).toBe(true);
    expect(await b.checkAndStore(jti, exp)).toBe(false);
  });

  it('noeviction: a full server refuses writes; login fails closed (503), other limits fail open', async (ctx) => {
    let maxmemory: string | undefined;
    let policy: string | undefined;
    try {
      const current = (await admin.configGet('maxmemory*')) as unknown as Record<string, string>;
      maxmemory = current.maxmemory;
      policy = current['maxmemory-policy'];
    } catch {
      ctx.skip('CONFIG is not permitted on this server');
    }
    if (maxmemory === undefined || policy === undefined) ctx.skip('maxmemory settings not readable');
    const app = limitedApp(connection, keyspace, metrics);
    try {
      // Any memory in use is now above the limit, so every write is refused with an OOM error.
      await admin.configSet('maxmemory-policy', 'noeviction');
      await admin.configSet('maxmemory', '1');
      await expect(
        new RedisWindowCounter(connection).hit(keyspace.key('rl', 'it', randomUUID()), 60_000),
      ).rejects.toMatchObject({ errorClass: 'reply' });
      const login = await request(app)
        .post('/login')
        .send({ email: `${randomUUID()}@example.com` });
      expect(login.status).toBe(503);
      expect(login.body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect((await request(app).post('/devices').send({})).status).toBe(200);
    } finally {
      await admin.configSet('maxmemory', maxmemory!);
      await admin.configSet('maxmemory-policy', policy!);
    }
    await expect(
      new RedisWindowCounter(connection).hit(keyspace.key('rl', 'it', randomUUID()), 60_000),
    ).resolves.toMatchObject({ count: 1 });
  });

  it('a stalled server trips the command timeout, the policies apply, and service recovers', async (ctx) => {
    const stalledMetrics = new RedisMetricsRegistry();
    const conn = new RedisConnection(configFor(REDIS_URL!, { commandTimeoutMs: 150 }), {
      metrics: stalledMetrics,
    });
    expect(await conn.start()).toBe(true);
    const app = limitedApp(conn, keyspace, stalledMetrics);
    try {
      try {
        // Every client's commands wait until the pause ends (1.5 s): a hung or overloaded server.
        await admin.sendCommand(['CLIENT', 'PAUSE', '1500', 'ALL']);
      } catch {
        ctx.skip('CLIENT PAUSE is not permitted on this server');
      }
      await expect(
        new RedisWindowCounter(conn).hit(keyspace.key('rl', 'it', randomUUID()), 60_000),
      ).rejects.toMatchObject({ errorClass: 'timeout' });
      expect(
        (
          await request(app)
            .post('/login')
            .send({ email: `${randomUUID()}@example.com` })
        ).status,
      ).toBe(503);
      expect((await request(app).post('/devices').send({})).status).toBe(200);
      expect(stalledMetrics.getSnapshot().totals.timeouts).toBeGreaterThanOrEqual(3);

      await sleep(1_600);
      await vi.waitFor(() => expect(conn.isAvailable()).toBe(true), { timeout: 5_000, interval: 50 });
      await expect(
        new RedisWindowCounter(conn).hit(keyspace.key('rl', 'it', randomUUID()), 60_000),
      ).resolves.toMatchObject({ count: 1 });
    } finally {
      await conn.stop();
    }
  });

  it('BENCHMARK: rate-limit hit latency and throughput (informational)', async () => {
    const bench = new RedisMetricsRegistry();
    const benchConnection = new RedisConnection(configFor(REDIS_URL!), { metrics: bench });
    await benchConnection.start();
    const counter = new RedisWindowCounter(benchConnection);
    const key = keyspace.key('rl', 'bench', randomUUID());

    for (let i = 0; i < 2_000; i += 1) await counter.hit(key, 60_000);
    const sequential = bench.getSnapshot().byOperation['rate_limit.hit']!.latency;

    const total = 10_000;
    const startedAt = performance.now();
    for (let batch = 0; batch < total / 500; batch += 1) {
      await Promise.all(Array.from({ length: 500 }, () => counter.hit(key, 60_000)));
    }
    const seconds = (performance.now() - startedAt) / 1000;
    await benchConnection.stop();

    console.info(
      JSON.stringify({
        benchmark: 'rate_limit.hit',
        sequential: {
          samples: sequential.count,
          windowSize: sequential.windowSize,
          avgMs: sequential.avgMs,
          p50Ms: sequential.p50Ms,
          p95Ms: sequential.p95Ms,
          p99Ms: sequential.p99Ms,
          maxMs: sequential.maxMs,
        },
        pipelined: { operations: total, opsPerSecond: Math.round(total / seconds) },
      }),
    );
    expect(sequential.count).toBeGreaterThan(0);
  });
});

describe('Redis unavailable (closed port, real client; needs no server)', () => {
  it('starts without blocking, reports unavailable and fails commands fast', async () => {
    // Port 1 is privileged and unassigned: the connection is refused immediately.
    const down = new RedisConnection(configFor('redis://127.0.0.1:1', { connectTimeoutMs: 300 }), {
      metrics: new RedisMetricsRegistry(),
    });
    const startedAt = performance.now();
    expect(await down.start(300)).toBe(false);
    expect(performance.now() - startedAt).toBeLessThan(2_000);
    expect(down.isAvailable()).toBe(false);
    await expect(new RedisWindowCounter(down).hit('k', 1_000)).rejects.toMatchObject({
      errorClass: 'connection',
    });
    await down.stop(200);
  });

  it('HTTP limiters with Redis unreachable: login answers 503, other endpoints keep serving', async () => {
    const down = new RedisConnection(configFor('redis://127.0.0.1:1', { connectTimeoutMs: 300 }), {
      metrics: new RedisMetricsRegistry(),
    });
    await down.start(300);
    const app = limitedApp(down, new RedisKeyspace(PREFIX, new HmacKeyedHasher(HMAC_SECRET)));
    try {
      const login = await request(app).post('/login').send({ email: 'down@example.com' });
      expect(login.status).toBe(503);
      expect(login.body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect((await request(app).post('/devices').send({})).status).toBe(200);
    } finally {
      await down.stop(200);
    }
  });
});
