import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../helpers/test-database.js';

/**
 * Migration 0037 (Monetization M01): plans, prices, member subscriptions, subscription history, billing records and
 * AI allowance policies. The guarantees below are enforced by PostgreSQL itself, so they are tested directly:
 *   - the seeded catalogue (Free ₹0, Plus ₹99/₹999, Pro ₹199/₹1,999, amounts in paise);
 *   - one default plan, one live price per plan/period/currency, one live subscription per member;
 *   - a subscription's price belongs to its plan and period; complimentary grants are manual-only and never renew;
 *   - history is append-only, billing records outlive account deletion, provider ids are idempotency keys;
 *   - allowance policies and per-member adjustments only hold well-formed unit values;
 *   - per-feature unit weights keep their history; user_ai_usage counts requests (abuse limits) and allowance units
 *     separately, with existing ledger writes unaffected; allowance periods use UTC boundaries.
 */

let db: TestDatabase;
let counter = 0;

beforeAll(async () => {
  db = await createTestDatabase();
}, 180_000);

afterAll(async () => {
  await db?.drop();
});

const sqlState = (error: unknown): string | undefined => (error as { code?: string }).code;
const rejectsWith = (promise: Promise<unknown>, code: string) =>
  expect(promise).rejects.toSatisfy((e) => sqlState(e) === code);

const UNIQUE = '23505';
const FOREIGN_KEY = '23503';
const CHECK = '23514';
const RESTRICT = '23001';

async function member(role: 'member' | 'admin' = 'member'): Promise<string> {
  counter += 1;
  const { rows } = await db.pool.query<{ id: string }>(
    `INSERT INTO users (email, display_name, password_hash, role) VALUES ($1, 'Member', 'x', $2) RETURNING id`,
    [`subscriptions${counter}-${Date.now()}@example.test`, role],
  );
  return rows[0]!.id;
}

async function priceId(plan: string, period: 'monthly' | 'yearly'): Promise<string> {
  const { rows } = await db.pool.query<{ id: string }>(
    `SELECT id FROM subscription_plan_prices
      WHERE plan_code = $1 AND billing_period = $2 AND currency = 'INR' AND is_active`,
    [plan, period],
  );
  return rows[0]!.id;
}

