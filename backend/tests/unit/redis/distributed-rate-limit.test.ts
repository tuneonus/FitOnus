import express, { type Express, type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { errorHandler } from '../../../src/middleware/error-handler.js';
import {
  createRateLimiters,
  RATE_LIMIT_FAILURE_MODES,
  type RateLimiters,
} from '../../../src/middleware/rate-limit.js';
import { RATE_LIMIT_UNAVAILABLE_MESSAGE } from '../../../src/middleware/redis-rate-limit-store.js';
import { createAiRateLimiter } from '../../../src/shared/ai/ai-rate-limit.js';
import { RedisAiRateLimitStore } from '../../../src/shared/ai/redis-ai-rate-limit-store.js';
import { AppError } from '../../../src/shared/errors/app-error.js';
import { RedisKeyspace } from '../../../src/shared/redis/redis-keyspace.js';
import { RedisMetricsRegistry } from '../../../src/shared/redis/redis-metrics.js';
import { RedisWindowCounter } from '../../../src/shared/redis/redis-window-counter.js';
import { HmacKeyedHasher } from '../../../src/shared/security/hmac-keyed-hasher.js';
import { createCapturingLogger } from '../../helpers/capture-logger.js';
import { FakeRedisGateway } from '../../helpers/fake-redis-gateway.js';

describe('degraded-mode logging (what operational alerts match on)', () => {
  it('logs fail-closed at error level and fail-open at warn level, once per outage per limiter', async () => {
    const gateway = new FakeRedisGateway();
    const capture = createCapturingLogger();
    const limiters = createRateLimiters(config, { gateway, keyspace, logger: capture.logger });
    const app = express();
    app.use(express.json());
    app.post('/login', limiters.login, (_req, res) => {
      res.json({ ok: true });
    });
    app.post('/devices', limiters.notificationDevices, (_req, res) => {
      res.json({ ok: true });
    });
    app.use(errorHandler);

    gateway.available = false;
    for (let i = 0; i < 3; i += 1) {
      await request(app).post('/login').send({ email: 'a@example.com' });
      await request(app).post('/devices').send({});
    }
    const degraded = capture.entries().filter((e) => e.limiter !== undefined);
    expect(degraded).toEqual([
      expect.objectContaining({
        level: 'error',
        limiter: 'login',
        failureMode: 'closed',
        msg: 'Rate limiter refusing requests while Redis is unavailable (fail-closed)',
      }),
      expect.objectContaining({
        level: 'warn',
        limiter: 'notification_devices',
        failureMode: 'open',
        msg: 'Rate limiter using per-instance counters while Redis is unavailable (fail-open)',
      }),
    ]);

    // Recovery re-arms the one-line log for the next outage.
    gateway.available = true;
    await request(app).post('/login').send({ email: 'a@example.com' });
    gateway.available = false;
    await request(app).post('/login').send({ email: 'a@example.com' });
    expect(capture.entries().filter((e) => e.limiter === 'login')).toHaveLength(2);
  });
});

const keyspace = new RedisKeyspace(
  'onusfit:test',
  new HmacKeyedHasher('test-only-hmac-secret-0123456789abcdef'),
);
const WINDOW_MS = 60_000;
const config = { windowMs: WINDOW_MS, max: 5, authMax: 3 };

/** One "API instance": its own limiter objects and in-memory fallbacks, sharing `gateway` with its peers. */
function instance(gateway: FakeRedisGateway, metrics = new RedisMetricsRegistry()) {
  const limiters = createRateLimiters(config, { gateway, keyspace, metrics });
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  const mount = (path: string, limiter: RequestHandler) =>
    app.post(path, limiter, (_req, res) => {
      res.json({ ok: true });
    });
  mount('/login', limiters.login);
  mount('/refresh', limiters.refresh);
  mount('/sensitive', limiters.sensitive);
  mount('/devices', limiters.notificationDevices);
  app.use(limiters.global);
  app.get('/any', (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);
  return { app, limiters, metrics };
}

const login = (app: Express, ip = '203.0.113.7', email = 'asha@example.com') =>
  request(app).post('/login').set('X-Forwarded-For', ip).send({ email });

describe('distributed HTTP rate limiting (shared Redis counters)', () => {
  it('enforces ONE budget across instances instead of N x the limit', async () => {
    const gateway = new FakeRedisGateway();
    const a = instance(gateway);
    const b = instance(gateway);

    // authMax = 3: two instances alternating must still allow exactly 3 attempts in total.
    expect((await login(a.app)).status).toBe(200);
    expect((await login(b.app)).status).toBe(200);
    expect((await login(a.app)).status).toBe(200);
    const blocked = await login(b.app);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('keeps per-client isolation: other IPs and other e-mails have their own budget', async () => {
    const gateway = new FakeRedisGateway();
    const { app } = instance(gateway);
    for (let i = 0; i < 3; i += 1) await login(app);
    expect((await login(app)).status).toBe(429);
    expect((await login(app, '198.51.100.20')).status).toBe(200);
    expect((await login(app, '203.0.113.7', 'other@example.com')).status).toBe(200);
  });

  it('stores hashed keys with a TTL equal to the window, never raw IPs or e-mails', async () => {
    const gateway = new FakeRedisGateway();
    const { app } = instance(gateway);
    await login(app);
    const keys = gateway.keys();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^onusfit:test:rl:login:[A-Za-z0-9_-]{43}$/);
    expect(keys.join()).not.toContain('asha');
    expect(keys.join()).not.toContain('203.0.113.7');
    expect(gateway.pttl(keys[0]!)).toBe(WINDOW_MS);
  });

  it('starts a fresh window when the key expires (TTL management)', async () => {
    const gateway = new FakeRedisGateway();
    const { app } = instance(gateway);
    for (let i = 0; i < 3; i += 1) await login(app);
    expect((await login(app)).status).toBe(429);
    gateway.advance(WINDOW_MS);
    expect((await login(app)).status).toBe(200);
  });

  it('re-arms the expiry of a counter that lost its TTL, so a client is never locked out forever', async () => {
    const gateway = new FakeRedisGateway();
    const counter = new RedisWindowCounter(gateway);
    await counter.hit('k', WINDOW_MS);
    gateway.persist('k');
    expect(gateway.pttl('k')).toBe(-1);
    const hit = await counter.hit('k', WINDOW_MS);
    expect(hit.count).toBe(2);
    expect(gateway.pttl('k')).toBe(WINDOW_MS);
  });

  it('counts every one of many concurrent requests exactly once', async () => {
    const gateway = new FakeRedisGateway();
    const counter = new RedisWindowCounter(gateway);
    const hits = await Promise.all(Array.from({ length: 200 }, () => counter.hit('burst', WINDOW_MS)));
    expect(hits.map((h) => h.count).sort((x, y) => x - y)).toEqual(
      Array.from({ length: 200 }, (_, i) => i + 1),
    );
  });
});

describe('rate-limit failure policy when Redis is unavailable', () => {
  it('fails CLOSED with a 503 envelope on credential endpoints (login, sensitive)', async () => {
    const gateway = new FakeRedisGateway();
    const { app, metrics } = instance(gateway);
    gateway.available = false;

    const res = await login(app);
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: RATE_LIMIT_UNAVAILABLE_MESSAGE,
    });
    expect((await request(app).post('/sensitive').send({})).status).toBe(503);
    expect(metrics.getSnapshot().failClosedRejections.http_rate_limit).toBe(2);
  });

  it('fails CLOSED when a command errors mid-request (timeout), not only when disconnected', async () => {
    const gateway = new FakeRedisGateway();
    const { app } = instance(gateway);
    gateway.failNextCalls = 1;
    expect((await login(app)).status).toBe(503);
    expect((await login(app)).status).toBe(200);
  });

  it('fails OPEN to per-instance counters elsewhere: still limited, never unlimited', async () => {
    const gateway = new FakeRedisGateway();
    const { app, metrics } = instance(gateway);
    gateway.available = false;
    const statuses: number[] = [];
    for (let i = 0; i < 41; i += 1) statuses.push((await request(app).post('/devices').send({})).status);
    expect(statuses.slice(0, 40).every((s) => s === 200)).toBe(true);
    expect(statuses[40]).toBe(429);
    expect(metrics.getSnapshot().fallbacks.http_rate_limit).toBe(41);
    expect((await request(app).post('/refresh').send({})).status).toBe(200);
  });

  it('returns to shared counters once Redis recovers', async () => {
    const gateway = new FakeRedisGateway();
    const { app } = instance(gateway);
    gateway.available = false;
    await request(app).get('/any');
    gateway.available = true;
    await request(app).get('/any');
    expect(gateway.keys().some((k) => k.startsWith('onusfit:test:rl:global:'))).toBe(true);
  });

  it('declares fail-closed exactly for the credential limiters', () => {
    const closed = (Object.keys(RATE_LIMIT_FAILURE_MODES) as Array<keyof RateLimiters>).filter(
      (name) => RATE_LIMIT_FAILURE_MODES[name] === 'closed',
    );
    expect(closed.sort()).toEqual(['login', 'register', 'sensitive']);
  });

  it('without Redis keeps the original in-memory limiters (no behaviour change)', async () => {
    const limiters = createRateLimiters(config);
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.post('/login', limiters.login, (_req, res) => {
      res.json({ ok: true });
    });
    app.use(errorHandler);
    for (let i = 0; i < 3; i += 1) expect((await login(app)).status).toBe(200);
    expect((await login(app)).status).toBe(429);
  });
});

describe('Redis-backed AI burst limiter', () => {
  it('shares one per-user budget across instances', async () => {
    const gateway = new FakeRedisGateway();
    const store = () => new RedisAiRateLimitStore({ gateway, keyspace, metrics: new RedisMetricsRegistry() });
    const a = createAiRateLimiter({ limits: { meal_photo: 2 }, store: store() });
    const b = createAiRateLimiter({ limits: { meal_photo: 2 }, store: store() });

    await a.consume('user-1', 'meal_photo');
    await b.consume('user-1', 'meal_photo');
    await expect(a.consume('user-1', 'meal_photo')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(b.consume('user-2', 'meal_photo')).resolves.toBeUndefined();
    expect(gateway.keys().join()).not.toContain('user-1');
  });

  it('fails open to the in-process limiter (the PostgreSQL daily quota stays the hard cap)', async () => {
    const gateway = new FakeRedisGateway();
    const metrics = new RedisMetricsRegistry();
    const limiter = createAiRateLimiter({
      limits: { voice_meal: 1 },
      store: new RedisAiRateLimitStore({ gateway, keyspace, metrics }),
    });
    gateway.failWith = 'timeout';
    await limiter.consume('user-1', 'voice_meal');
    const error = await limiter.consume('user-1', 'voice_meal').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('RATE_LIMITED');
    expect(metrics.getSnapshot().fallbacks.ai_rate_limit).toBe(2);
  });
});
