import { createHmac, randomUUID } from 'node:crypto';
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
 * RevenueCat webhook (M08-B) through the production container wiring and PostgreSQL: authentication (header and
 * HMAC signature), user and product mapping, every lifecycle event, idempotency, out-of-order delivery, billing
 * history, and overlap with complimentary grants. Payloads follow RevenueCat's documented webhook shape; Test Store
 * events arrive as environment SANDBOX, store TEST_STORE. Prices are the Test Store catalogue (INR).
 */
describe('RevenueCat webhook (real container + PostgreSQL)', () => {
  const HOOK = '/api/v1/webhooks/revenuecat';
  const AUTH = 'Bearer test-only-revenuecat-webhook-authorization-0123456789';
  const SIGNING = 'test-only-revenuecat-signing-secret';
  const H = 3_600_000;
  const DAY = 24 * H;
  let ctx: TestContext;
  let adminAuth: LoggedIn;

  const api = () => request(ctx.app);
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await ctx.db.pool.query(sql, params)).rows as T[];

  /** A clock for event timestamps: every call is later than the previous one. */
  let tick = Date.now() - 10 * DAY;
  const nextAt = () => (tick += 1_000);

  type Fields = Record<string, unknown>;
  const event = (type: string, userId: string, fields: Fields = {}) => ({
    api_version: '1.0',
    event: {
      id: randomUUID(),
      type,
      event_timestamp_ms: nextAt(),
      app_id: 'app_test',
      app_user_id: userId,
      original_app_user_id: userId,
      aliases: [userId],
      product_id: 'fitonus_plus_monthly',
      entitlement_ids: ['plus'],
      period_type: 'NORMAL',
      environment: 'SANDBOX',
      store: 'TEST_STORE',
      currency: 'INR',
      price: 1.19,
      price_in_purchased_currency: 99,
      subscriber_attributes: {},
      ...fields,
    },
  });

  const sign = (raw: string, t = Math.floor(Date.now() / 1000)) =>
    `t=${t},v1=${createHmac('sha256', SIGNING).update(`${t}.${raw}`).digest('hex')}`;

  const post = (body: unknown, headers: Record<string, string | null> = {}) => {
    const raw = JSON.stringify(body);
    const req = api().post(HOOK).set('Content-Type', 'application/json');
    const all: Record<string, string | null> = {
      Authorization: AUTH,
      'X-RevenueCat-Webhook-Signature': sign(raw),
      ...headers,
    };
    for (const [name, value] of Object.entries(all)) if (value !== null) req.set(name, value);
    return req.send(raw);
  };
  const deliver = async (body: { event: Fields }) => {
    const res = await post(body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { outcome: string; reason: string | null };
  };

  const subs = (userId: string) =>
    q<{
      id: string;
      plan_code: string;
      status: string;
      provider: string;
      auto_renew: boolean;
      expires_at: Date;
      replaces_subscription_id: string | null;
      cancelled_at: Date | null;
    }>(
      `SELECT id, plan_code, status, provider, auto_renew, expires_at, replaces_subscription_id, cancelled_at
         FROM user_subscriptions WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    );
  const billing = (userId: string) =>
    q<{
      record_type: string;
      status: string;
      amount_minor: string;
      refunded_minor: string;
      currency: string;
      store: string;
    }>(
      `SELECT record_type, status, amount_minor, refunded_minor, currency, store FROM billing_records
        WHERE user_id = $1 ORDER BY occurred_at, created_at`,
      [userId],
    );
  const notices = (userId: string) =>
    q<{ title: string; body: string }>(
      `SELECT title, body FROM notification_campaigns WHERE origin = 'system' AND $1::uuid = ANY(audience_user_ids)
        ORDER BY created_at`,
      [userId],
    );
  /** GET /subscriptions/me, reshaped: the plan in force, the subscription granting it, and its access state. */
  const me = async (auth: LoggedIn) => {
    const res = await api().get('/api/v1/subscriptions/me').set(auth.auth);
    expect(res.status).toBe(200);
    const d = res.body.data;
    return {
      entitlement: { plan: d.plan, subscription: d.subscription },
      accessState: d.subscription?.accessState ?? null,
      isComplimentary: d.isComplimentary,
    };
  };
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
      REVENUECAT_WEBHOOK_SIGNING_SECRET: SIGNING,
    });
    adminAuth = await login(ctx.app, await seedUser(ctx.db.pool, { role: 'admin' }));
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
  });

  describe('authentication and validation', () => {
    it('refuses a missing or wrong Authorization header before reading the body', async () => {
      const body = event('INITIAL_PURCHASE', randomUUID());
      expect((await post(body, { Authorization: null })).status).toBe(401);
      expect((await post(body, { Authorization: `${AUTH}x` })).status).toBe(401);
      expect((await post(body, { Authorization: 'Bearer short' })).status).toBe(401);
    });

    it('refuses a missing, forged, or expired signature', async () => {
      const body = event('INITIAL_PURCHASE', randomUUID());
      const raw = JSON.stringify(body);
      expect((await post(body, { 'X-RevenueCat-Webhook-Signature': null })).status).toBe(401);
      expect((await post(body, { 'X-RevenueCat-Webhook-Signature': sign(`${raw} `) })).status).toBe(401);
      const old = Math.floor(Date.now() / 1000) - 3_600;
      expect((await post(body, { 'X-RevenueCat-Webhook-Signature': sign(raw, old) })).status).toBe(401);
      // Nothing was recorded for refused requests.
      expect(
        await q('SELECT 1 FROM subscription_provider_webhook_events WHERE event_id = $1', [body.event.id]),
      ).toEqual([]);
    });

    it('answers 400 to a payload that is not a RevenueCat event', async () => {
      expect((await post({ hello: 'world' })).status).toBe(400);
      expect((await post({ event: { id: 'x', type: 'RENEWAL' } })).status).toBe(400);
    });

    it('acknowledges and ignores events it must not apply, recording each once', async () => {
      const { id } = await member();
      const cases: [Fields, string][] = [
        [{ type: 'TEST' }, 'test_event'],
        [{ environment: 'PRODUCTION' }, 'environment_not_accepted'],
        [{ store: 'PLAY_STORE' }, 'store_not_accepted'],
        [{ type: 'TRANSFER' }, 'transfer_not_supported'],
        [{ type: 'NON_RENEWING_PURCHASE' }, 'unsupported_event_type'],
        [{ app_user_id: '$RCAnonymousID:abc', original_app_user_id: null, aliases: [] }, 'unknown_user'],
        [{ app_user_id: randomUUID(), original_app_user_id: null, aliases: [] }, 'unknown_user'],
        [{ product_id: 'fitonus_gold_monthly' }, 'unknown_product'],
        [{ original_transaction_id: null, transaction_id: null }, 'missing_transaction_id'],
      ];
      for (const [fields, reason] of cases) {
        const body = event('INITIAL_PURCHASE', id, {
          transaction_id: randomUUID(),
          original_transaction_id: randomUUID(),
          ...period(0),
          ...fields,
        });
        expect(await deliver(body), JSON.stringify(fields)).toEqual({ outcome: 'ignored', reason });
        const [row] = await q(
          'SELECT outcome, outcome_reason FROM subscription_provider_webhook_events WHERE event_id = $1',
          [body.event.id],
        );
        expect(row).toEqual({ outcome: 'ignored', outcome_reason: reason });
      }
      expect(await subs(id)).toEqual([]);
    });
  });

  describe('lifecycle', () => {
    it('purchase grants the plan; a redelivery changes nothing; renewal extends and bills again', async () => {
      const m = await member();
      const purchase = event('INITIAL_PURCHASE', m.id, {
        transaction_id: 'gpa-1',
        original_transaction_id: 'gpa-1',
        ...period(-H),
      });
      expect(await deliver(purchase)).toEqual({ outcome: 'applied', reason: null });
      expect(await deliver(purchase)).toEqual({ outcome: 'duplicate', reason: null });

      const view = await me(m.auth);
      expect(view.entitlement.plan.code).toBe('plus');
      expect(view.entitlement.subscription).toMatchObject({
        provider: 'revenuecat',
        status: 'active',
        autoRenew: true,
      });
      expect(view.isComplimentary).toBe(false);
      expect(
        (await api().get('/api/v1/subscriptions/me/ai-allowance').set(m.auth.auth)).body.data.planCode,
      ).toBe('plus');
      expect(await billing(m.id)).toEqual([
        {
          record_type: 'payment',
          status: 'succeeded',
          amount_minor: '9900',
          refunded_minor: '0',
          currency: 'INR',
          store: 'test_store',
        },
      ]);

      const renewal = event('RENEWAL', m.id, {
        transaction_id: 'gpa-1..0',
        original_transaction_id: 'gpa-1',
        ...period(29 * DAY),
      });
      expect(await deliver(renewal)).toMatchObject({ outcome: 'applied' });
      const [row] = await subs(m.id);
      expect(row!.expires_at.getTime()).toBe((renewal.event as Fields).expiration_at_ms);
      expect((await subs(m.id)).length).toBe(1);
      expect((await billing(m.id)).map((b) => b.amount_minor)).toEqual(['9900', '9900']);
      const events = await q<{ event_type: string; provider_event_id: string }>(
        `SELECT event_type, provider_event_id FROM subscription_events WHERE user_id = $1 ORDER BY created_at`,
        [m.id],
      );
      expect(events).toEqual([
        { event_type: 'purchased', provider_event_id: purchase.event.id },
        { event_type: 'renewed', provider_event_id: renewal.event.id },
      ]);
    });

    it.each([
      ['plus_monthly', 'plus', 'monthly'],
      ['plus_yearly', 'plus', 'yearly'],
      ['pro_monthly', 'pro', 'monthly'],
      ['pro_yearly', 'pro', 'yearly'],
    ])('Test Store product %s (migration 0041) activates %s %s', async (productId, plan, billingPeriod) => {
      const m = await member();
      const id = `ts-${productId}-${randomUUID()}`;
      const purchase = event('INITIAL_PURCHASE', m.id, {
        product_id: productId,
        entitlement_ids: [plan],
        transaction_id: id,
        original_transaction_id: id,
        ...period(-H, billingPeriod === 'yearly' ? 365 * DAY : 30 * DAY),
      });
      expect(await deliver(purchase)).toEqual({ outcome: 'applied', reason: null });
      const view = await me(m.auth);
      expect(view.entitlement.plan.code).toBe(plan);
      expect(view.entitlement.subscription).toMatchObject({ provider: 'revenuecat', status: 'active' });
      const [row] = await q<{ billing_period: string; store: string }>(
        `SELECT billing_period, store FROM user_subscriptions WHERE user_id = $1`,
        [m.id],
      );
      expect(row).toEqual({ billing_period: billingPeriod, store: 'test_store' });
    });

    it('keeps the 0040 Test Store identifiers mapped alongside the 0041 ones', async () => {
      const rows = await q<{ provider_product_id: string }>(
        `SELECT provider_product_id FROM subscription_price_provider_products
          WHERE provider = 'revenuecat' AND store = 'test_store' ORDER BY provider_product_id`,
      );
      expect(rows.map((r) => r.provider_product_id)).toEqual([
        'fitonus_plus_monthly',
        'fitonus_plus_yearly',
        'fitonus_pro_monthly',
        'fitonus_pro_yearly',
        'plus_monthly',
        'plus_yearly',
        'pro_monthly',
        'pro_yearly',
      ]);
    });

    it('applies only the newest state when events arrive out of order, but still records late payments', async () => {
      const m = await member();
      const txn = { original_transaction_id: 'ooo-1' };
      const purchase = event('INITIAL_PURCHASE', m.id, { ...txn, transaction_id: 'ooo-1', ...period(-H) });
      const renewal = event('RENEWAL', m.id, { ...txn, transaction_id: 'ooo-1..0', ...period(29 * DAY) });
      const cancel = event('CANCELLATION', m.id, {
        ...txn,
        transaction_id: 'ooo-1..0',
        cancel_reason: 'UNSUBSCRIBE',
        ...period(29 * DAY),
      });
      // Delivered: purchase, cancellation, then the (older) renewal.
      await deliver(purchase);
      await deliver(cancel);
      expect(await deliver(renewal)).toEqual({ outcome: 'stale', reason: 'older_than_applied_state' });
      const [row] = await subs(m.id);
      expect(row).toMatchObject({ status: 'active', auto_renew: false });
      expect(row!.cancelled_at).not.toBeNull();
      expect((await billing(m.id)).length).toBe(2); // the late renewal's payment is still on record

      const uncancel = event('UNCANCELLATION', m.id, {
        ...txn,
        transaction_id: 'ooo-1..0',
        ...period(29 * DAY),
      });
      await deliver(uncancel);
      expect((await subs(m.id))[0]).toMatchObject({ status: 'active', auto_renew: true, cancelled_at: null });
    });

    it('expiration that arrives before the purchase leaves no access behind', async () => {
      const m = await member();
      const txn = { original_transaction_id: 'early-exp', transaction_id: 'early-exp' };
      const purchase = event('INITIAL_PURCHASE', m.id, { ...txn, ...period(-H) });
      const expiration = event('EXPIRATION', m.id, {
        ...txn,
        expiration_reason: 'UNSUBSCRIBE',
        ...period(-H),
      });
      await deliver(expiration);
      expect(await deliver(purchase)).toMatchObject({ outcome: 'stale' });
      expect((await me(m.auth)).entitlement.plan.code).toBe('free');
      expect((await subs(m.id)).map((s) => s.status)).toEqual(['expired']);
      expect((await billing(m.id)).length).toBe(1);
    });

    it('billing issue: grace period keeps access, recovery restores it; without grace the plan is on hold', async () => {
      const m = await member();
      const txn = { original_transaction_id: 'bill-1' };
      await deliver(
        event('INITIAL_PURCHASE', m.id, { ...txn, transaction_id: 'bill-1', ...period(-30 * DAY + H) }),
      );
      await deliver(
        event('BILLING_ISSUE', m.id, {
          ...txn,
          transaction_id: 'bill-1',
          ...period(-30 * DAY + H),
          grace_period_expiration_at_ms: Date.now() + 3 * DAY,
          price_in_purchased_currency: 0,
        }),
      );
      let view = await me(m.auth);
      expect(view).toMatchObject({ accessState: 'grace_period', entitlement: { plan: { code: 'plus' } } });

      await deliver(event('RENEWAL', m.id, { ...txn, transaction_id: 'bill-1..0', ...period(H) }));
      view = await me(m.auth);
      expect(view).toMatchObject({ accessState: 'active', entitlement: { plan: { code: 'plus' } } });

      const n = await member();
      await deliver(
        event('INITIAL_PURCHASE', n.id, {
          original_transaction_id: 'bill-2',
          transaction_id: 'bill-2',
          ...period(-H),
        }),
      );
      await deliver(
        event('BILLING_ISSUE', n.id, {
          original_transaction_id: 'bill-2',
          transaction_id: 'bill-2',
          ...period(-H),
          grace_period_expiration_at_ms: null,
        }),
      );
      expect(await me(n.auth)).toMatchObject({
        accessState: 'on_hold',
        entitlement: { plan: { code: 'free' } },
      });
    });

    it('a renewal on another product replaces the row: upgrade and later downgrade keep one live row', async () => {
      const m = await member();
      const txn = { original_transaction_id: 'chg-1' };
      await deliver(event('INITIAL_PURCHASE', m.id, { ...txn, transaction_id: 'chg-1', ...period(-H) }));
      expect(
        await deliver(
          event('PRODUCT_CHANGE', m.id, {
            ...txn,
            transaction_id: 'chg-1',
            new_product_id: 'fitonus_pro_monthly',
            ...period(-H),
          }),
        ),
      ).toEqual({ outcome: 'ignored', reason: 'product_change_pending' });
      await deliver(
        event('RENEWAL', m.id, {
          ...txn,
          transaction_id: 'chg-1..0',
          product_id: 'fitonus_pro_monthly',
          price_in_purchased_currency: 199,
          ...period(-H / 2),
        }),
      );
      let rows = await subs(m.id);
      expect(rows.map((r) => [r.plan_code, r.status])).toEqual([
        ['plus', 'superseded'],
        ['pro', 'active'],
      ]);
      expect(rows[1]!.replaces_subscription_id).toBe(rows[0]!.id);
      expect((await me(m.auth)).entitlement.plan.code).toBe('pro');

      await deliver(
        event('RENEWAL', m.id, {
          ...txn,
          transaction_id: 'chg-1..1',
          product_id: 'fitonus_plus_yearly',
          price_in_purchased_currency: 999,
          ...period(0, 365 * DAY),
        }),
      );
      rows = await subs(m.id);
      expect(rows.map((r) => [r.plan_code, r.status])).toEqual([
        ['plus', 'superseded'],
        ['pro', 'superseded'],
        ['plus', 'active'],
      ]);
      const types = await q<{ event_type: string }>(
        `SELECT event_type FROM subscription_events WHERE user_id = $1 ORDER BY created_at`,
        [m.id],
      );
      expect(types.map((t) => t.event_type)).toEqual([
        'purchased',
        'superseded',
        'upgraded',
        'superseded',
        'downgraded',
      ]);
      expect((await billing(m.id)).map((b) => b.amount_minor)).toEqual(['9900', '19900', '99900']);
    });

    it('refund revokes access, refunds the payment, notifies; a reversal and a later renewal restore access', async () => {
      const m = await member();
      const txn = { original_transaction_id: 'ref-1', transaction_id: 'ref-1' };
      await deliver(event('INITIAL_PURCHASE', m.id, { ...txn, ...period(-H) }));
      await deliver(
        event('CANCELLATION', m.id, {
          ...txn,
          cancel_reason: 'CUSTOMER_SUPPORT',
          price: -1.19,
          price_in_purchased_currency: -99,
          ...period(-H),
        }),
      );
      expect((await me(m.auth)).entitlement.plan.code).toBe('free');
      expect((await subs(m.id)).map((s) => s.status)).toEqual(['revoked']);
      expect(await billing(m.id)).toEqual([
        expect.objectContaining({ record_type: 'payment', status: 'refunded', refunded_minor: '9900' }),
        expect.objectContaining({ record_type: 'refund', status: 'succeeded', amount_minor: '9900' }),
      ]);
      expect(await notices(m.id)).toEqual([
        { title: 'Your Plus plan has ended', body: expect.stringContaining('Free plan') },
      ]);

      await deliver(
        event('REFUND_REVERSED', m.id, { ...txn, price_in_purchased_currency: 99, ...period(-H) }),
      );
      expect((await me(m.auth)).entitlement.plan.code).toBe('plus');
      const rows = await subs(m.id);
      expect(rows.map((r) => r.status)).toEqual(['revoked', 'active']);
      expect(rows[1]!.replaces_subscription_id).toBe(rows[0]!.id);
      expect(await billing(m.id)).toEqual([
        expect.objectContaining({ record_type: 'payment', status: 'succeeded', refunded_minor: '0' }),
        expect.objectContaining({ record_type: 'refund', status: 'void' }),
      ]);
    });

    it('expiration ends access once; a sweep-expired subscription is renewed into a new row', async () => {
      const m = await member();
      const txn = { original_transaction_id: 'exp-1' };
      await deliver(
        event('INITIAL_PURCHASE', m.id, { ...txn, transaction_id: 'exp-1', ...period(-31 * DAY) }),
      );
      await deliver(
        event('CANCELLATION', m.id, {
          ...txn,
          transaction_id: 'exp-1',
          cancel_reason: 'UNSUBSCRIBE',
          ...period(-31 * DAY),
        }),
      );
      // Not renewing and past its end: the sweep records the expiry and sends the notice.
      await ctx.container.subscriptions!.expireElapsed.execute();
      expect((await subs(m.id)).map((s) => s.status)).toEqual(['expired']);
      const exp = event('EXPIRATION', m.id, {
        ...txn,
        transaction_id: 'exp-1',
        expiration_reason: 'UNSUBSCRIBE',
        ...period(-31 * DAY),
      });
      expect(await deliver(exp)).toMatchObject({ outcome: 'applied' });
      expect((await subs(m.id)).map((s) => s.status)).toEqual(['expired']);
      expect((await notices(m.id)).length).toBe(1);

      // The member resubscribes on the same store subscription.
      await deliver(event('RENEWAL', m.id, { ...txn, transaction_id: 'exp-1..0', ...period(-H) }));
      expect((await subs(m.id)).map((s) => s.status)).toEqual(['expired', 'active']);
      expect((await me(m.auth)).entitlement.plan.code).toBe('plus');
    });

    it('the sweep waits for the renewal webhook of an auto-renewing store subscription', async () => {
      const m = await member();
      const txn = { original_transaction_id: 'late-renew' };
      await deliver(
        event('INITIAL_PURCHASE', m.id, { ...txn, transaction_id: 'late-renew', ...period(-30 * DAY - H) }),
      );
      await ctx.container.subscriptions!.expireElapsed.execute();
      // Access has ended at expires_at, but the row stays live for the store's renewal.
      expect((await subs(m.id))[0]!.status).toBe('active');
      expect((await me(m.auth)).entitlement.plan.code).toBe('free');
      await deliver(event('RENEWAL', m.id, { ...txn, transaction_id: 'late-renew..0', ...period(-H) }));
      expect((await subs(m.id)).map((s) => s.status)).toEqual(['active']);
      expect((await me(m.auth)).entitlement.plan.code).toBe('plus');
      expect(await notices(m.id)).toEqual([]);
    });

    it('never moves a store subscription to another member', async () => {
      const a = await member();
      const b = await member();
      await deliver(
        event('INITIAL_PURCHASE', a.id, {
          original_transaction_id: 'own-1',
          transaction_id: 'own-1',
          ...period(-H),
        }),
      );
      expect(
        await deliver(
          event('RENEWAL', b.id, {
            original_transaction_id: 'own-1',
            transaction_id: 'own-1..0',
            ...period(29 * DAY),
          }),
        ),
      ).toEqual({ outcome: 'ignored', reason: 'belongs_to_another_member' });
      expect(await subs(b.id)).toEqual([]);
      expect((await me(b.auth)).entitlement.plan.code).toBe('free');
    });

    it('maps an aliased RevenueCat user to the FitOnus member', async () => {
      const m = await member();
      await deliver(
        event('INITIAL_PURCHASE', m.id, {
          app_user_id: '$RCAnonymousID:old',
          original_app_user_id: '$RCAnonymousID:old',
          aliases: ['$RCAnonymousID:old', m.id.toUpperCase()],
          original_transaction_id: 'alias-1',
          transaction_id: 'alias-1',
          ...period(-H),
        }),
      );
      expect((await me(m.auth)).entitlement.plan.code).toBe('plus');
    });
  });

  describe('overlap with complimentary grants', () => {
    const grant = (userId: string, planCode: string, days: number) =>
      api()
        .post(`/api/v1/admin/subscriptions/members/${userId}/grant`)
        .set(adminAuth.auth)
        .send({ planCode, validity: { kind: 'days', days } });

    it('a lower paid plan never shortens a higher grant, and takes over when the grant is revoked', async () => {
      const m = await member();
      expect((await grant(m.id, 'pro', 60)).status).toBe(201);
      await deliver(
        event('INITIAL_PURCHASE', m.id, {
          original_transaction_id: 'ov-1',
          transaction_id: 'ov-1',
          ...period(-H),
        }),
      );
      let view = await me(m.auth);
      expect(view.entitlement).toMatchObject({ plan: { code: 'pro' }, subscription: { provider: 'manual' } });
      expect((await subs(m.id)).map((s) => [s.provider, s.status])).toEqual([
        ['manual', 'active'],
        ['revenuecat', 'active'],
      ]);

      const revoke = await api()
        .post(`/api/v1/admin/subscriptions/members/${m.id}/revoke`)
        .set(adminAuth.auth)
        .send({ reason: 'Moved to paid' });
      expect(revoke.status).toBe(200);
      view = await me(m.auth);
      expect(view.entitlement).toMatchObject({
        plan: { code: 'plus' },
        subscription: { provider: 'revenuecat' },
      });
    });

    it('a lapsed paid plan falls back to a valid grant, with a notice naming the plan kept', async () => {
      const m = await member();
      expect((await grant(m.id, 'plus', 90)).status).toBe(201);
      const txn = {
        original_transaction_id: 'ov-2',
        transaction_id: 'ov-2',
        product_id: 'fitonus_pro_monthly',
      };
      await deliver(
        event('INITIAL_PURCHASE', m.id, { ...txn, price_in_purchased_currency: 199, ...period(-H) }),
      );
      expect((await me(m.auth)).entitlement).toMatchObject({
        plan: { code: 'pro' },
        subscription: { provider: 'revenuecat' },
      });

      await deliver(event('EXPIRATION', m.id, { ...txn, expiration_reason: 'BILLING_ERROR', ...period(-H) }));
      expect((await me(m.auth)).entitlement).toMatchObject({
        plan: { code: 'plus' },
        subscription: { provider: 'manual' },
      });
      expect(await notices(m.id)).toEqual([
        { title: 'Your Pro plan has ended', body: expect.stringContaining('now on the Plus plan') },
      ]);
    });

    it('sends no "ended" notice when the remaining subscription keeps the same tier', async () => {
      const m = await member();
      expect((await grant(m.id, 'plus', 90)).status).toBe(201);
      const txn = { original_transaction_id: 'ov-3', transaction_id: 'ov-3' };
      await deliver(event('INITIAL_PURCHASE', m.id, { ...txn, ...period(-H) }));
      await deliver(event('EXPIRATION', m.id, { ...txn, expiration_reason: 'UNSUBSCRIBE', ...period(-H) }));
      expect((await me(m.auth)).entitlement.plan.code).toBe('plus');
      expect(await notices(m.id)).toEqual([]);
    });

    it('an access request is not approved over a store plan of the same tier', async () => {
      const m = await member();
      const created = await api()
        .post('/api/v1/subscriptions/me/access-requests')
        .set(m.auth.auth)
        .send({ planCode: 'plus' });
      expect(created.status).toBe(201);
      await deliver(
        event('INITIAL_PURCHASE', m.id, {
          original_transaction_id: 'ov-4',
          transaction_id: 'ov-4',
          ...period(-H),
        }),
      );
      const approve = await api()
        .post(`/api/v1/admin/subscriptions/access-requests/${created.body.data.id}/approve`)
        .set(adminAuth.auth)
        .send({ validity: { kind: 'days', days: 30 } });
      expect(approve.status).toBe(409);
      expect(approve.body.error.details).toMatchObject({ reason: 'already_on_plan', planCode: 'plus' });
    });
  });
});