/** Inserts a complimentary 30-day Plus grant (the M04 admin path) unless overridden. */
async function subscription(
  userId: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const values: Record<string, unknown> = {
    user_id: userId,
    plan_code: 'plus',
    billing_period: 'custom',
    grant_type: 'complimentary',
    provider: 'manual',
    expires_at: new Date(Date.now() + 30 * 86_400_000),
    ...overrides,
  };
  const columns = Object.keys(values);
  const { rows } = await db.pool.query<{ id: string }>(
    `INSERT INTO user_subscriptions (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(values),
  );
  return rows[0]!.id;
}

describe('subscription catalogue (migration 0037)', () => {
  it('seeds Free, Plus and Pro in tier order with Free as the only default', async () => {
    const { rows } = await db.pool.query<{ code: string; tier_rank: number; is_default: boolean }>(
      'SELECT code, tier_rank, is_default FROM subscription_plans ORDER BY tier_rank',
    );
    expect(rows).toEqual([
      { code: 'free', tier_rank: 0, is_default: true },
      { code: 'plus', tier_rank: 1, is_default: false },
      { code: 'pro', tier_rank: 2, is_default: false },
    ]);
  });

  it('seeds the INR prices in paise, and none for Free', async () => {
    const { rows } = await db.pool.query<{ plan_code: string; billing_period: string; amount_minor: string }>(
      `SELECT plan_code, billing_period, amount_minor FROM subscription_plan_prices
        WHERE is_active AND currency = 'INR' ORDER BY plan_code, billing_period`,
    );
    expect(rows).toEqual([
      { plan_code: 'plus', billing_period: 'monthly', amount_minor: '9900' },
      { plan_code: 'plus', billing_period: 'yearly', amount_minor: '99900' },
      { plan_code: 'pro', billing_period: 'monthly', amount_minor: '19900' },
      { plan_code: 'pro', billing_period: 'yearly', amount_minor: '199900' },
    ]);
  });

  it('allows only one default plan and never an inactive default', async () => {
    await rejectsWith(
      db.pool.query(`INSERT INTO subscription_plans (code, name, tier_rank, is_default) VALUES ('max', 'Max', 9, true)`),
      UNIQUE,
    );
    await rejectsWith(db.pool.query(`UPDATE subscription_plans SET is_active = false WHERE code = 'free'`), CHECK);
  });

  it('keeps one live price per plan, period and currency; a new price replaces a deactivated one', async () => {
    await rejectsWith(
      db.pool.query(
        `INSERT INTO subscription_plan_prices (plan_code, billing_period, amount_minor) VALUES ('plus', 'monthly', 12900)`,
      ),
      UNIQUE,
    );
    // is_active and deactivated_at must agree.
    await rejectsWith(
      db.pool.query(`UPDATE subscription_plan_prices SET is_active = false WHERE plan_code = 'pro' AND billing_period = 'monthly'`),
      CHECK,
    );
    // Another currency is a separate price.
    await db.pool.query(
      `INSERT INTO subscription_plan_prices (plan_code, billing_period, currency, amount_minor) VALUES ('plus', 'monthly', 'USD', 199)`,
    );
    await rejectsWith(
      db.pool.query(
        `INSERT INTO subscription_plan_prices (plan_code, billing_period, currency, amount_minor) VALUES ('plus', 'weekly', 'INR', 100)`,
      ),
      CHECK,
    );
  });

  it('maps a provider product to one price per provider and store', async () => {
    const price = await priceId('pro', 'yearly');
    const insert = (store: string | null) =>
      db.pool.query(
        `INSERT INTO subscription_price_provider_products (price_id, provider, store, provider_product_id)
         VALUES ($1, 'revenuecat', $2, 'onusfit_pro_yearly')`,
        [price, store],
      );
    await insert('play_store');
    await insert('app_store');
    await rejectsWith(insert('play_store'), UNIQUE);
    await insert(null);
    await rejectsWith(insert(null), UNIQUE);
  });
});

describe('user_subscriptions (migration 0037)', () => {
  it('accepts a complimentary custom-validity grant and a paid price-backed subscription', async () => {
    const admin = await member('admin');
    await subscription(await member(), { granted_by: admin, grant_note: 'Beta tester' });
    await subscription(await member(), {
      plan_code: 'pro',
      price_id: await priceId('pro', 'monthly'),
      billing_period: 'monthly',
      grant_type: 'paid',
      provider: 'revenuecat',
      store: 'play_store',
      provider_subscription_id: `GPA.${counter}`,
      auto_renew: true,
    });
  });

  it('allows one live subscription per member; superseding the old one frees the slot', async () => {
    const userId = await member();
    const first = await subscription(userId);
    await rejectsWith(subscription(userId, { plan_code: 'pro' }), UNIQUE);
    await db.pool.query(`UPDATE user_subscriptions SET status = 'superseded', ended_at = now() WHERE id = $1`, [first]);
    const second = await subscription(userId, { plan_code: 'pro', replaces_subscription_id: first });
    expect(second).not.toBe(first);
  });

  it("rejects a price that does not belong to the subscription's plan or period", async () => {
    const plusMonthly = await priceId('plus', 'monthly');
    const paid = { grant_type: 'paid', provider: 'razorpay' };
    await rejectsWith(
      subscription(await member(), { ...paid, plan_code: 'pro', price_id: plusMonthly, billing_period: 'monthly' }),
      FOREIGN_KEY,
    );
    await rejectsWith(
      subscription(await member(), { ...paid, price_id: plusMonthly, billing_period: 'yearly' }),
      FOREIGN_KEY,
    );
    await rejectsWith(subscription(await member(), { price_id: plusMonthly }), CHECK); // custom validity has no price
  });

  it('keeps complimentary grants manual, without provider ids and without auto-renewal', async () => {
    await rejectsWith(subscription(await member(), { provider: 'revenuecat' }), CHECK);
    await rejectsWith(subscription(await member(), { grant_type: 'paid' }), CHECK);
    await rejectsWith(subscription(await member(), { provider_customer_id: 'cus_1' }), CHECK);
    await rejectsWith(subscription(await member(), { auto_renew: true }), CHECK);
    await rejectsWith(subscription(await member(), { plan_code: 'unknown' }), FOREIGN_KEY);
  });

  it('requires a validity window that ends after it starts', async () => {
    await rejectsWith(subscription(await member(), { expires_at: new Date(Date.now() - 1000) }), CHECK);
  });

  it('keeps status, revocation and end timestamps consistent', async () => {
    const admin = await member('admin');
    const id = await subscription(await member());
    // Revoked without revoked_at / ended_at.
    await rejectsWith(db.pool.query(`UPDATE user_subscriptions SET status = 'revoked' WHERE id = $1`, [id]), CHECK);
    // Expired without ended_at.
    await rejectsWith(db.pool.query(`UPDATE user_subscriptions SET status = 'expired' WHERE id = $1`, [id]), CHECK);
    // Live with ended_at.
    await rejectsWith(db.pool.query(`UPDATE user_subscriptions SET ended_at = now() WHERE id = $1`, [id]), CHECK);
    await db.pool.query(
      `UPDATE user_subscriptions
          SET status = 'revoked', revoked_at = now(), ended_at = now(), revoked_by = $2, revoke_reason = 'Abuse'
        WHERE id = $1`,
      [id, admin],
    );
  });

  it('stops auto-renewal when a subscription is cancelled', async () => {
    const id = await subscription(await member(), {
      grant_type: 'paid',
      provider: 'revenuecat',
      provider_subscription_id: `GPA.cancel.${counter}`,
      auto_renew: true,
    });
    await rejectsWith(db.pool.query(`UPDATE user_subscriptions SET cancelled_at = now() WHERE id = $1`, [id]), CHECK);
    await db.pool.query(`UPDATE user_subscriptions SET cancelled_at = now(), auto_renew = false WHERE id = $1`, [id]);
  });

  it('treats a provider subscription id as unique per provider', async () => {
    const shared = { grant_type: 'paid', provider: 'razorpay', provider_subscription_id: 'sub_same' };
    await subscription(await member(), shared);
    await rejectsWith(subscription(await member(), shared), UNIQUE);
  });
});

describe('subscription_events (migration 0037)', () => {
  async function event(subscriptionId: string, userId: string, extra: Record<string, unknown> = {}): Promise<string> {
    const values: Record<string, unknown> = {
      subscription_id: subscriptionId,
      user_id: userId,
      event_type: 'granted',
      actor_type: 'admin',
      to_plan_code: 'plus',
      ...extra,
    };
    const columns = Object.keys(values);
    const { rows } = await db.pool.query<{ id: string }>(
      `INSERT INTO subscription_events (${columns.join(', ')})
       VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(values),
    );
    return rows[0]!.id;
  }

  it('is append-only: updates are refused', async () => {
    const userId = await member();
    const id = await event(await subscription(userId), userId);
    await rejectsWith(db.pool.query(`UPDATE subscription_events SET reason = 'edited' WHERE id = $1`, [id]), RESTRICT);
  });

  it('records a provider webhook event once and needs a provider for a provider event id', async () => {
    const userId = await member();
    const subscriptionId = await subscription(userId);
    const webhook = { event_type: 'renewed', actor_type: 'provider', provider: 'revenuecat', provider_event_id: 'evt_1' };
    await event(subscriptionId, userId, webhook);
    await rejectsWith(event(subscriptionId, userId, webhook), UNIQUE);
    await rejectsWith(event(subscriptionId, userId, { provider_event_id: 'evt_2' }), CHECK);
  });

  it('rejects unknown event types, actors and non-object details', async () => {
    const userId = await member();
    const subscriptionId = await subscription(userId);
    await rejectsWith(event(subscriptionId, userId, { event_type: 'teleported' }), CHECK);
    await rejectsWith(event(subscriptionId, userId, { actor_type: 'robot' }), CHECK);
    await rejectsWith(event(subscriptionId, userId, { details: '[]' }), CHECK);
  });
});

