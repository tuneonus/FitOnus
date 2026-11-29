import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Database, PgUnitOfWork } from '../../../src/database/transaction.js';
import {
  AiUsageGateService,
  CheckAndRecordAiQuotaUseCase,
  PgAppSettingsRepository,
} from '../../../src/modules/app-settings/index.js';
import {
  createSubscriptionsModule,
  utcPeriodBounds,
  type SubscriptionsModule,
} from '../../../src/modules/subscriptions/index.js';
import {
  markAiRequestDispatched,
  markAiResponseFromCache,
  type AiUsageAction,
} from '../../../src/shared/ai/ai-usage.js';
import { createActor, type Actor } from '../../../src/shared/auth/actor.js';
import { isAppError } from '../../../src/shared/errors/app-error.js';
import { seedUser } from '../../helpers/test-app.js';
import { createTestDatabase, type TestDatabase } from '../../helpers/test-database.js';

/**
 * Monetization M03: plan-based weighted AI allowances enforced by the real AI usage gate, quota use case and
 * ledger (user_ai_usage) against PostgreSQL. The allowance numbers below are TEST DATA ONLY; no limits ship with
 * the migration (they need owner approval).
 *
 * Weights (seeded by 0037): coach_chat 1, voice_meal 2, meal_photo 3, workout_generator 5.
 * Daily abuse limits are the defaults: coach 20, meal 10, voice 10, workout 10 requests, 50 total per UTC day.
 */

const WEDNESDAY = new Date('2026-12-02T10:00:00Z'); // week 2026-11-30 .. 2026-12-07, month December

let db: TestDatabase;
let now: Date;
let subs: SubscriptionsModule;
let gate: AiUsageGateService;
let admin: Actor;

beforeAll(async () => {
  db = await createTestDatabase();
  const database = new Database(db.pool);
  const uow = new PgUnitOfWork(database);
  const clock = () => now;
  subs = createSubscriptionsModule({ db: database, uow, clock });
  const quota = new CheckAndRecordAiQuotaUseCase(new PgAppSettingsRepository(database, uow), subs.allowance, clock);
  gate = new AiUsageGateService(quota);
  admin = createActor({ userId: (await seedUser(db.pool, { role: 'admin' })).id, sessionId: randomUUID(), role: 'admin' });

  // Test allowances: Free 10/week; Plus 20/week and 30/month; Pro 40/week.
  await db.pool.query(
    `INSERT INTO ai_allowance_policies (plan_code, period, unit_limit) VALUES
       ('free', 'weekly', 10), ('plus', 'weekly', 20), ('plus', 'monthly', 30), ('pro', 'weekly', 40)`,
  );
}, 180_000);

afterAll(async () => {
  await db?.drop();
});

beforeEach(() => {
  now = WEDNESDAY;
});

const member = async (): Promise<string> => (await seedUser(db.pool)).id;

async function onPlan(planCode: 'plus' | 'pro'): Promise<string> {
  const userId = await member();
  await subs.grant.execute(admin, { userId, planCode, validity: { kind: 'monthly' } });
  return userId;
}

/** 'ok', or the error code / message the request failed with. */
type Outcome = string;

/** One AI request through the gate. `cache` serves it from the semantic cache; otherwise the provider is called. */
async function call(
  userId: string,
  action: AiUsageAction,
  options: { cache?: boolean; fail?: 'before_dispatch' | 'after_dispatch' } = {},
): Promise<Outcome> {
  try {
    await gate.run({ userId, action }, async () => {
      if (options.fail === 'before_dispatch') throw new Error('not configured');
      if (options.cache) {
        markAiResponseFromCache();
        return 'cached';
      }
      markAiRequestDispatched();
      if (options.fail === 'after_dispatch') throw new Error('provider timeout');
      return 'generated';
    });
    return 'ok';
  } catch (error) {
    if (isAppError(error)) return error.code;
    if (error instanceof Error) return error.message;
    throw error;
  }
}

async function callUntilRefused(userId: string, action: AiUsageAction, max = 30): Promise<{ admitted: number; refusal: unknown }> {
  for (let admitted = 0; admitted < max; admitted += 1) {
    try {
      await gate.run({ userId, action }, async () => markAiRequestDispatched());
    } catch (error) {
      return { admitted, refusal: error };
    }
  }
  throw new Error(`no refusal after ${max} requests`);
}

async function ledger(userId: string): Promise<{ requests: number; units: number }> {
  const { rows } = await db.pool.query<{ requests: number; units: number }>(
    `SELECT COALESCE(SUM(request_count), 0)::int AS requests, COALESCE(SUM(allowance_units), 0)::int AS units
       FROM user_ai_usage WHERE user_id = $1`,
    [userId],
  );
  return rows[0]!;
}

async function warnings(userId: string): Promise<string[]> {
  const { rows } = await db.pool.query<{ w: string }>(
    `SELECT period || ':' || period_start::text || ':' || threshold AS w
       FROM ai_allowance_warning_deliveries WHERE user_id = $1 ORDER BY period, period_start, threshold`,
    [userId],
  );
  return rows.map((r) => r.w);
}

