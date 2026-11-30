import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestContext,
  login,
  seedUser,
  type LoggedIn,
  type SeededUser,
  type TestContext,
} from '../../helpers/test-app.js';

/**
 * Member subscription API (Monetization M06) over HTTP against the real container and PostgreSQL: authentication,
 * the documented contract, own-data isolation, expiry before the sweep, allowance windows and billing pagination.
 */
describe('member subscriptions API over HTTP (real container + PostgreSQL)', () => {
  const BASE = '/api/v1/subscriptions';
  const ADMIN = '/api/v1/admin/subscriptions';
  let ctx: TestContext;
  let admin: LoggedIn;
  let member: SeededUser;
  let memberAuth: LoggedIn;
  let other: SeededUser;
  let otherAuth: LoggedIn;

  const api = () => request(ctx.app);
  const pool = () => ctx.db.pool;
  const today = () => new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestContext();
    admin = await login(ctx.app, await seedUser(ctx.db.pool, { role: 'admin' }));
    member = await seedUser(ctx.db.pool);
    memberAuth = await login(ctx.app, member);
    other = await seedUser(ctx.db.pool);
    otherAuth = await login(ctx.app, other);
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await pool().query('DELETE FROM admin_audit_logs');
    await pool().query('DELETE FROM billing_records');
    await pool().query('DELETE FROM subscription_events');
    await pool().query('DELETE FROM user_subscriptions');
    await pool().query('DELETE FROM user_ai_allowance_adjustments');
    await pool().query('DELETE FROM ai_allowance_warning_deliveries');
    await pool().query('DELETE FROM ai_allowance_policies');
    await pool().query('DELETE FROM user_ai_usage');
  });

  const grant = (userId: string, planCode = 'plus') =>
    api().post(`${ADMIN}/members/${userId}/grant`).set(admin.auth).send({ planCode, validity: { kind: 'monthly' } });

  it.each(['/plans', '/me', '/me/ai-allowance', '/me/billing-history'])('GET %s needs a session', async (path) => {
    const res = await api().get(`${BASE}${path}`);
    expect(res.status).toBe(401);
  });

  it('is published in the OpenAPI document', async () => {
    const res = await api().get('/api/v1/openapi.json');
    expect(Object.keys(res.body.paths as Record<string, unknown>)).toEqual(
      expect.arrayContaining([`${BASE}/plans`, `${BASE}/me`, `${BASE}/me/ai-allowance`, `${BASE}/me/billing-history`]),
    );
  });

  it('lists plans with seeded prices and no invented allowance limits', async () => {
    const res = await api().get(`${BASE}/plans`).set(memberAuth.auth);
    expect(res.status).toBe(200);
    expect(res.body.data.currentPlanCode).toBe('free');
    const plus = res.body.data.plans.find((p: { code: string }) => p.code === 'plus');
    expect(plus.prices).toEqual(
      expect.arrayContaining([{ billingPeriod: 'monthly', currency: 'INR', amountMinor: 9900 }]),
    );
    expect(plus.allowances).toEqual([
      { period: 'daily', unitLimit: null, warningThresholds: [] },
      { period: 'weekly', unitLimit: null, warningThresholds: [] },
      { period: 'monthly', unitLimit: null, warningThresholds: [] },
    ]);
  });

  it('returns the default plan, then a complimentary grant, for the caller only', async () => {
    const before = await api().get(`${BASE}/me`).set(memberAuth.auth);
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({
      plan: { code: 'free', isDefault: true },
      source: 'default',
      isComplimentary: false,
      accessExpiresAt: null,
      daysRemaining: null,
      subscription: null,
    });

    expect((await grant(member.id, 'pro')).status).toBe(201);
    const after = await api().get(`${BASE}/me`).set(memberAuth.auth);
    expect(after.body.data).toMatchObject({
      plan: { code: 'pro' },
      source: 'subscription',
      isComplimentary: true,
      subscription: { planCode: 'pro', status: 'active', accessState: 'active', grantType: 'complimentary' },
    });
    expect(after.body.data.daysRemaining).toBeGreaterThanOrEqual(28);
    expect(after.body.data.accessExpiresAt).toBe(after.body.data.subscription.expiresAt);
    expect(after.body.data.subscription).not.toHaveProperty('grantNote');

    const otherView = await api().get(`${BASE}/me`).set(otherAuth.auth);
    expect(otherView.body.data).toMatchObject({ source: 'default', subscription: null });
  });

  it('reports an elapsed subscription as expired before the expiry sweep runs', async () => {
    expect((await grant(member.id)).status).toBe(201);
    await pool().query(
      `UPDATE user_subscriptions SET starts_at = now() - interval '2 days', expires_at = now() - interval '1 minute'
        WHERE user_id = $1`,
      [member.id],
    );
    const res = await api().get(`${BASE}/me`).set(memberAuth.auth);
    expect(res.body.data).toMatchObject({
      plan: { code: 'free' },
      source: 'default',
      isComplimentary: false,
      accessExpiresAt: null,
      subscription: { status: 'expired', accessState: 'elapsed' },
    });
  });

  it("reports the caller's weekly and monthly usage against configured limits", async () => {
    expect((await grant(member.id)).status).toBe(201);
    await api().put(`${ADMIN}/plans/plus/allowances/monthly`).set(admin.auth).send({ unitLimit: 10 }).expect(200);
    await pool().query(
      `INSERT INTO user_ai_usage (user_id, usage_date, action_type, request_count, allowance_units)
       VALUES ($1, $2, 'coach_chat', 3, 3), ($1, $2, 'meal_photo', 2, 6), ($3, $2, 'coach_chat', 9, 9)`,
      [member.id, today(), other.id],
    );

    const res = await api().get(`${BASE}/me/ai-allowance`).set(memberAuth.auth);
    expect(res.status).toBe(200);
    const [, weekly, monthly] = res.body.data.windows;
    expect(res.body.data.planCode).toBe('plus');
    expect(weekly).toMatchObject({ period: 'weekly', unitLimit: null, unitsUsed: 9, unitsRemaining: null });
    expect(monthly).toMatchObject({
      period: 'monthly',
      unitLimit: 10,
      unitsUsed: 9,
      unitsRemaining: 1,
      percentUsed: 90,
      warningThresholds: [80, 90, 100],
      thresholdsReached: [80, 90],
      exhausted: false,
    });
    expect(monthly.resetsAt).toBe(`${monthly.periodEnd}T00:00:00.000Z`);
    expect(res.body.data.byFeature).toEqual([
      { feature: 'coach_chat', requests: 3, unitsUsed: 3 },
      { feature: 'meal_photo', requests: 2, unitsUsed: 6 },
    ]);
    expect(res.body.data.featureWeights).toContainEqual({ feature: 'workout_generator', units: 5 });

    const otherRes = await api().get(`${BASE}/me/ai-allowance`).set(otherAuth.auth);
    expect(otherRes.body.data.planCode).toBe('free');
    expect(otherRes.body.data.windows[2]).toMatchObject({ unitLimit: null, unitsUsed: 9 });
  });

  it("pages the caller's billing history and refuses another member's cursor", async () => {
    expect((await grant(member.id)).status).toBe(201);
    expect((await grant(other.id)).status).toBe(201);
    await pool().query(
      `INSERT INTO billing_records (user_id, plan_code, record_type, status, provider, description, occurred_at)
       SELECT $1, 'plus', 'complimentary', 'succeeded', 'manual', 'Older ' || g, now() - (g || ' days')::interval
         FROM generate_series(1, 2) AS g`,
      [member.id],
    );

    const first = await api().get(`${BASE}/me/billing-history?limit=2`).set(memberAuth.auth);
    expect(first.status).toBe(200);
    expect(first.body.data.items).toHaveLength(2);
    expect(first.body.data.items[0]).toMatchObject({
      recordType: 'complimentary',
      planCode: 'plus',
      planName: 'Plus',
      amountMinor: 0,
      currency: 'INR',
    });
    expect(first.body.data.nextCursor).toBe(first.body.data.items[1].id);

    const second = await api()
      .get(`${BASE}/me/billing-history?limit=2&cursor=${first.body.data.nextCursor}`)
      .set(memberAuth.auth);
    expect(second.body.data.items.map((i: { description: string }) => i.description)).toEqual(['Older 2']);
    expect(second.body.data.nextCursor).toBeNull();

    const othersRecord = (await pool().query<{ id: string }>('SELECT id FROM billing_records WHERE user_id = $1', [other.id]))
      .rows[0]!.id;
    const foreign = await api().get(`${BASE}/me/billing-history?cursor=${othersRecord}`).set(memberAuth.auth);
    expect(foreign.status).toBe(400);
    expect(foreign.body.error.code).toBe('VALIDATION_FAILED');

    const bad = await api().get(`${BASE}/me/billing-history?limit=0`).set(memberAuth.auth);
    expect(bad.status).toBe(400);
  });
});