describe('billing_records (migration 0037)', () => {
  async function record(extra: Record<string, unknown>): Promise<string> {
    const values: Record<string, unknown> = {
      record_type: 'payment',
      status: 'succeeded',
      provider: 'revenuecat',
      plan_code: 'plus',
      amount_minor: 9900,
      ...extra,
    };
    const columns = Object.keys(values);
    const { rows } = await db.pool.query<{ id: string }>(
      `INSERT INTO billing_records (${columns.join(', ')})
       VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(values),
    );
    return rows[0]!.id;
  }

  it('keeps a billing record after account deletion, while subscriptions and history go with the member', async () => {
    const userId = await member();
    const subscriptionId = await subscription(userId);
    await db.pool.query(
      `INSERT INTO subscription_events (subscription_id, user_id, event_type, actor_type) VALUES ($1, $2, 'granted', 'admin')`,
      [subscriptionId, userId],
    );
    const billingId = await record({
      user_id: userId,
      subscription_id: subscriptionId,
      record_type: 'complimentary',
      provider: 'manual',
      amount_minor: 0,
    });

    await db.pool.query('DELETE FROM users WHERE id = $1', [userId]);

    const { rows } = await db.pool.query<{ user_id: string | null; subscription_id: string | null }>(
      'SELECT user_id, subscription_id FROM billing_records WHERE id = $1',
      [billingId],
    );
    expect(rows).toEqual([{ user_id: null, subscription_id: null }]);
    const remaining = await db.pool.query(
      `SELECT (SELECT count(*) FROM user_subscriptions WHERE user_id = $1)::int
            + (SELECT count(*) FROM subscription_events WHERE user_id = $1)::int AS n`,
      [userId],
    );
    expect(remaining.rows[0]!.n).toBe(0);
  });

  it('keeps complimentary records free and manual', async () => {
    await rejectsWith(record({ record_type: 'complimentary', provider: 'manual', amount_minor: 100 }), CHECK);
    await rejectsWith(record({ record_type: 'complimentary', amount_minor: 0 }), CHECK);
  });

  it('never refunds more than was paid and refuses negative amounts', async () => {
    await rejectsWith(record({ refunded_minor: 10_000 }), CHECK);
    await rejectsWith(record({ amount_minor: -1 }), CHECK);
    await rejectsWith(record({ currency: 'inr' }), CHECK);
  });

  it('records a provider transaction once and links a refund to its payment', async () => {
    const payment = await record({ provider_transaction_id: 'GPA.1111' });
    await rejectsWith(record({ provider_transaction_id: 'GPA.1111' }), UNIQUE);
    await record({ record_type: 'refund', related_record_id: payment, provider_transaction_id: 'GPA.1111.r' });
  });
});

describe('AI feature unit weights (migration 0037)', () => {
  const activeWeights = async () => {
    const { rows } = await db.pool.query<{ action_type: string; units: number }>(
      'SELECT action_type, units FROM ai_feature_unit_weights WHERE is_active ORDER BY action_type',
    );
    return Object.fromEntries(rows.map((r) => [r.action_type, r.units]));
  };

  it('seeds Coach 1, Voice 2, Food image 3, Workout 5', async () => {
    expect(await activeWeights()).toEqual({ coach_chat: 1, meal_photo: 3, voice_meal: 2, workout_generator: 5 });
  });

  it('keeps one active weight per feature and preserves superseded weights as history', async () => {
    const insert = (units: number) =>
      db.pool.query(`INSERT INTO ai_feature_unit_weights (action_type, units) VALUES ('coach_chat', $1)`, [units]);
    await rejectsWith(insert(2), UNIQUE);

    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE ai_feature_unit_weights SET is_active = false, deactivated_at = now()
          WHERE action_type = 'coach_chat' AND is_active`,
      );
      await client.query(`INSERT INTO ai_feature_unit_weights (action_type, units) VALUES ('coach_chat', 2)`);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    expect((await activeWeights()).coach_chat).toBe(2);
    const { rows } = await db.pool.query<{ units: number; is_active: boolean }>(
      `SELECT units, is_active FROM ai_feature_unit_weights WHERE action_type = 'coach_chat' ORDER BY created_at, is_active`,
    );
    expect(rows).toEqual([
      { units: 1, is_active: false },
      { units: 2, is_active: true },
    ]);
  });

  it('rejects unknown features, out-of-range weights and inconsistent deactivation', async () => {
    const insert = (action: string, units: number, active = false) =>
      db.pool.query(
        `INSERT INTO ai_feature_unit_weights (action_type, units, is_active, deactivated_at)
         VALUES ($1, $2, $3, CASE WHEN $3 THEN NULL ELSE now() END)`,
        [action, units, active],
      );
    await rejectsWith(insert('nutrition_plan', 5), CHECK);
    await rejectsWith(insert('meal_photo', -1), CHECK);
    await rejectsWith(insert('meal_photo', 1001), CHECK);
    await insert('meal_photo', 0); // an inactive historical zero weight is fine
    await rejectsWith(
      db.pool.query(`INSERT INTO ai_feature_unit_weights (action_type, units, is_active) VALUES ('meal_photo', 3, false)`),
      CHECK,
    );
  });
});

