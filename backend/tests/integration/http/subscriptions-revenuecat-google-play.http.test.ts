import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestContext,
  login,
  seedUser,
  type LoggedIn,
  type TestContext,
} from '../../helpers/test-app.js';

/**
 * Google Play sandbox purchases through RevenueCat (M08-C), with the development configuration from
 * mobile/docs/google-play-billing.md: SANDBOX only, the Test Store and Google Play, and an app id allowlist. Play
 * products are `<subscription id>:<base plan id>` (migration 0043); payloads follow RevenueCat's webhook shape.
 */
describe('RevenueCat webhook: Google Play sandbox (real container + PostgreSQL)', () => {
  const HOOK = '/api/v1/webhooks/revenuecat';
  const AUTH = 'Bearer test-only-revenuecat-webhook-authorization-0123456789';
  const PLAY_APP = 'goog_app_dev';
  const TEST_STORE_APP = 'app_test_store';
  const H = 3_600_000;
  const DAY = 24 * H;
  let ctx: TestContext;

  const api = () => request(ctx.app);
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await ctx.db.pool.query(sql, params)).rows as T[];

  let tick = Date.now() - 10 * DAY;
  const nextAt = () => (tick += 1_000);

  type Fields = Record<string, unknown>;
  const playEvent = (type: string, userId: string, fields: Fields = {}) => ({
    api_version: '1.0',
    event: {
      id: randomUUID(),
      type,
      event_timestamp_ms: nextAt(),
      app_id: PLAY_APP,
      app_user_id: userId,
      original_app_user_id: userId,
      aliases: [userId],
      product_id: 'fitonus_plus:monthly',
      entitlement_ids: ['plus'],
      period_type: 'NORMAL',
      environment: 'SANDBOX',
      store: 'PLAY_STORE',
      currency: 'INR',
      price: 1.19,
      price_in_purchased_currency: 99,
      subscriber_attributes: {},
      ...fields,
    },
  });

  const deliver = async (body: { event: Fields }) => {
    const res = await api()
      .post(HOOK)
      .set('Content-Type', 'application/json')
      .set('Authorization', AUTH)
      .send(JSON.stringify(body));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { outcome: string; reason: string | null };
  };

  const subs = (userId: string) =>
    q<{ id: string; plan_code: string; billing_period: string; status: string; store: string }>(
      `SELECT id, plan_code, billing_period, status, store FROM user_subscriptions WHERE user_id = $1
        ORDER BY created_at, id`,
      [userId],
    );
  const billing = (userId: string) =>
    q<{ amount_minor: string; currency: string; store: string }>(
      `SELECT amount_minor, currency, store FROM billing_records WHERE user_id = $1 ORDER BY occurred_at, created_at`,
      [userId],
    );
  const planOf = async (auth: LoggedIn) => {
    const res = await api().get('/api/v1/subscriptions/me').set(auth.auth);
    expect(res.status).toBe(200);
    return res.body.data.plan.code as string;
  };
  const allowancePlan = async (auth: LoggedIn) =>
    (await api().get('/api/v1/subscriptions/me/ai-allowance').set(auth.auth)).body.data.planCode as string;
  const member = async () => {
    const user = await seedUser(ctx.db.pool);
    return { id: user.id, auth: await login(ctx.app, user) };
  };
  const period = (startOffsetMs: number, lengthMs = 30 * DAY) => {
    const start = Date.now() + startOffsetMs;
    return { purchased_at_ms: start, expiration_at_ms: start + lengthMs };
  };

  beforeAll(async () => {
    ctx = await createTestContext({
      REVENUECAT_WEBHOOK_AUTHORIZATION: AUTH,
      REVENUECAT_WEBHOOK_ENVIRONMENTS: 'SANDBOX',
      REVENUECAT_WEBHOOK_STORES: 'TEST_STORE,PLAY_STORE',
      REVENUECAT_WEBHOOK_APP_IDS: `${PLAY_APP},${TEST_STORE_APP}`,
    });
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
  });

  it('a sandbox Play purchase grants the plan, its allowance and an INR billing record; renewal extends it', async () => {
    const m = await member();
    const purchase = playEvent('INITIAL_PURCHASE', m.id, {
      transaction_id: 'GPA.1111-2222-3333-44444',
      original_transaction_id: 'GPA.1111-2222-3333-44444',
      ...period(-H),
    });
    expect(await deliver(purchase)).toEqual({ outcome: 'applied', reason: null });
    expect(await planOf(m.auth)).toBe('plus');
    expect(await allowancePlan(m.auth)).toBe('plus');
    expect(await subs(m.id)).toMatchObject([{ plan_code: 'plus', billing_period: 'monthly', store: 'play_store' }]);
    expect(await billing(m.id)).toEqual([{ amount_minor: '9900', currency: 'INR', store: 'play_store' }]);
    expect(
      await q('SELECT app_id, store, environment FROM subscription_provider_webhook_events WHERE event_id = $1', [
        purchase.event.id,
      ]),
    ).toEqual([{ app_id: PLAY_APP, store: 'PLAY_STORE', environment: 'SANDBOX' }]);

    const renewal = playEvent('RENEWAL', m.id, {
      transaction_id: 'GPA.1111-2222-3333-44444..0',
      original_transaction_id: 'GPA.1111-2222-3333-44444',
      ...period(29 * DAY),
    });
    expect(await deliver(renewal)).toMatchObject({ outcome: 'applied' });
    expect((await subs(m.id)).length).toBe(1);
    expect((await billing(m.id)).length).toBe(2);
  });

  it.each([
    ['fitonus_plus:monthly', 'plus', 'monthly'],
    ['fitonus_plus:yearly', 'plus', 'yearly'],
    ['fitonus_pro:monthly', 'pro', 'monthly'],
    ['fitonus_pro:yearly', 'pro', 'yearly'],
  ])('Play product %s (migration 0043) activates %s %s', async (productId, plan, billingPeriod) => {
    const m = await member();
    const key = `GPA.${randomUUID()}`;
    const body = playEvent('INITIAL_PURCHASE', m.id, {
      product_id: productId,
      transaction_id: key,
      original_transaction_id: key,
      ...period(-H, billingPeriod === 'yearly' ? 365 * DAY : 30 * DAY),
    });
    expect(await deliver(body)).toEqual({ outcome: 'applied', reason: null });
    expect(await subs(m.id)).toMatchObject([{ plan_code: plan, billing_period: billingPeriod, status: 'active' }]);
  });

  it('a base-plan change on the same Play subscription supersedes the row', async () => {
    const m = await member();
    const key = `GPA.${randomUUID()}`;
    await deliver(
      playEvent('INITIAL_PURCHASE', m.id, { transaction_id: key, original_transaction_id: key, ...period(-H) }),
    );
    expect(
      await deliver(
        playEvent('PRODUCT_CHANGE', m.id, {
          transaction_id: key,
          original_transaction_id: key,
          new_product_id: 'fitonus_plus:yearly',
          ...period(-H),
        }),
      ),
    ).toEqual({ outcome: 'ignored', reason: 'product_change_pending' });
    expect(
      await deliver(
        playEvent('INITIAL_PURCHASE', m.id, {
          product_id: 'fitonus_plus:yearly',
          transaction_id: `${key}..1`,
          original_transaction_id: key,
          ...period(0, 365 * DAY),
        }),
      ),
    ).toMatchObject({ outcome: 'applied' });
    expect((await subs(m.id)).map((s) => [s.billing_period, s.status])).toEqual([
      ['monthly', 'superseded'],
      ['yearly', 'active'],
    ]);
  });

  it('an upgrade bought as a new Play purchase serves the better plan until the old one expires', async () => {
    const m = await member();
    const plusKey = `GPA.${randomUUID()}`;
    const proKey = `GPA.${randomUUID()}`;
    await deliver(
      playEvent('INITIAL_PURCHASE', m.id, {
        transaction_id: plusKey,
        original_transaction_id: plusKey,
        ...period(-H),
      }),
    );
    await deliver(
      playEvent('INITIAL_PURCHASE', m.id, {
        product_id: 'fitonus_pro:monthly',
        entitlement_ids: ['pro'],
        transaction_id: proKey,
        original_transaction_id: proKey,
        price_in_purchased_currency: 199,
        ...period(0),
      }),
    );
    expect(await planOf(m.auth)).toBe('pro');
    expect(await allowancePlan(m.auth)).toBe('pro');

    // Play ends the replaced purchase; the Pro purchase keeps the member on Pro.
    expect(
      await deliver(
        playEvent('EXPIRATION', m.id, {
          transaction_id: plusKey,
          original_transaction_id: plusKey,
          expiration_reason: 'UNSUBSCRIBE',
          purchased_at_ms: Date.now() - H,
          expiration_at_ms: Date.now(),
        }),
      ),
    ).toMatchObject({ outcome: 'applied' });
    expect((await subs(m.id)).map((s) => [s.plan_code, s.status])).toEqual([
      ['plus', 'expired'],
      ['pro', 'active'],
    ]);
    expect(await planOf(m.auth)).toBe('pro');
  });

  it('ignores Play events it must not apply and never creates a subscription for them', async () => {
    const m = await member();
    const cases: [Fields, string][] = [
      // A real (production) purchase never reaches a sandbox deployment.
      [{ environment: 'PRODUCTION' }, 'environment_not_accepted'],
      // Another app of the project (for example the future production package), or no app id at all.
      [{ app_id: 'goog_app_production' }, 'app_not_accepted'],
      [{ app_id: null }, 'app_not_accepted'],
      // A Play product imported without a base plan cannot say which period was bought.
      [{ product_id: 'fitonus_plus' }, 'play_product_without_base_plan'],
      // Test Store product ids are mapped for the Test Store only (and have no base plan).
      [{ product_id: 'plus_monthly' }, 'play_product_without_base_plan'],
      [{ product_id: 'plus:monthly' }, 'unknown_product'],
      [{ product_id: 'fitonus_gold:monthly' }, 'unknown_product'],
      [{ store: 'APP_STORE' }, 'store_not_accepted'],
    ];
    for (const [fields, reason] of cases) {
      const key = `GPA.${randomUUID()}`;
      const body = playEvent('INITIAL_PURCHASE', m.id, {
        transaction_id: key,
        original_transaction_id: key,
        ...period(0),
        ...fields,
      });
      expect(await deliver(body), JSON.stringify(fields)).toEqual({ outcome: 'ignored', reason });
    }
    expect(await subs(m.id)).toEqual([]);
    expect(await planOf(m.auth)).toBe('free');
  });

  it('keeps Test Store purchases working beside Google Play', async () => {
    const m = await member();
    const key = randomUUID();
    expect(
      await deliver(
        playEvent('INITIAL_PURCHASE', m.id, {
          app_id: TEST_STORE_APP,
          store: 'TEST_STORE',
          product_id: 'pro_monthly',
          transaction_id: key,
          original_transaction_id: key,
          price_in_purchased_currency: 199,
          ...period(-H),
        }),
      ),
    ).toEqual({ outcome: 'applied', reason: null });
    expect(await subs(m.id)).toMatchObject([{ plan_code: 'pro', store: 'test_store' }]);
  });
});