const codeOf = (error: unknown) => (isAppError(error) ? error.code : String(error));
const detailsOf = (error: unknown) => (isAppError(error) ? error.details : undefined);

describe('plan-based weighted allowances', () => {
  it('gives Free, Plus and Pro their own weekly allowance, charged at the feature weight', async () => {
    // workout_generator costs 5 units: Free 10 -> 2 requests, Plus 20 -> 4, Pro 40 -> 8.
    const expectations: [string, number][] = [
      [await member(), 2],
      [await onPlan('plus'), 4],
      [await onPlan('pro'), 8],
    ];
    for (const [userId, admitted] of expectations) {
      const result = await callUntilRefused(userId, 'workout_generator');
      expect(result.admitted).toBe(admitted);
      expect(codeOf(result.refusal)).toBe('AI_ALLOWANCE_EXCEEDED');
      expect(await ledger(userId)).toEqual({ requests: admitted, units: admitted * 5 });
    }
  });

  it('reports the scope, period, plan, usage and UTC reset time of an allowance refusal', async () => {
    const userId = await member();
    const { refusal } = await callUntilRefused(userId, 'meal_photo'); // 3 units each: 3 admitted = 9, the 4th needs 12
    expect(codeOf(refusal)).toBe('AI_ALLOWANCE_EXCEEDED');
    expect(detailsOf(refusal)).toEqual({
      scope: 'allowance',
      period: 'weekly',
      planCode: 'free',
      action: 'meal_photo',
      unitLimit: 10,
      unitsUsed: 9,
      unitsRequired: 3,
      periodStart: '2026-11-30',
      resetsAt: '2026-12-07T00:00:00.000Z',
    });
  });

  it('applies the default plan again once a subscription has expired', async () => {
    const userId = await member();
    await subs.grant.execute(admin, { userId, planCode: 'pro', validity: { kind: 'days', days: 1 } });
    now = new Date(WEDNESDAY.getTime() + 2 * 86_400_000);
    expect((await callUntilRefused(userId, 'workout_generator')).admitted).toBe(2); // Free: 10 units
  });

  it('applies a member override and bonus on top of the plan', async () => {
    const userId = await member();
    await db.pool.query(
      `INSERT INTO user_ai_allowance_adjustments (user_id, adjustment_type, period, unit_amount, starts_at, ends_at, reason)
       VALUES ($1, 'override', 'weekly', 3, '2026-11-01', NULL, 'Trial limit'),
              ($1, 'bonus', 'weekly', 2, '2026-12-01', '2026-12-05', 'Support goodwill')`,
      [userId],
    );
    expect((await callUntilRefused(userId, 'coach_chat')).admitted).toBe(5);
  });
});

describe('weekly and monthly windows', () => {
  it('exhausts the weekly and the monthly allowance independently', async () => {
    const userId = await onPlan('plus'); // weekly 20, monthly 30

    // Week 1: the weekly allowance runs out first (4 x 5 units).
    let result = await callUntilRefused(userId, 'workout_generator');
    expect(result.admitted).toBe(4);
    expect(detailsOf(result.refusal)).toMatchObject({ period: 'weekly', unitsUsed: 20, resetsAt: '2026-12-07T00:00:00.000Z' });

    // Week 2: the weekly window resets, but only 10 units remain this month.
    now = new Date('2026-12-08T09:00:00Z');
    result = await callUntilRefused(userId, 'workout_generator');
    expect(result.admitted).toBe(2);
    expect(detailsOf(result.refusal)).toMatchObject({ period: 'monthly', unitsUsed: 30, resetsAt: '2027-01-01T00:00:00.000Z' });

    // A new month resets the monthly window (the subscription is still valid until 2 January).
    now = new Date('2027-01-01T00:00:05Z');
    expect(await call(userId, 'workout_generator')).toBe('ok');
  });

  it('resets the weekly window at Monday 00:00 UTC and records usage on UTC days', async () => {
    const userId = await member();
    // Sunday 23:00 UTC is already Monday 04:30 in India: the ledger still records the UTC day.
    now = new Date('2026-12-06T23:00:00Z');
    expect((await callUntilRefused(userId, 'coach_chat')).admitted).toBe(10);

    now = new Date('2026-12-07T00:00:00Z');
    expect(await call(userId, 'coach_chat')).toBe('ok');

    const { rows } = await db.pool.query<{ d: string; units: number }>(
      `SELECT usage_date::text AS d, allowance_units AS units FROM user_ai_usage WHERE user_id = $1 ORDER BY usage_date`,
      [userId],
    );
    expect(rows).toEqual([
      { d: '2026-12-06', units: 10 },
      { d: '2026-12-07', units: 1 },
    ]);
  });

  it('agrees with the SQL period function on every boundary', async () => {
    for (const instant of [
      '2026-12-06T23:59:59.999Z',
      '2026-12-07T00:00:00Z',
      '2026-12-31T23:59:59Z',
      '2027-01-01T00:00:00Z',
      '2028-02-29T12:00:00Z',
    ]) {
      const at = new Date(instant);
      const { rows } = await db.pool.query<{ weekly: string; monthly: string }>(
        `SELECT ai_allowance_period_start('weekly', $1)::text AS weekly, ai_allowance_period_start('monthly', $1)::text AS monthly`,
        [at],
      );
      expect(rows[0]).toEqual({
        weekly: utcPeriodBounds('weekly', at).start.toISOString().slice(0, 10),
        monthly: utcPeriodBounds('monthly', at).start.toISOString().slice(0, 10),
      });
    }
  });
});