describe('user_ai_usage allowance units (migration 0037)', () => {
  it('adds allowance_units next to request_count without breaking existing ledger writes', async () => {
    const userId = await member();
    // The exact shape the existing repository writes: it never names allowance_units.
    await db.pool.query(
      `INSERT INTO user_ai_usage (user_id, usage_date, action_type, request_count, updated_at)
       VALUES ($1, CURRENT_DATE, 'coach_chat', 1, NOW())
       ON CONFLICT (user_id, usage_date, action_type)
       DO UPDATE SET request_count = user_ai_usage.request_count + 1, updated_at = NOW()`,
      [userId],
    );
    const { rows } = await db.pool.query<{ request_count: number; allowance_units: number }>(
      'SELECT request_count, allowance_units FROM user_ai_usage WHERE user_id = $1',
      [userId],
    );
    expect(rows).toEqual([{ request_count: 1, allowance_units: 0 }]);
  });

  it('counts requests and units separately: a semantic-cache hit adds a request but no units', async () => {
    const userId = await member();
    const charge = (units: number) =>
      db.pool.query(
        `INSERT INTO user_ai_usage (user_id, usage_date, action_type, request_count, allowance_units)
         VALUES ($1, '2026-11-23', 'workout_generator', 1, $2)
         ON CONFLICT (user_id, usage_date, action_type)
         DO UPDATE SET request_count = user_ai_usage.request_count + 1,
                       allowance_units = user_ai_usage.allowance_units + EXCLUDED.allowance_units`,
        [userId, units],
      );
    await charge(5); // provider call at the weight in force (5)
    await charge(0); // cache hit
    await charge(4); // after a weight change to 4: history keeps the 5 already charged
    const { rows } = await db.pool.query<{ request_count: number; allowance_units: number }>(
      'SELECT request_count, allowance_units FROM user_ai_usage WHERE user_id = $1',
      [userId],
    );
    expect(rows).toEqual([{ request_count: 3, allowance_units: 9 }]);
    await rejectsWith(
      db.pool.query(`UPDATE user_ai_usage SET allowance_units = -1 WHERE user_id = $1`, [userId]),
      CHECK,
    );
  });

  it("defaults usage_date to the UTC day, not the session's", async () => {
    const { rows } = await db.pool.query<{ def: string }>(
      `SELECT column_default AS def FROM information_schema.columns
        WHERE table_name = 'user_ai_usage' AND column_name = 'usage_date'`,
    );
    expect(rows[0]!.def).toContain("'UTC'");
  });
});

