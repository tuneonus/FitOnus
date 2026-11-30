import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Database, PgUnitOfWork } from '../../../src/database/transaction.js';
import {
  AiUsageGateService,
  CheckAndRecordAiQuotaUseCase,
  PgAppSettingsRepository,
} from '../../../src/modules/app-settings/index.js';
import {
  createSubscriptionsModule,
  type SubscriptionsModule,
} from '../../../src/modules/subscriptions/index.js';
import { createActor, type Actor } from '../../../src/shared/auth/actor.js';
import {
  markAiRequestDispatched,
  markAiResponseFromCache,
  type AiUsageAction,
} from '../../../src/shared/ai/ai-usage.js';
import {
  createTestContext,
  login,
  seedUser,
  type LoggedIn,
  type TestContext,
} from '../../helpers/test-app.js';

// This data is a pending DEV preset, never loaded by application runtime or applied to an existing database.
const preset = z
  .object({
    plans: z.array(
      z.object({ code: z.enum(['free', 'plus', 'pro']), daily: z.number(), weekly: z.number() }),
    ),
    warningThresholds: z.array(z.number()),
    enforcement: z.object({ daily: z.boolean(), weekly: z.boolean(), monthly: z.boolean() }),
    featureWeights: z.record(z.string(), z.number()),
  })
  .parse(
    JSON.parse(
      readFileSync(new URL('../../../scripts/fixtures/dev-ai-allowances.json', import.meta.url), 'utf8'),
    ),
  );

const BASE = '/api/v1/admin/subscriptions';
const WEDNESDAY = new Date('2026-12-02T10:00:00Z');
let ctx: TestContext;
let adminAuth: LoggedIn;
let admin: Actor;
let subs: SubscriptionsModule;
let gate: AiUsageGateService;
let now = WEDNESDAY;

const policy = async (
  code: string,
  period: string,
  body: { unitLimit: number; isEnforced?: boolean; warningThresholds?: number[] },
) => {
  const response = await request(ctx.app)
    .put(`${BASE}/plans/${code}/allowances/${period}`)
    .set(adminAuth.auth)
    .send(body);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response;
};

beforeAll(async () => {
  ctx = await createTestContext();
  const user = await seedUser(ctx.db.pool, { role: 'admin' });
  adminAuth = await login(ctx.app, user);
  admin = createActor({ userId: user.id, sessionId: randomUUID(), role: 'admin' });
  const db = new Database(ctx.db.pool);
  const uow = new PgUnitOfWork(db);
  subs = createSubscriptionsModule({ db, uow, clock: () => now });
  gate = new AiUsageGateService(
    new CheckAndRecordAiQuotaUseCase(new PgAppSettingsRepository(db, uow), subs.allowance, () => now),
  );
}, 180_000);

afterAll(async () => {
  await ctx?.close();
});

beforeEach(async () => {
  now = WEDNESDAY;
  await ctx.db.pool.query('DELETE FROM ai_allowance_policies');
  for (const plan of preset.plans) {
    for (const period of ['daily', 'weekly', 'monthly'] as const) {
      await policy(plan.code, period, {
        unitLimit: period === 'monthly' ? 1 : plan[period],
        isEnforced: preset.enforcement[period],
        warningThresholds: preset.warningThresholds,
      });
    }
  }
  for (const [action, units] of Object.entries(preset.featureWeights)) {
    await request(ctx.app)
      .put(`${BASE}/feature-weights/${action}`)
      .set(adminAuth.auth)
      .send({ units })
      .expect(200);
  }
});

async function member(plan: 'free' | 'plus' | 'pro' = 'free'): Promise<string> {
  const userId = (await seedUser(ctx.db.pool)).id;
  if (plan !== 'free')
    await subs.grant.execute(admin, { userId, planCode: plan, validity: { kind: 'monthly' } });
  return userId;
}

