import pg from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { loadConfig } from '../../../src/config/env.js';
import { createContainer } from '../../../src/container.js';
import { createLogger } from '../../../src/shared/logging/logger.js';
import { FakeRedisGateway } from '../../helpers/fake-redis-gateway.js';
import { TEST_ENV } from '../../helpers/test-app.js';

// Nothing listens here: these requests are answered by middleware before any handler touches the database.
const pool = new pg.Pool({ connectionString: 'postgres://app:pw@127.0.0.1:3/never', max: 1 });
afterAll(() => pool.end());

function build(gateway: FakeRedisGateway | null) {
  const config = loadConfig({ ...TEST_ENV, DATABASE_URL: 'postgres://app:pw@127.0.0.1:3/never' });
  const container = createContainer(config, pool, undefined, { redisGateway: gateway });
  return {
    app: createApp({ config, logger: createLogger({ level: 'silent', pretty: false }), container }),
    container,
  };
}

// Building the whole container imports every module: generous timeout so a loaded CI machine does not flake.
describe('composition root wiring of Redis', { timeout: 20_000 }, () => {
  it('routes every HTTP limiter through the shared gateway when one is configured', async () => {
    const gateway = new FakeRedisGateway();
    const { app, container } = build(gateway);
    expect(container.redis).toBeNull(); // injected gateway: no real connection is opened
    const res = await request(app).get('/api/v1/definitely-not-a-route');
    expect(res.status).toBe(404);
    expect(gateway.calls.map((c) => c.operation)).toContain('rate_limit.hit');
    expect(gateway.keys().some((k) => k.startsWith('onusfit:test:rl:global:'))).toBe(true);
  });

  it('keeps the API serving (fail-open) but refuses login (fail-closed) while Redis is down', async () => {
    const gateway = new FakeRedisGateway();
    gateway.available = false;
    const { app } = build(gateway);
    expect((await request(app).get('/api/v1/definitely-not-a-route')).status).toBe(404);
    const loginAttempt = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'asha@example.com', password: 'whatever-password' });
    expect(loginAttempt.status).toBe(503);
    expect(loginAttempt.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('health probes never depend on Redis', async () => {
    const gateway = new FakeRedisGateway();
    gateway.available = false;
    const { app } = build(gateway);
    expect((await request(app).get('/health/live')).status).toBe(200);
    expect(gateway.calls).toHaveLength(0);
  });

  it('without Redis (REDIS_URL unset) makes no Redis calls at all', async () => {
    const { app, container } = build(null);
    expect(container.redis).toBeNull();
    expect((await request(app).get('/api/v1/definitely-not-a-route')).status).toBe(404);
  });
});