describe('UTC allowance periods (migration 0037)', () => {
  /** Runs on a connection whose session timezone is IST, to prove the result ignores the session timezone. */
  async function periodStart(period: string, at: string): Promise<string> {
    const client = await db.pool.connect();
    try {
      await client.query(`SET TIME ZONE 'Asia/Kolkata'`);
      const { rows } = await client.query<{ d: string }>(
        `SELECT ai_allowance_period_start($1, $2::timestamptz)::text AS d`,
        [period, at],
      );
      return rows[0]!.d;
    } finally {
      await client.query('RESET TIME ZONE').catch(() => undefined);
      client.release();
    }
  }

  it('starts weeks on Monday 00:00 UTC', async () => {
    // Monday 02:00 IST is still Sunday in UTC, so it belongs to the previous week.
    expect(await periodStart('weekly', '2026-11-30T02:00:00+05:30')).toBe('2026-11-23');
    expect(await periodStart('weekly', '2026-11-30T00:00:00Z')).toBe('2026-11-30');
    expect(await periodStart('weekly', '2026-12-06T23:59:59Z')).toBe('2026-11-30');
  });

  it('starts months on the 1st 00:00 UTC', async () => {
    // 1 December 03:00 IST is still 30 November in UTC.
    expect(await periodStart('monthly', '2026-12-01T03:00:00+05:30')).toBe('2026-11-01');
    expect(await periodStart('monthly', '2026-12-01T00:00:00Z')).toBe('2026-12-01');
    expect(await periodStart('monthly', '2028-02-29T12:00:00Z')).toBe('2028-02-01');
  });

  it('rejects an unknown period', async () => {
    await rejectsWith(periodStart('quarterly', '2026-11-30T00:00:00Z'), '22023');
  });
});

