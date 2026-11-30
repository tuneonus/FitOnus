import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { markAiRequestDispatched } from '../../../src/shared/ai/ai-usage.js';
import { isAppError } from '../../../src/shared/errors/app-error.js';
import { FakeSender } from '../../helpers/notification-fakes.js';
import {
  createTestContext,
  login,
  seedUser,
  type LoggedIn,
  type SeededUser,
  type TestContext,
} from '../../helpers/test-app.js';

/**
 * The whole monetization workflow in one ordered story, through the production container wiring: admin-configured
 * allowances, real consumption through the AI usage gate, an upgrade request approved by an administrator,
 * extension, revocation, expiry, lifecycle notices delivered through the push dispatcher (fake FCM) to the member
 * inbox with the destinations the mobile app routes, billing history, permissions and isolation between members.
 *
 * Allowance numbers are TEST DATA ONLY. coach_chat costs 1 unit (seeded weight).
 */
describe('monetization end to end (real container + PostgreSQL, fake FCM)', () => {
  const BASE = '/api/v1/subscriptions';
  const ADMIN = '/api/v1/admin/subscriptions';
  let ctx: TestContext;
  let sender: FakeSender;
  let adminAuth: LoggedIn;
  let member: SeededUser;
  let memberAuth: LoggedIn;
  let other: SeededUser;
  let otherAuth: LoggedIn;
  let requestId: string;

  const api = () => request(ctx.app);
  const pool = () => ctx.db.pool;
  const tokenFor = (label: string) => `fcm_${label}_`.padEnd(40, 'x');

  /** One AI request through the container's gate; 'ok' or the refusal code. */
  const spend = async (userId: string): Promise<string> => {
    try {
      await ctx.container.appSettings!.aiUsageGate.run({ userId, action: 'coach_chat' }, async () =>
        markAiRequestDispatched(),
      );
      return 'ok';
    } catch (error) {
      if (isAppError(error)) return error.code;
      throw error;
    }
  };
  const weekly = async (auth: LoggedIn) => {
    const res = await api().get(`${BASE}/me/ai-allowance`).set(auth.auth);
    expect(res.status).toBe(200);
    const window = (res.body.data.windows as { period: string; unitsUsed: number }[]).find((w) => w.period === 'weekly')!;
    return { planCode: res.body.data.planCode as string, ...window };
  };
  const me = async (auth: LoggedIn) => (await api().get(`${BASE}/me`).set(auth.auth)).body.data;
  const runLifecycle = async () => (await ctx.container.subscriptions!.lifecycleWorker!.runOnce())!;
  const registerDevice = async (auth: LoggedIn, label: string) => {
    const res = await api()
      .put(`/api/v1/notifications/devices/install-${label}`)
      .set(auth.auth)
      .send({
        installationId: `install-${label}`,
        pushToken: tokenFor(label),
        platform: 'android',
        appVersion: '1.0.0',
        timeZone: 'Asia/Kolkata',
      });
    expect(res.status).toBe(200);
  };

  beforeAll(async () => {
    sender = new FakeSender();
    ctx = await createTestContext({}, { pushSender: sender });
    adminAuth = await login(ctx.app, await seedUser(ctx.db.pool, { role: 'admin' }));
    member = await seedUser(ctx.db.pool);
    memberAuth = await login(ctx.app, member);
    other = await seedUser(ctx.db.pool);
    otherAuth = await login(ctx.app, other);
    await registerDevice(memberAuth, 'member');
    await registerDevice(otherAuth, 'other');
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
  });

  it('1. admin configures allowances; a Free member consumes and exhausts theirs', async () => {
    for (const [plan, limit] of [
      ['free', 3],
      ['pro', 12],
    ] as const) {
      await api().put(`${ADMIN}/plans/${plan}/allowances/weekly`).set(adminAuth.auth).send({ unitLimit: limit }).expect(200);
    }
    // Members cannot configure allowances.
    expect(
      (await api().put(`${ADMIN}/plans/free/allowances/weekly`).set(memberAuth.auth).send({ unitLimit: 999 })).status,
    ).toBe(403);

    const plans = await api().get(`${BASE}/plans`).set(memberAuth.auth);
    const free = (plans.body.data.plans as { code: string; allowances: { period: string; unitLimit: number }[] }[]).find(
      (p) => p.code === 'free',
    )!;
    expect(free.allowances).toContainEqual(expect.objectContaining({ period: 'weekly', unitLimit: 3 }));

    expect([await spend(member.id), await spend(member.id), await spend(member.id)]).toEqual(['ok', 'ok', 'ok']);
    expect(await spend(member.id)).toBe('AI_ALLOWANCE_EXCEEDED');

    // A real AI route refuses before reaching Python, with the structured error the mobile gate reads.
    const chat = await api().post('/api/v1/coach/chat').set(memberAuth.auth).send({ message: 'hello coach' });
    expect(chat.status).toBe(429);
    expect(chat.body.error.code).toBe('AI_ALLOWANCE_EXCEEDED');
    expect(chat.body.error.details).toMatchObject({ scope: 'allowance', period: 'weekly', planCode: 'free', unitLimit: 3 });

    expect(await weekly(memberAuth)).toMatchObject({ planCode: 'free', unitLimit: 3, unitsUsed: 3, exhausted: true });
    // The other member's allowance is untouched.
    expect(await weekly(otherAuth)).toMatchObject({ unitsUsed: 0, exhausted: false });
  });

  it('2. the member requests Pro; others and members cannot act on it', async () => {
    const created = await api()
      .post(`${BASE}/me/access-requests`)
      .set(memberAuth.auth)
      .send({ planCode: 'pro', message: 'Need more coaching' });
    expect(created.status).toBe(201);
    requestId = created.body.data.id as string;

    expect((await api().get(`${BASE}/me/access-requests`).set(otherAuth.auth)).body.data.items).toEqual([]);
    expect((await api().post(`${BASE}/me/access-requests/${requestId}/cancel`).set(otherAuth.auth)).status).toBe(404);
    expect((await api().get(`${ADMIN}/access-requests`).set(memberAuth.auth)).status).toBe(403);
    expect(
      (
        await api()
          .post(`${ADMIN}/access-requests/${requestId}/approve`)
          .set(memberAuth.auth)
          .send({ validity: { kind: 'days', days: 30 } })
      ).status,
    ).toBe(403);
    expect((await api().get(`${ADMIN}/members/${member.id}`).set(memberAuth.auth)).status).toBe(403);
  });

  it('3. admin approval grants Pro and restores the allowance', async () => {
    const res = await api()
      .post(`${ADMIN}/access-requests/${requestId}/approve`)
      .set(adminAuth.auth)
      .send({ validity: { kind: 'days', days: 30 }, note: 'Approved' });
    expect(res.status).toBe(200);

    const mine = await me(memberAuth);
    expect(mine).toMatchObject({
      plan: { code: 'pro' },
      source: 'subscription',
      isComplimentary: true,
      subscription: { status: 'active', accessState: 'active', grantType: 'complimentary' },
    });
    expect(mine.daysRemaining).toBeGreaterThanOrEqual(29);
    expect((await api().get(`${BASE}/me/access-requests`).set(memberAuth.auth)).body.data.items[0]).toMatchObject({
      id: requestId,
      status: 'approved',
    });
    expect(await me(otherAuth)).toMatchObject({ plan: { code: 'free' }, subscription: null });

    expect(await weekly(memberAuth)).toMatchObject({ planCode: 'pro', unitLimit: 12, unitsUsed: 3, exhausted: false });
    expect(await spend(member.id)).toBe('ok');

    // The route now passes the gate; Python is unreachable in tests, so the unit is refunded.
    const chat = await api().post('/api/v1/coach/chat').set(memberAuth.auth).send({ message: 'hello coach' });
    expect(chat.status).not.toBe(429);
    expect((await weekly(memberAuth)).unitsUsed).toBe(4);
  });

  it('4. after the upgrade, only thresholds still reached on Pro are warned about', async () => {
    for (let i = 0; i < 6; i += 1) expect(await spend(member.id)).toBe('ok'); // 10 of 12
    expect(await weekly(memberAuth)).toMatchObject({ unitsUsed: 10, thresholdsReached: [80] });
    // Free's 80/90/100 crossings from step 1 are stale (another plan) and dropped; Pro's own 80% (10/12) is sent,
    // so the member is not told their AI is paused.
    expect(await runLifecycle()).toMatchObject({ warningsProcessed: 4, usageWarnings: 1 });
  });

  it('5. admin extends the grant; billing history records it for the member only', async () => {
    const before = new Date((await me(memberAuth)).accessExpiresAt as string).getTime();
    const extend = await api()
      .post(`${ADMIN}/members/${member.id}/extend`)
      .set(adminAuth.auth)
      .send({ validity: { kind: 'days', days: 10 }, reason: 'Goodwill' });
    expect(extend.status).toBe(200);
    expect(new Date((await me(memberAuth)).accessExpiresAt as string).getTime()).toBe(before + 10 * 86_400_000);

    const billing = await api().get(`${BASE}/me/billing-history`).set(memberAuth.auth);
    expect(billing.status).toBe(200);
    expect(billing.body.data.items).toHaveLength(2);
    for (const item of billing.body.data.items) {
      expect(item).toMatchObject({ recordType: 'complimentary', planCode: 'pro', amountMinor: 0, currency: 'INR' });
    }
    expect((await api().get(`${BASE}/me/billing-history`).set(otherAuth.auth)).body.data.items).toEqual([]);
    expect((await api().get(`${BASE}/me/billing-history`)).status).toBe(401);
  });

  it('6. revocation drops the member to Free immediately and re-blocks AI', async () => {
    const revoke = await api()
      .post(`${ADMIN}/members/${member.id}/revoke`)
      .set(adminAuth.auth)
      .send({ reason: 'Test revoke' });
    expect(revoke.status).toBe(200);
    expect(await me(memberAuth)).toMatchObject({ plan: { code: 'free' }, source: 'default', subscription: null });
    expect(await weekly(memberAuth)).toMatchObject({ planCode: 'free', unitLimit: 3, exhausted: true });
    expect(await spend(member.id)).toBe('AI_ALLOWANCE_EXCEEDED');
  });

  it('7. a new grant expires at its end, before and after the sweep', async () => {
    await api()
      .post(`${ADMIN}/members/${member.id}/grant`)
      .set(adminAuth.auth)
      .send({ planCode: 'plus', validity: { kind: 'days', days: 5 } })
      .expect(201);
    expect((await me(memberAuth)).plan.code).toBe('plus');
    await pool().query(
      `UPDATE user_subscriptions SET starts_at = now() - interval '5 days', expires_at = now() - interval '1 minute'
        WHERE user_id = $1 AND status = 'active'`,
      [member.id],
    );
    expect(await me(memberAuth)).toMatchObject({ plan: { code: 'free' }, subscription: { accessState: 'elapsed' } });
    expect((await runLifecycle()).expired).toBe(1);
    // Once recorded, the expired row is history, not the live subscription (backend/docs/subscriptions.md).
    expect(await me(memberAuth)).toMatchObject({ plan: { code: 'free' }, source: 'default', subscription: null });
  });

  it('8. notices reach only the member, by push and inbox, with routable destinations', async () => {
    await pool().query(`UPDATE notification_campaigns SET scheduled_at = now() - interval '1 second'`);
    for (let i = 0; i < 6; i += 1) {
      await ctx.container.notifications!.dispatcher!.runOnce();
      const pending = await pool().query(`SELECT 1 FROM notification_campaigns WHERE status IN ('scheduled', 'sending')`);
      if (pending.rowCount === 0) break;
    }
    const { rows } = await pool().query<{ title: string; status: string }>(
      `SELECT title, status FROM notification_campaigns WHERE origin = 'system' ORDER BY created_at`,
    );
    expect(rows.map((r) => r.title)).toEqual([
      'Your Pro request was approved',
      'You have used 80% of your weekly AI allowance',
      'Your Plus plan has ended',
    ]);

    const pushes = sender.sent;
    expect(pushes.length).toBe(3);
    expect(pushes.every((p) => p.token === tokenFor('member'))).toBe(true);
    for (const push of pushes) {
      expect(push.data).toMatchObject({ category: 'subscription' });
      expect(push.data.notificationId).toMatch(/^[0-9a-f-]{36}$/);
      expect(['subscription', 'ai_usage']).toContain(push.data.destination);
    }
    expect(pushes.find((p) => p.title.includes('80%'))!.data.destination).toBe('ai_usage');

    const inbox = await api().get('/api/v1/notifications').set(memberAuth.auth);
    expect(inbox.status).toBe(200);
    const items = (inbox.body.data.items ?? inbox.body.data) as { category: string; destination: string; title: string }[];
    expect(items).toHaveLength(3);
    for (const item of items) expect(item.category).toBe('subscription');
    expect(items.map((i) => i.destination).sort()).toEqual(['ai_usage', 'subscription', 'subscription']);

    const otherInbox = await api().get('/api/v1/notifications').set(otherAuth.auth);
    expect((otherInbox.body.data.items ?? otherInbox.body.data) as unknown[]).toHaveLength(0);

    const prefs = await api().get('/api/v1/notifications/preferences').set(memberAuth.auth);
    expect(prefs.body.data.categories).toHaveProperty('subscription');
  });

  it('9. the administrator sees the whole history and one audit row per change', async () => {
    const history = await api().get(`${ADMIN}/members/${member.id}/history`).set(adminAuth.auth);
    expect(history.status).toBe(200);
    expect(history.body.data.subscriptions).toHaveLength(2);
    expect(history.body.data.billingRecords.length).toBe(3);
    const { rows } = await pool().query<{ action: string; target_user_id: string }>(
      'SELECT action, target_user_id FROM admin_audit_logs ORDER BY action',
    );
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        'subscription.access_request_approve',
        'subscription.extend',
        'subscription.grant',
        'subscription.revoke',
      ]),
    );
    // Member-scoped changes target this member only (catalogue changes such as allowance policies have no target).
    const targets = new Set(rows.filter((r) => r.target_user_id !== null).map((r) => r.target_user_id));
    expect([...targets]).toEqual([member.id]);
    expect((await api().get(`${ADMIN}/members/${other.id}/history`).set(adminAuth.auth)).body.data.subscriptions).toEqual(
      [],
    );
  });
});