async function call(
  userId: string,
  action: AiUsageAction = 'coach_chat',
  failure?: 'before' | 'after' | 'cache',
): Promise<void> {
  return gate.run({ userId, action }, async () => {
    if (failure === 'before') throw new Error('before dispatch');
    if (failure === 'cache') {
      markAiResponseFromCache();
      return;
    }
    markAiRequestDispatched();
    if (failure === 'after') throw new Error('after dispatch');
  });
}

async function ledger(userId: string) {
  const { rows } = await ctx.db.pool.query<{ requests: number; units: number }>(
    `SELECT COALESCE(SUM(request_count), 0)::int AS requests, COALESCE(SUM(allowance_units), 0)::int AS units
       FROM user_ai_usage WHERE user_id = $1`,
    [userId],
  );
  return rows[0]!;
}

describe('DEV daily/weekly weighted allowance integration', () => {
  it.each(preset.plans)(
    'enforces the configured $code daily boundary atomically across concurrent requests',
    async (plan) => {
      const userId = await member(plan.code);
      // Weight 5 reaches every approved daily boundary without an earlier legacy request-abuse limit.
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, () => call(userId, 'workout_generator')),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(plan.daily / 5);
      const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      for (const result of refused)
        expect(result.reason).toMatchObject({ code: 'AI_ALLOWANCE_EXCEEDED', details: { period: 'daily' } });
      expect(await ledger(userId)).toEqual({ requests: plan.daily / 5, units: plan.daily });
      await expect(call(userId)).rejects.toMatchObject({ code: 'AI_ALLOWANCE_EXCEEDED' });
    },
  );

  it('rejects a feature that does not fit without charging, and still permits a cheaper feature', async () => {
    const userId = await member();
    await call(userId, 'meal_photo');
    await expect(call(userId, 'meal_photo')).rejects.toMatchObject({
      code: 'AI_ALLOWANCE_EXCEEDED',
      details: { unitsUsed: 3, unitsRequired: 3, unitLimit: 5 },
    });
    expect(await ledger(userId)).toEqual({ requests: 1, units: 3 });
    await call(userId, 'voice_meal');
    expect(await ledger(userId)).toEqual({ requests: 2, units: 5 });
  });

  it.each(preset.plans)(
    'enforces $code weekly usage independently while daily windows reset',
    async (plan) => {
      const userId = await member(plan.code);
      // Seed historical consumption in the existing ledger; a new day must not reset weekly consumption.
      await ctx.db.pool.query(
        `INSERT INTO user_ai_usage (user_id, usage_date, action_type, request_count, allowance_units)
       VALUES ($1, '2026-12-01', 'workout_generator', 1, $2)`,
        [userId, plan.weekly - 5],
      );
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, () => call(userId, 'workout_generator')),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      now = new Date('2026-12-03T00:00:00Z');
      await expect(call(userId)).rejects.toMatchObject({
        code: 'AI_ALLOWANCE_EXCEEDED',
        details: { period: 'weekly' },
      });
      now = new Date('2026-12-07T00:00:00Z');
      await call(userId);
      expect((await ledger(userId)).units).toBe(plan.weekly + 1);
    },
  );

  it('resets daily at UTC midnight and weekly on Monday, with matching SQL boundaries', async () => {
    const userId = await member();
    now = new Date('2026-12-06T23:59:59.999Z');
    await call(userId, 'workout_generator');
    await expect(call(userId)).rejects.toMatchObject({ details: { resetsAt: '2026-12-07T00:00:00.000Z' } });
    now = new Date('2026-12-07T00:00:00Z');
    await call(userId, 'workout_generator');
    const { rows } = await ctx.db.pool.query(
      `SELECT ai_allowance_period_start('daily', $1)::text AS daily,
              ai_allowance_period_start('weekly', $1)::text AS weekly`,
      [now],
    );
    expect(rows[0]).toEqual({ daily: '2026-12-07', weekly: '2026-12-07' });
    expect((await ledger(userId)).units).toBe(10);
  });

  it('refunds undispatched failures and cache answers, but keeps dispatched failures charged once', async () => {
    const userId = await member();
    await expect(call(userId, 'workout_generator', 'before')).rejects.toThrow('before dispatch');
    expect(await ledger(userId)).toEqual({ requests: 0, units: 0 });
    await call(userId, 'workout_generator', 'cache');
    expect(await ledger(userId)).toEqual({ requests: 1, units: 0 });
    await expect(call(userId, 'workout_generator', 'after')).rejects.toThrow('after dispatch');
    expect(await ledger(userId)).toEqual({ requests: 2, units: 5 });
  });

  it('uses new admin limits and weights on the next request while preserving consumption and policy history', async () => {
    const userId = await member();
    await call(userId, 'workout_generator');
    await policy('free', 'daily', { unitLimit: 10, isEnforced: true, warningThresholds: [70, 95, 100] });
    await request(ctx.app)
      .put(`${BASE}/feature-weights/voice_meal`)
      .set(adminAuth.auth)
      .send({ units: 4 })
      .expect(200);
    await call(userId, 'voice_meal');
    expect(await ledger(userId)).toEqual({ requests: 2, units: 9 });
    await expect(call(userId, 'voice_meal')).rejects.toMatchObject({
      details: { unitLimit: 10, unitsRequired: 4 },
    });
    const { rows } = await ctx.db.pool.query(
      `SELECT details FROM admin_audit_logs WHERE action = 'subscription.allowance_policy_set'
        AND details->>'planCode' = 'free' AND details->>'period' = 'daily' ORDER BY created_at DESC LIMIT 1`,
    );
    expect(rows[0]!.details).toMatchObject({
      isEnforced: true,
      warningThresholds: [70, 95, 100],
      previous: { unitLimit: 5, isEnforced: true },
    });
  });

  it('tracks monthly consumption even with every hard limit disabled, and toggles enforcement without resetting counters', async () => {
    const userId = await member();
    await policy('free', 'daily', { unitLimit: 5, isEnforced: false });
    await policy('free', 'weekly', { unitLimit: 20, isEnforced: false });
    for (let i = 0; i < 6; i += 1) await call(userId, 'workout_generator');
    expect(await ledger(userId)).toEqual({ requests: 6, units: 30 });
    await policy('free', 'monthly', { unitLimit: 1, isEnforced: true });
    await expect(call(userId)).rejects.toMatchObject({ details: { period: 'monthly', unitsUsed: 30 } });
    await policy('free', 'monthly', { unitLimit: 1, isEnforced: false });
    await call(userId);
    expect((await ledger(userId)).units).toBe(31);
    const analytics = await request(ctx.app)
      .get(`${BASE}/members/${userId}/ai-usage`)
      .query({ from: '2026-12-01', to: '2026-12-31' })
      .set(adminAuth.auth)
      .expect(200);
    expect(analytics.body.data.totals).toMatchObject({
      allowanceUnits: 31,
      requests: 7,
      providerRequests: 0,
    });
  });

  it('keeps provider calls, retries, tokens and costs separate from one weighted FitOnus request', async () => {
    const userId = await member();
    await gate.run({ userId, action: 'workout_generator' }, async () => {
      markAiRequestDispatched();
      for (let i = 0; i < 3; i += 1) {
        await ctx.db.pool.query(
          `INSERT INTO gemini_usage_events (request_id, user_id, feature, model, status, input_tokens, output_tokens, estimated_cost_usd)
           VALUES ($1, $2, 'workout_generator', 'test-provider-model', $3, 1000, 100, 0.25)`,
          [randomUUID(), userId, i < 2 ? 'error' : 'success'],
        );
      }
    });
    expect(await ledger(userId)).toEqual({ requests: 1, units: 5 });
    expect(
      (
        await ctx.db.pool.query('SELECT COUNT(*)::int AS n FROM gemini_usage_events WHERE user_id = $1', [
          userId,
        ])
      ).rows[0]!.n,
    ).toBe(3);
  });

  it('reuses consumption on upgrades and expiration; non-AI member endpoints remain available', async () => {
    const userId = await member();
    await call(userId, 'workout_generator');
    await subs.grant.execute(admin, { userId, planCode: 'plus', validity: { kind: 'days', days: 1 } });
    await call(userId, 'workout_generator');
    await call(userId, 'workout_generator');
    expect((await ledger(userId)).units).toBe(15);
    await expect(call(userId)).rejects.toMatchObject({ details: { planCode: 'plus', unitLimit: 15 } });
    // Expiry falls back to Free without resetting the calendar week's consumption.
    now = new Date('2026-12-03T10:00:00Z');
    await call(userId, 'workout_generator');
    await expect(call(userId)).rejects.toMatchObject({ details: { planCode: 'free' } });
    const other = await seedUser(ctx.db.pool);
    const signedIn = await login(ctx.app, other);
    await call(other.id, 'workout_generator');
    await expect(call(other.id)).rejects.toMatchObject({ code: 'AI_ALLOWANCE_EXCEEDED' });
    await request(ctx.app).get('/api/v1/subscriptions/me').set(signedIn.auth).expect(200);
    await request(ctx.app).get('/api/v1/subscriptions/plans').set(signedIn.auth).expect(200);
  });

  it('fails closed without an active configured weight and does not charge the request', async () => {
    const userId = await member();
    await ctx.db.pool.query(
      "UPDATE ai_feature_unit_weights SET is_active = false, deactivated_at = now() WHERE action_type = 'coach_chat' AND is_active",
    );
    await expect(call(userId)).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(await ledger(userId)).toEqual({ requests: 0, units: 0 });
  });

  it('rolls back enforcement and limit changes if their admin audit row cannot be written', async () => {
    await ctx.db.pool.query(
      "ALTER TABLE admin_audit_logs ADD CONSTRAINT test_allowance_audit_failure CHECK (action <> 'subscription.allowance_policy_set') NOT VALID",
    );
    try {
      const response = await request(ctx.app)
        .put(`${BASE}/plans/free/allowances/daily`)
        .set(adminAuth.auth)
        .send({ unitLimit: 999, isEnforced: false, warningThresholds: [70, 100] });
      expect(response.status).toBeGreaterThanOrEqual(400);
      const { rows } = await ctx.db.pool.query(
        "SELECT unit_limit, is_enforced, warning_thresholds FROM ai_allowance_policies WHERE plan_code = 'free' AND period = 'daily' AND is_active",
      );
      expect(rows).toEqual([
        { unit_limit: 5, is_enforced: true, warning_thresholds: preset.warningThresholds },
      ]);
    } finally {
      await ctx.db.pool.query('ALTER TABLE admin_audit_logs DROP CONSTRAINT test_allowance_audit_failure');
    }
  });

  it('records configured thresholds once per day and plan, and validates toggles and numeric inputs', async () => {
    const userId = await member('pro');
    await policy('pro', 'daily', { unitLimit: 10 });
    for (let i = 0; i < 10; i += 1) await call(userId);
    const { rows } = await ctx.db.pool.query(
      `SELECT threshold FROM ai_allowance_warning_deliveries WHERE user_id = $1 AND period = 'daily' ORDER BY threshold`,
      [userId],
    );
    expect(rows.map((r) => r.threshold)).toEqual(preset.warningThresholds);
    for (const body of [
      { unitLimit: -1 },
      { unitLimit: 1.5 },
      { unitLimit: 5, isEnforced: 'false' },
      { unitLimit: 5, warningThresholds: [101] },
    ]) {
      await request(ctx.app)
        .put(`${BASE}/plans/free/allowances/daily`)
        .set(adminAuth.auth)
        .send(body)
        .expect(400);
    }
  });
});