describe('AI allowance policies and adjustments (migration 0037)', () => {
  const policy = (plan: string, period: string, thresholds = '{80,90,100}', limit = 100) =>
    db.pool.query(
      `INSERT INTO ai_allowance_policies (plan_code, period, unit_limit, warning_thresholds) VALUES ($1, $2, $3, $4)`,
      [plan, period, limit, thresholds],
    );

  it('seeds no allowance limits (a product decision)', async () => {
    const { rows } = await db.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ai_allowance_policies`);
    expect(rows[0]!.n).toBe(0);
  });

  it('allows a weekly and a monthly policy per plan, but one active policy of each', async () => {
    await policy('free', 'weekly');
    await policy('free', 'monthly');
    await rejectsWith(policy('free', 'weekly'), UNIQUE);
    await rejectsWith(policy('pro', 'quarterly'), CHECK);
    await rejectsWith(policy('pro', 'weekly', '{80,90,100}', -1), CHECK);
  });

  it('only accepts warning thresholds between 1 and 100 percent', async () => {
    for (const bad of ['{}', '{0,90}', '{80,101}', '{80,NULL}']) {
      await rejectsWith(policy('plus', 'weekly', bad), CHECK);
    }
    await policy('plus', 'weekly', '{50,100}');
  });

  it('requires a bonus to be positive and to end; an override may be open-ended', async () => {
    const userId = await member();
    const adjust = (type: string, amount: number, endsAt: Date | null) =>
      db.pool.query(
        `INSERT INTO user_ai_allowance_adjustments (user_id, adjustment_type, period, unit_amount, ends_at, reason)
         VALUES ($1, $2, 'monthly', $3, $4, 'Support goodwill')`,
        [userId, type, amount, endsAt],
      );
    const inAWeek = new Date(Date.now() + 7 * 86_400_000);
    await adjust('bonus', 50, inAWeek);
    await adjust('override', 0, null);
    await rejectsWith(adjust('bonus', 50, null), CHECK);
    await rejectsWith(adjust('bonus', 0, inAWeek), CHECK);
    await rejectsWith(adjust('override', 10, new Date(Date.now() - 86_400_000)), CHECK);
  });

  it('records each usage warning once per member, plan, period and threshold', async () => {
    const userId = await member();
    const warn = (threshold: number, planCode = 'free') =>
      db.pool.query(
        `INSERT INTO ai_allowance_warning_deliveries (user_id, period, period_start, plan_code, threshold)
         VALUES ($1, 'weekly', ai_allowance_period_start('weekly', now()), $3, $2)`,
        [userId, threshold, planCode],
      );
    await warn(80);
    await warn(90);
    await rejectsWith(warn(80), UNIQUE);
    await warn(80, 'pro'); // a plan change in the window gets its own warnings (M07-C)
    await rejectsWith(warn(80, 'pro'), UNIQUE);
    await rejectsWith(warn(80, 'gold'), FOREIGN_KEY);
    await rejectsWith(warn(0), CHECK);
  });

  it('only accepts UTC period boundaries as a warning period start', async () => {
    const userId = await member();
    const warn = (period: string, start: string) =>
      db.pool.query(
        `INSERT INTO ai_allowance_warning_deliveries (user_id, period, period_start, plan_code, threshold)
         VALUES ($1, $2, $3, 'free', 80)`,
        [userId, period, start],
      );
    await warn('weekly', '2026-11-23'); // Monday
    await warn('monthly', '2026-11-01');
    await rejectsWith(warn('weekly', '2026-11-24'), CHECK); // Tuesday
    await rejectsWith(warn('monthly', '2026-11-02'), CHECK);
  });
});
