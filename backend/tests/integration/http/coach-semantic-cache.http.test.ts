import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseRedisConfig } from '../../../src/shared/redis/redis-config.js';
import { RedisConnection } from '../../../src/shared/redis/redis-connection.js';
import type { RedisGateway } from '../../../src/shared/redis/redis-gateway.js';
import { FakeRedisGateway } from '../../helpers/fake-redis-gateway.js';
import {
  json,
  okCoachReply,
  okEmbedReply,
  startFakePythonServer,
  type FakePythonServer,
} from '../../helpers/fake-python-ai-server.js';
import { unitVector, vectorWithSimilarity } from '../../helpers/semantic-cache-fakes.js';
import {
  createTestContext,
  login,
  seedUser,
  type LoggedIn,
  type TestContext,
} from '../../helpers/test-app.js';

const QUESTION = 'What are good vegetarian protein sources for muscle building?';
const PARAPHRASE = 'Which vegetarian foods are rich in protein for muscle building?';
const SENSITIVE = 'Can I take whey protein with my thyroid medication for muscle building?';
const BASE = unitVector(77);
const VECTORS: Record<string, number[]> = {
  [QUESTION]: BASE,
  [PARAPHRASE]: vectorWithSimilarity(BASE, 0.97, 78),
  [SENSITIVE]: vectorWithSimilarity(BASE, 0.96, 79),
};

/**
 * The semantic cache end to end over HTTP: real container, routes, authentication, AI usage gate (quota in
 * PostgreSQL), real PostgreSQL + pgvector index (migration 0034) and the real Python AI client talking to a fake
 * Python server that returns deterministic embeddings. Redis is the real server when REDIS_TEST_URL is set
 * (local only), otherwise the in-memory gateway.
 */
describe('AI Coach semantic cache over HTTP', () => {
  let ctx: TestContext;
  let python: FakePythonServer;
  let alice: LoggedIn;
  let bob: LoggedIn;
  let realRedis: RedisConnection | null = null;

  const chatCalls = () => python.requests.filter((r) => r.url?.includes('/coach/chat')).length;
  const count = async (sql: string) => Number((await ctx.db.pool.query<{ n: string }>(sql)).rows[0]!.n);

  beforeAll(async () => {
    python = await startFakePythonServer((req, res) => {
      if (req.url?.includes('/embed')) {
        const text = (req.body as { texts: string[] }).texts[0] ?? '';
        json(res, 200, okEmbedReply({ embeddings: [VECTORS[text] ?? unitVector(text.length)] }));
        return;
      }
      // Like the real Python service, report the model Node asked for (the admin console's primary model).
      const reply = okCoachReply();
      const primary = (req.body as { model: { primary: string } }).model.primary;
      json(res, 200, { ...reply, usage: { ...(reply.usage as Record<string, unknown>), model: primary } });
    });

    let gateway: RedisGateway = new FakeRedisGateway();
    const redisUrl = process.env.REDIS_TEST_URL;
    if (redisUrl && ['127.0.0.1', 'localhost'].includes(new URL(redisUrl).hostname)) {
      const parsed = parseRedisConfig(
        { REDIS_URL: redisUrl, REDIS_KEY_PREFIX: `itest-http-${Date.now().toString(36)}` },
        { isProduction: false, nodeEnv: 'test' },
      );
      realRedis = new RedisConnection(parsed.config!);
      await realRedis.start();
      gateway = realRedis;
    }

    ctx = await createTestContext(
      {
        AI_BACKEND_URL: python.url,
        REDIS_URL: redisUrl || 'redis://127.0.0.1:6379',
        AI_SEMANTIC_CACHE_ENABLED: 'true',
      },
      { redisGateway: gateway },
    );
    alice = await login(ctx.app, await seedUser(ctx.db.pool));
    bob = await login(ctx.app, await seedUser(ctx.db.pool));
  });
  afterAll(async () => {
    await ctx?.close();
    await python?.close();
    await realRedis?.stop();
  });

  it('answers a paraphrase from the cache with the same response shape, without a second model call', async () => {
    const first = await request(ctx.app)
      .post('/api/v1/coach/chat')
      .set(alice.auth)
      .send({ message: QUESTION });
    expect(first.status).toBe(200);
    expect(chatCalls()).toBe(1);
    expect(await count('SELECT count(*) AS n FROM ai_semantic_cache_entries')).toBe(1);

    const second = await request(ctx.app)
      .post('/api/v1/coach/chat')
      .set(alice.auth)
      .send({ message: PARAPHRASE });
    expect(second.status).toBe(200);
    expect(chatCalls()).toBe(1); // served from the cache
    const { conversationId: firstConversation, ...firstAnswer } = first.body.data as Record<string, unknown>;
    const { conversationId: secondConversation, ...secondAnswer } = second.body.data as Record<
      string,
      unknown
    >;
    expect(secondAnswer).toEqual(firstAnswer); // identical API contract
    expect(typeof firstConversation).toBe('string');
    expect(typeof secondConversation).toBe('string');

    // Only the real provider call is in the usage ledger; the hit still went through the quota gate.
    expect(await count('SELECT count(*) AS n FROM gemini_usage_events')).toBe(1);
    expect(await count('SELECT COALESCE(SUM(request_count),0) AS n FROM user_ai_usage')).toBe(2);
    // Both turns are persisted like any other reply.
    expect(await count(`SELECT count(*) AS n FROM coach_messages WHERE role = 'assistant'`)).toBe(2);
  });

  it("never serves Alice's cached answer to Bob", async () => {
    const res = await request(ctx.app).post('/api/v1/coach/chat').set(bob.auth).send({ message: QUESTION });
    expect(res.status).toBe(200);
    expect(chatCalls()).toBe(2);
  });

  it('sends sensitive questions to the model every time and never caches them', async () => {
    const before = await count('SELECT count(*) AS n FROM ai_semantic_cache_entries');
    await request(ctx.app).post('/api/v1/coach/chat').set(alice.auth).send({ message: SENSITIVE });
    await request(ctx.app).post('/api/v1/coach/chat').set(alice.auth).send({ message: SENSITIVE });
    expect(chatCalls()).toBe(4);
    expect(await count('SELECT count(*) AS n FROM ai_semantic_cache_entries')).toBe(before);
  });

  it('stores no question or answer text in PostgreSQL', async () => {
    const { rows } = await ctx.db.pool.query('SELECT * FROM ai_semantic_cache_entries');
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain('vegetarian');
    expect(dump).not.toContain('Great consistency');
  });
});