describe('atomic reservations', () => {
  it('never lets concurrent requests overspend an allowance', async () => {
    const userId = await member(); // 10 units/week; coach costs 1; daily coach limit 20 is not the binding one
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => call(userId, 'coach_chat')));
    expect(outcomes.filter((o) => o === 'ok')).toHaveLength(10);
    expect(outcomes.filter((o) => o === 'AI_ALLOWANCE_EXCEEDED')).toHaveLength(10);
    expect(await ledger(userId)).toEqual({ requests: 10, units: 10 });
  });

  it('refunds request and units when the request fails before reaching the provider', async () => {
    const userId = await member();
    expect(await call(userId, 'meal_photo', { fail: 'before_dispatch' })).toBe('not configured');
    expect(await ledger(userId)).toEqual({ requests: 0, units: 0 });
  });

  it('keeps the charge when the provider was called, even if it failed', async () => {
    const userId = await member();
    expect(await call(userId, 'meal_photo', { fail: 'after_dispatch' })).toBe('provider timeout');
    expect(await ledger(userId)).toEqual({ requests: 1, units: 3 });
  });
});

describe('semantic cache hits', () => {
  it('charge the request for the daily limits but no allowance units', async () => {
    const userId = await member();
    expect(await call(userId, 'coach_chat', { cache: true })).toBe('ok');
    expect(await ledger(userId)).toEqual({ requests: 1, units: 0 });
    expect(await call(userId, 'coach_chat')).toBe('ok');
    expect(await ledger(userId)).toEqual({ requests: 2, units: 1 });
  });

  it('are refused like any request once the allowance is exhausted (admission precedes the cache lookup)', async () => {
    const userId = await member();
    await callUntilRefused(userId, 'coach_chat');
    expect(await call(userId, 'coach_chat', { cache: true })).toBe('AI_ALLOWANCE_EXCEEDED');
  });
});

describe('usage warnings', () => {
  it('records 80, 90 and 100 percent once each per period', async () => {
    const userId = await member(); // 10 units/week
    for (let i = 0; i < 7; i += 1) await call(userId, 'coach_chat');
    expect(await warnings(userId)).toEqual([]);

    await call(userId, 'coach_chat', { cache: true }); // still 7 units after the refund: no warning
    expect(await warnings(userId)).toEqual([]);

    await call(userId, 'coach_chat'); // 8
    expect(await warnings(userId)).toEqual(['weekly:2026-11-30:80']);
    await call(userId, 'coach_chat'); // 9
    await call(userId, 'coach_chat'); // 10
    await call(userId, 'coach_chat'); // refused
    expect(await warnings(userId)).toEqual(['weekly:2026-11-30:80', 'weekly:2026-11-30:90', 'weekly:2026-11-30:100']);

    // The next week starts fresh.
    now = new Date('2026-12-07T08:00:00Z');
    for (let i = 0; i < 8; i += 1) await call(userId, 'coach_chat');
    expect(await warnings(userId)).toContain('weekly:2026-12-07:80');
  });
});

describe('daily abuse limits are unchanged', () => {
  it('still refuses with AI_QUOTA_EXCEEDED when the daily feature limit is reached first', async () => {
    const userId = await onPlan('pro'); // 40 units/week; coach daily limit is 20 requests
    const result = await callUntilRefused(userId, 'coach_chat', 50);
    expect(result.admitted).toBe(20);
    expect(codeOf(result.refusal)).toBe('AI_QUOTA_EXCEEDED');
    expect(detailsOf(result.refusal)).toMatchObject({ scope: 'feature', action: 'coach_chat', limit: 20 });
  });
});

describe('weight history', () => {
  it('charges the weight in force at admission and never rewrites earlier charges', async () => {
    const userId = await onPlan('pro');
    expect(await call(userId, 'voice_meal')).toBe('ok'); // 2 units
    try {
      await db.pool.query(
        `UPDATE ai_feature_unit_weights SET is_active = false, deactivated_at = now()
          WHERE action_type = 'voice_meal' AND is_active`,
      );
      await db.pool.query(`INSERT INTO ai_feature_unit_weights (action_type, units) VALUES ('voice_meal', 4)`);
      expect(await call(userId, 'voice_meal')).toBe('ok'); // 4 units
      expect(await ledger(userId)).toEqual({ requests: 2, units: 6 });
    } finally {
      await db.pool.query(`DELETE FROM ai_feature_unit_weights WHERE action_type = 'voice_meal' AND units = 4`);
      await db.pool.query(
        `UPDATE ai_feature_unit_weights SET is_active = true, deactivated_at = NULL
          WHERE action_type = 'voice_meal' AND units = 2`,
      );
    }
  });
});
