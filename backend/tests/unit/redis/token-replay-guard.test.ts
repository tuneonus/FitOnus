import type { Request, Response } from 'express';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  createInternalServiceAuth,
  INTERNAL_TOOL_TOKEN_AUDIENCE,
  INTERNAL_TOOL_TOKEN_ISSUER,
  INTERNAL_TOOL_TOKEN_SCOPE,
  ToolReplayCache,
} from '../../../src/modules/coach/interface/internal-tools.routes.js';
import { AppError } from '../../../src/shared/errors/app-error.js';
import { RedisKeyspace } from '../../../src/shared/redis/redis-keyspace.js';
import { RedisMetricsRegistry } from '../../../src/shared/redis/redis-metrics.js';
import {
  ClusterTokenReplayGuard,
  RedisOneTimeTokenGuard,
} from '../../../src/shared/redis/redis-one-time-token-guard.js';
import { HmacKeyedHasher } from '../../../src/shared/security/hmac-keyed-hasher.js';
import { FakeRedisGateway } from '../../helpers/fake-redis-gateway.js';

const keyspace = new RedisKeyspace(
  'onusfit:test',
  new HmacKeyedHasher('test-only-hmac-secret-0123456789abcdef'),
);
const SERVICE_SECRET = 'test-secret-at-least-32-characters-long!';

/** One API instance's guard: its own local cache, sharing `gateway` with its peers. */
function guard(gateway: FakeRedisGateway, metrics = new RedisMetricsRegistry()) {
  return new ClusterTokenReplayGuard({
    redis: new RedisOneTimeTokenGuard(gateway, keyspace, 'ai-tools'),
    local: new ToolReplayCache(),
    component: 'tool_replay',
    metrics,
  });
}

const exp = () => Math.floor(Date.now() / 1000) + 30;

describe('ClusterTokenReplayGuard', () => {
  it('accepts a token id once across ALL instances', async () => {
    const gateway = new FakeRedisGateway();
    const a = guard(gateway);
    const b = guard(gateway);
    await expect(a.checkAndStore('jti-1', exp())).resolves.toBe(true);
    await expect(b.checkAndStore('jti-1', exp())).resolves.toBe(false);
    await expect(a.checkAndStore('jti-1', exp())).resolves.toBe(false);
    await expect(b.checkAndStore('jti-2', exp())).resolves.toBe(true);
  });

  it('remembers the id only for the token lifetime plus a clock-skew margin', async () => {
    const gateway = new FakeRedisGateway();
    await guard(gateway).checkAndStore('jti-1', Math.floor(Date.now() / 1000) + 30);
    const ttl = gateway.pttl(gateway.keys()[0]!);
    expect(ttl).toBeGreaterThan(30_000);
    expect(ttl).toBeLessThanOrEqual(36_000);
    expect(gateway.keys()[0]).not.toContain('jti-1');
  });

  it('fails CLOSED with 503 when Redis is unavailable or errors, and never silently accepts', async () => {
    const gateway = new FakeRedisGateway();
    const metrics = new RedisMetricsRegistry();
    const g = guard(gateway, metrics);

    gateway.available = false;
    const down = await g.checkAndStore('jti-1', exp()).catch((e: unknown) => e);
    expect(down).toBeInstanceOf(AppError);
    expect(down).toMatchObject({ kind: 'unavailable', code: 'SERVICE_UNAVAILABLE' });

    gateway.available = true;
    gateway.failWith = 'timeout';
    await expect(g.checkAndStore('jti-2', exp())).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(metrics.getSnapshot().failClosedRejections.tool_replay).toBe(2);
  });

  it('still rejects a same-instance replay without asking Redis', async () => {
    const gateway = new FakeRedisGateway();
    const g = guard(gateway);
    await g.checkAndStore('jti-1', exp());
    gateway.available = false;
    await expect(g.checkAndStore('jti-1', exp())).resolves.toBe(false);
  });
});

describe('internal tool auth middleware with the shared guard', () => {
  async function token(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ scope: INTERNAL_TOOL_TOKEN_SCOPE })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(INTERNAL_TOOL_TOKEN_ISSUER)
      .setAudience(INTERNAL_TOOL_TOKEN_AUDIENCE)
      .setSubject('user-1')
      .setIssuedAt(now)
      .setExpirationTime(now + 30)
      .setJti(crypto.randomUUID())
      .sign(new TextEncoder().encode(SERVICE_SECRET));
  }

  async function run(middleware: ReturnType<typeof createInternalServiceAuth>, bearer: string) {
    const req = { headers: { authorization: `Bearer ${bearer}` } } as unknown as Request;
    let passed = false;
    const error = await (
      middleware(req, {} as Response, () => {
        passed = true;
      }) as unknown as Promise<void>
    ).then(
      () => null,
      (e: unknown) => e,
    );
    return { passed, error };
  }

  it('rejects a token replayed against a different instance', async () => {
    const gateway = new FakeRedisGateway();
    const instanceA = createInternalServiceAuth(SERVICE_SECRET, guard(gateway));
    const instanceB = createInternalServiceAuth(SERVICE_SECRET, guard(gateway));
    const jwt = await token();
    expect((await run(instanceA, jwt)).passed).toBe(true);
    const replay = await run(instanceB, jwt);
    expect(replay.passed).toBe(false);
    expect(replay.error).toMatchObject({ code: 'INVALID_TOKEN' });
  });

  it('answers 503 (not 401, not a pass) when replay protection cannot be checked', async () => {
    const gateway = new FakeRedisGateway();
    gateway.available = false;
    const result = await run(createInternalServiceAuth(SERVICE_SECRET, guard(gateway)), await token());
    expect(result.passed).toBe(false);
    expect(result.error).toMatchObject({ kind: 'unavailable', code: 'SERVICE_UNAVAILABLE' });
  });
});
