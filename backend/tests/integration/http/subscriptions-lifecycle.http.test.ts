import request from 'supertest';
import { markAiRequestDispatched } from '../../../src/shared/ai/ai-usage.js';
import { isAppError } from '../../../src/shared/errors/app-error.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import {
  createTestContext,
  login,
  seedUser,
  type LoggedIn,
  type SeededUser,
  type TestContext,
} from '../../helpers/test-app.js';

/**
 * Monetization M07-A over HTTP against the real container and PostgreSQL: member access requests, the administrator
 * approve/reject workflow (grants, audit, idempotency, permissions) and the scheduled lifecycle pass (expiry sweep,
 * "ends soon" reminders, usage warnings), whose notices are queued as system notification campaigns.
 */
describe('subscription lifecycle (M07-A) over HTTP (real container + PostgreSQL)', () => {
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
  const runLifecycle = async () => {
    const summary = await ctx.container.subscriptions!.lifecycleWorker!.runOnce();
    expect(summary).not.toBeNull();
    return summary!;
  };
  const notices = async (userId: string) =>
    (
      await pool().query<{ title: string; body: string; destination: string; status: string; created_by: string | null }>(
        `SELECT title, body, destination, status, created_by FROM notification_campaigns
          WHERE origin = 'system' AND category = 'subscription' AND audience_type = 'users' AND $1 = ANY(audience_user_ids)
          ORDER BY created_at, id`,
        [userId],
      )
    ).rows;
  const auditActions = async () =>
    // Rows of one transaction share created_at, so compare as a sorted set.
    (await pool().query<{ action: string }>('SELECT action FROM admin_audit_logs')).rows.map((r) => r.action).sort();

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
    for (const table of [
      'admin_audit_logs',
      'notification_campaigns',
      'subscription_access_requests',
      'subscription_expiry_reminders',
      'billing_records',
      'subscription_events',
      'user_subscriptions',
      'ai_allowance_warning_deliveries',
      'idempotency_keys',
    ]) {
      await pool().query(`DELETE FROM ${table}`);
    }
  });

  const requestPlan = (auth: LoggedIn, planCode: string, key?: string) => {
    const req = api().post(`${BASE}/me/access-requests`).set(auth.auth);
    if (key) req.set('Idempotency-Key', key);
    return req.send({ planCode, message: 'Training for a marathon' });
  };
  const approve = (id: string, key?: string) => {
    const req = api().post(`${ADMIN}/access-requests/${id}/approve`).set(admin.auth);
    if (key) req.set('Idempotency-Key', key);
    return req.send({ validity: { kind: 'days', days: 30 }, note: 'Ambassador' });
  };

  // ------------------------------------------------------------------------------------------------ requests

  it('is published in the OpenAPI document and needs a session', async () => {
    const res = await api().get('/api/v1/openapi.json');
    expect(Object.keys(res.body.paths as Record<string, unknown>)).toEqual(
      expect.arrayContaining([
        `${BASE}/me/access-requests`,
        `${BASE}/me/access-requests/{requestId}/cancel`,
        `${ADMIN}/access-requests`,
        `${ADMIN}/access-requests/{requestId}/approve`,
        `${ADMIN}/access-requests/{requestId}/reject`,
      ]),
    );
    expect((await api().get(`${BASE}/me/access-requests`)).status).toBe(401);
    expect((await api().post(`${BASE}/me/access-requests`).send({ planCode: 'plus' })).status).toBe(401);
  });

  it('creates one pending request per member and refuses duplicates and non-upgrades', async () => {
    const created = await requestPlan(memberAuth, 'plus');
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      status: 'pending',
      requestedPlan: { code: 'plus', name: 'Plus' },
      currentPlanCode: 'free',
      message: 'Training for a marathon',
      rejectionReason: null,
      decidedAt: null,
    });

    const duplicate = await requestPlan(memberAuth, 'pro');
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toMatchObject({ code: 'CONFLICT', details: { reason: 'request_pending' } });

    // Concurrent submissions by another member: the partial unique index lets exactly one through.
    const results = await Promise.all([requestPlan(otherAuth, 'plus'), requestPlan(otherAuth, 'pro')]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);

    expect((await requestPlan(memberAuth, 'free')).status).toBe(422);
    expect((await api().post(`${BASE}/me/access-requests`).set(memberAuth.auth).send({ planCode: 'gold' })).status).toBe(
      422,
    );
    expect(
      (await api().post(`${BASE}/me/access-requests`).set(memberAuth.auth).send({ planCode: 'plus', extra: 1 })).status,
    ).toBe(400);

    const mine = await api().get(`${BASE}/me/access-requests`).set(memberAuth.auth);
    expect(mine.body.data.items).toHaveLength(1);
    expect(mine.body.data.items[0].id).toBe(created.body.data.id);
  });

  it('refuses a request for a plan the member already has', async () => {
    await api()
      .post(`${ADMIN}/members/${member.id}/grant`)
      .set(admin.auth)
      .send({ planCode: 'pro', validity: { kind: 'monthly' } })
      .expect(201);
    const res = await requestPlan(memberAuth, 'plus');
    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: 'not_an_upgrade', currentPlanCode: 'pro' });
  });

  it('replays a retried request with the same Idempotency-Key', async () => {
    const first = await requestPlan(memberAuth, 'plus', 'member-request-0001');
    const retry = await requestPlan(memberAuth, 'plus', 'member-request-0001');
    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.body.data).toEqual(first.body.data);
    const reused = await requestPlan(memberAuth, 'pro', 'member-request-0001');
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('lets only the owner cancel a pending request', async () => {
    const id = (await requestPlan(memberAuth, 'plus')).body.data.id as string;
    expect((await api().post(`${BASE}/me/access-requests/${id}/cancel`).set(otherAuth.auth)).status).toBe(404);
    const cancelled = await api().post(`${BASE}/me/access-requests/${id}/cancel`).set(memberAuth.auth);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');
    expect((await api().post(`${BASE}/me/access-requests/${id}/cancel`).set(memberAuth.auth)).status).toBe(409);
    expect((await requestPlan(memberAuth, 'plus')).status).toBe(201);
  });

  // ------------------------------------------------------------------------------------------------ admin review

  it('needs subscriptions permissions for the review endpoints', async () => {
    const id = (await requestPlan(memberAuth, 'plus')).body.data.id as string;
    expect((await api().get(`${ADMIN}/access-requests`).set(memberAuth.auth)).status).toBe(403);
    expect((await api().post(`${ADMIN}/access-requests/${id}/approve`).set(memberAuth.auth).send({})).status).toBe(403);
    expect(
      (await api().post(`${ADMIN}/access-requests/${id}/reject`).set(memberAuth.auth).send({ reason: 'x' })).status,
    ).toBe(403);
  });

  it('approves a request with a complimentary grant, audit rows and a member notice, in one transaction', async () => {
    const id = (await requestPlan(memberAuth, 'pro')).body.data.id as string;

    const queue = await api().get(`${ADMIN}/access-requests`).set(admin.auth);
    expect(queue.status).toBe(200);
    expect(queue.body.data.items[0]).toMatchObject({
      id,
      userId: member.id,
      member: { email: member.email },
      status: 'pending',
      requestedPlan: { code: 'pro' },
    });

    const res = await approve(id, 'approve-key-0001');
    expect(res.status).toBe(200);
    expect(res.body.data.request).toMatchObject({ status: 'approved', decisionNote: 'Ambassador' });
    expect(res.body.data.subscription).toMatchObject({ planCode: 'pro' });
    expect(res.body.data.request.subscriptionId).toBe(res.body.data.subscription.id);

    const replay = await approve(id, 'approve-key-0001');
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.data).toEqual(res.body.data);
    expect((await approve(id)).status).toBe(409);

    const me = await api().get(`${BASE}/me`).set(memberAuth.auth);
    expect(me.body.data).toMatchObject({ plan: { code: 'pro' }, isComplimentary: true });
    expect(await auditActions()).toEqual(['subscription.access_request_approve', 'subscription.grant']);
    const sent = await notices(member.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: 'Your Pro request was approved', destination: 'subscription', created_by: null });

    // System notices are not part of the administrator campaign console.
    const campaigns = await api().get('/api/v1/admin/notifications').set(admin.auth);
    expect(campaigns.status).toBe(200);
    expect(JSON.stringify(campaigns.body.data)).not.toContain('Your Pro request');
  });

  it('upgrades an existing complimentary subscription when approving', async () => {
    await api()
      .post(`${ADMIN}/members/${member.id}/grant`)
      .set(admin.auth)
      .send({ planCode: 'plus', validity: { kind: 'monthly' } })
      .expect(201);
    const id = (await requestPlan(memberAuth, 'pro')).body.data.id as string;
    const res = await approve(id);
    expect(res.status).toBe(200);
    const statuses = await pool().query<{ plan_code: string; status: string }>(
      'SELECT plan_code, status FROM user_subscriptions WHERE user_id = $1 ORDER BY created_at',
      [member.id],
    );
    expect(statuses.rows).toEqual([
      { plan_code: 'plus', status: 'superseded' },
      { plan_code: 'pro', status: 'active' },
    ]);
    expect(await auditActions()).toEqual([
      'subscription.access_request_approve',
      'subscription.change_plan',
      'subscription.grant',
    ]);
  });

  it('rolls the approval back when the decision cannot be recorded', async () => {
    const id = (await requestPlan(memberAuth, 'plus')).body.data.id as string;
    await pool().query(`
      CREATE OR REPLACE FUNCTION m07_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'subscription.access_request_approve' THEN RAISE EXCEPTION 'audit down'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER m07_fail_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION m07_fail_audit();
    `);
    try {
      expect((await approve(id)).status).toBe(500);
    } finally {
      await pool().query('DROP TRIGGER m07_fail_audit ON admin_audit_logs; DROP FUNCTION m07_fail_audit()');
    }
    const after = await pool().query<{ status: string }>('SELECT status FROM subscription_access_requests WHERE id = $1', [
      id,
    ]);
    expect(after.rows[0]!.status).toBe('pending');
    expect((await pool().query('SELECT 1 FROM user_subscriptions WHERE user_id = $1', [member.id])).rowCount).toBe(0);
    expect(await auditActions()).toEqual([]);
    expect(await notices(member.id)).toEqual([]);
  });

  it('rejects a request with a reason the member can see', async () => {
    const id = (await requestPlan(memberAuth, 'plus')).body.data.id as string;
    expect((await api().post(`${ADMIN}/access-requests/${id}/reject`).set(admin.auth).send({})).status).toBe(400);
    const res = await api()
      .post(`${ADMIN}/access-requests/${id}/reject`)
      .set(admin.auth)
      .send({ reason: 'Plus is invitation-only this month' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ request: { status: 'rejected' }, subscription: null });
    expect(await auditActions()).toEqual(['subscription.access_request_reject']);

    const mine = await api().get(`${BASE}/me/access-requests`).set(memberAuth.auth);
    expect(mine.body.data.items[0]).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Plus is invitation-only this month',
    });
    const sent = await notices(member.id);
    expect(sent[0]!.title).toBe('Your Plus request was declined');
    expect(sent[0]!.body).not.toContain('invitation-only');

    const rejected = await api().get(`${ADMIN}/access-requests?status=rejected`).set(admin.auth);
    expect(rejected.body.data.items.map((r: { id: string }) => r.id)).toEqual([id]);
    expect((await api().get(`${ADMIN}/access-requests`).set(admin.auth)).body.data.items).toEqual([]);
  });

  it('pages the review queue with a cursor', async () => {
    await requestPlan(memberAuth, 'plus');
    await requestPlan(otherAuth, 'pro');
    const first = await api().get(`${ADMIN}/access-requests?limit=1`).set(admin.auth);
    expect(first.body.data.items).toHaveLength(1);
    expect(first.body.data.nextCursor).toBe(first.body.data.items[0].id);
    const second = await api().get(`${ADMIN}/access-requests?limit=1&cursor=${first.body.data.nextCursor}`).set(admin.auth);
    expect(second.body.data.items).toHaveLength(1);
    expect(second.body.data.nextCursor).toBeNull();
    expect(second.body.data.items[0].id).not.toBe(first.body.data.items[0].id);
    const bad = await api()
      .get(`${ADMIN}/access-requests?cursor=00000000-0000-4000-8000-000000000000`)
      .set(admin.auth);
    expect(bad.status).toBe(400);
  });

  // ------------------------------------------------------------------------------------------------ lifecycle

  it('expires elapsed subscriptions once and tells the member', async () => {
    await api()
      .post(`${ADMIN}/members/${member.id}/grant`)
      .set(admin.auth)
      .send({ planCode: 'plus', validity: { kind: 'monthly' } })
      .expect(201);
    await pool().query(
      `UPDATE user_subscriptions SET starts_at = now() - interval '40 days', expires_at = now() - interval '1 minute'
        WHERE user_id = $1`,
      [member.id],
    );
    expect((await runLifecycle()).expired).toBe(1);
    expect((await runLifecycle()).expired).toBe(0);
    const row = await pool().query<{ status: string }>('SELECT status FROM user_subscriptions WHERE user_id = $1', [
      member.id,
    ]);
    expect(row.rows[0]!.status).toBe('expired');
    const sent = await notices(member.id);
    expect(sent).toEqual([
      expect.objectContaining({ title: 'Your Plus plan has ended', status: 'scheduled', destination: 'subscription' }),
    ]);
  });

  it('reminds once per expiry before a non-renewing subscription ends, and again after an extension', async () => {
    await api()
      .post(`${ADMIN}/members/${member.id}/grant`)
      .set(admin.auth)
      .send({ planCode: 'plus', validity: { kind: 'monthly' } })
      .expect(201);
    await pool().query(
      `UPDATE user_subscriptions SET starts_at = now() - interval '28 days', expires_at = now() + interval '2 days'
        WHERE user_id = $1`,
      [member.id],
    );
    expect((await runLifecycle()).expiryReminders).toBe(1);
    expect((await runLifecycle()).expiryReminders).toBe(0);
    expect((await notices(member.id))[0]!.title).toBe('Your Plus plan ends soon');

    // An extension that still ends within the lead time gets a fresh reminder for the new expiry.
    await pool().query(`UPDATE user_subscriptions SET expires_at = expires_at + interval '12 hours' WHERE user_id = $1`, [
      member.id,
    ]);
    expect((await runLifecycle()).expiryReminders).toBe(1);

    // A grant shorter than the lead is not told at once that it ends soon.
    await api()
      .post(`${ADMIN}/members/${other.id}/grant`)
      .set(admin.auth)
      .send({ planCode: 'plus', validity: { kind: 'days', days: 2 } })
      .expect(201);
    expect((await runLifecycle()).expiryReminders).toBe(0);
  });

  it('sends one usage warning per window for the highest threshold and drops stale ones', async () => {
    const thisWeek = await pool().query<{ week: string; month: string; lastWeek: string }>(
      `SELECT to_char(ai_allowance_period_start('weekly', now()), 'YYYY-MM-DD') AS week,
              to_char(ai_allowance_period_start('monthly', now()), 'YYYY-MM-DD') AS month,
              to_char(ai_allowance_period_start('weekly', now() - interval '7 days'), 'YYYY-MM-DD') AS "lastWeek"`,
    );
    const { week, month, lastWeek } = thisWeek.rows[0]!;
    // Warnings are re-checked against current usage before sending, so make the recorded thresholds true
    // (TEST DATA: Free 10 units per week and per month, all 10 used today).
    await pool().query(
      `INSERT INTO ai_allowance_policies (plan_code, period, unit_limit) VALUES ('free', 'weekly', 10), ('free', 'monthly', 10)`,
    );
    await pool().query(
      `INSERT INTO user_ai_usage (user_id, usage_date, action_type, request_count, allowance_units)
       VALUES ($1, (now() AT TIME ZONE 'UTC')::date, 'coach_chat', 10, 10)`,
      [member.id],
    );
    onTestFinished(async () => {
      await pool().query(`DELETE FROM ai_allowance_policies WHERE plan_code = 'free'`);
      await pool().query('DELETE FROM user_ai_usage WHERE user_id = $1', [member.id]);
    });
    await pool().query(
      `INSERT INTO ai_allowance_warning_deliveries (user_id, period, period_start, plan_code, threshold) VALUES
         ($1, 'weekly', $2, 'free', 80), ($1, 'weekly', $2, 'free', 90), ($1, 'monthly', $3, 'free', 100),
         ($1, 'weekly', $4, 'free', 80)`,
      [member.id, week, month, lastWeek],
    );
    const summary = await runLifecycle();
    expect(summary).toMatchObject({ warningsProcessed: 4, usageWarnings: 2 });
    expect((await notices(member.id)).map((n) => [n.title, n.destination]).sort()).toEqual([
      ['You have used 90% of your weekly AI allowance', 'ai_usage'],
      ['You have used all of your monthly AI allowance', 'ai_usage'],
    ]);
    const pending = await pool().query('SELECT 1 FROM ai_allowance_warning_deliveries WHERE notified_at IS NULL');
    expect(pending.rowCount).toBe(0);
    expect((await runLifecycle()).usageWarnings).toBe(0);
  });

  it('delivers system notices to the member inbox through the dispatcher pipeline', async () => {
    const id = (await requestPlan(memberAuth, 'plus')).body.data.id as string;
    await api().post(`${ADMIN}/access-requests/${id}/reject`).set(admin.auth).send({ reason: 'Not now' }).expect(200);
    // Fan-out is what the dispatcher does first; run it directly so the test does not depend on push configuration.
    await pool().query(`UPDATE notification_campaigns SET scheduled_at = now() - interval '1 second'`);
    const dispatcher = ctx.container.notifications?.dispatcher;
    if (dispatcher) {
      await dispatcher.runOnce();
      const inbox = await api().get('/api/v1/notifications').set(memberAuth.auth);
      expect(inbox.status).toBe(200);
      expect(JSON.stringify(inbox.body.data)).toContain('Your Plus request was declined');
      expect(JSON.stringify(inbox.body.data)).toContain('"category":"subscription"');
    } else {
      expect(await notices(member.id)).toHaveLength(1);
    }
  });

  // ------------------------------------------------------------------------------------------------ plan changes (M07-C)

  describe('usage warnings across plan changes', () => {
    /** TEST DATA allowances (weekly units); coach_chat costs 1 unit. */
    const usePolicies = async (limits: Record<string, number>) => {
      for (const [plan, limit] of Object.entries(limits)) {
        await pool().query(`INSERT INTO ai_allowance_policies (plan_code, period, unit_limit) VALUES ($1, 'weekly', $2)`, [
          plan,
          limit,
        ]);
      }
      onTestFinished(async () => {
        await pool().query('DELETE FROM ai_allowance_policies');
      });
    };
    const spend = async (userId: string, times = 1): Promise<string[]> => {
      const outcomes: string[] = [];
      for (let i = 0; i < times; i += 1) {
        try {
          await ctx.container.appSettings!.aiUsageGate.run({ userId, action: 'coach_chat' }, async () =>
            markAiRequestDispatched(),
          );
          outcomes.push('ok');
        } catch (error) {
          if (!isAppError(error)) throw error;
          outcomes.push(error.code);
        }
      }
      return outcomes;
    };
    const titles = async (userId: string) => (await notices(userId)).map((n) => n.title);
    const recorded = async (userId: string) =>
      (
        await pool().query<{ w: string }>(
          `SELECT plan_code || ':' || threshold AS w FROM ai_allowance_warning_deliveries WHERE user_id = $1
            ORDER BY plan_code, threshold`,
          [userId],
        )
      ).rows.map((r) => r.w);
    const ALL = 'You have used all of your weekly AI allowance';

    it('warns again at 80/90% of the new plan after an upgrade in the same window', async () => {
      await usePolicies({ free: 4, pro: 10 });
      const user = await seedUser(pool());
      expect(await spend(user.id, 5)).toEqual(['ok', 'ok', 'ok', 'ok', 'AI_ALLOWANCE_EXCEEDED']);
      expect(await runLifecycle()).toMatchObject({ warningsProcessed: 3, usageWarnings: 1 });
      expect(await titles(user.id)).toEqual([ALL]);

      await api()
        .post(`${ADMIN}/members/${user.id}/grant`)
        .set(admin.auth)
        .send({ planCode: 'pro', validity: { kind: 'monthly' } })
        .expect(201);
      expect(await spend(user.id, 4)).toEqual(['ok', 'ok', 'ok', 'ok']); // 8 of 10
      expect(await recorded(user.id)).toEqual(['free:80', 'free:90', 'free:100', 'pro:80']);
      expect((await runLifecycle()).usageWarnings).toBe(1);
      expect(await spend(user.id)).toEqual(['ok']); // 9 of 10
      expect((await runLifecycle()).usageWarnings).toBe(1);
      expect(await titles(user.id)).toEqual([
        ALL,
        'You have used 80% of your weekly AI allowance',
        'You have used 90% of your weekly AI allowance',
      ]);

      const view = await api().get(`${ADMIN}/members/${user.id}/ai-usage`).set(admin.auth);
      expect(view.status).toBe(200);
      // The administrator sees the current plan's crossings only.
      expect(view.body.data.allowance.warnings.map((w: { threshold: number }) => w.threshold)).toEqual([80, 90]);
    });

    it('drops pending warnings of the previous plan after a downgrade and warns on the new plan', async () => {
      await usePolicies({ plus: 9, pro: 10 });
      const user = await seedUser(pool());
      await api()
        .post(`${ADMIN}/members/${user.id}/grant`)
        .set(admin.auth)
        .send({ planCode: 'pro', validity: { kind: 'monthly' } })
        .expect(201);
      expect(await spend(user.id, 8)).toEqual(Array(8).fill('ok')); // Pro 80% recorded, not yet notified

      const down = await api()
        .post(`${ADMIN}/members/${user.id}/change-plan`)
        .set(admin.auth)
        .send({ planCode: 'plus', reason: 'Downgrade' });
      expect(down.status).toBe(200);
      expect(down.body.data.direction).toBe('downgrade');
      expect(await spend(user.id, 2)).toEqual(['ok', 'AI_ALLOWANCE_EXCEEDED']); // 9 of 9 on Plus

      // Pro's 80% is stale; Plus's 80/90/100 collapse into one "all used" notice.
      expect(await runLifecycle()).toMatchObject({ warningsProcessed: 4, usageWarnings: 1 });
      expect(await titles(user.id)).toEqual([ALL]);
    });

    it('never repeats a warning across lifecycle runs or a return to an earlier plan', async () => {
      await usePolicies({ free: 4, plus: 5 });
      const user = await seedUser(pool());
      expect(await spend(user.id, 4)).toEqual(Array(4).fill('ok')); // Free 100%
      expect((await runLifecycle()).usageWarnings).toBe(1);
      for (let i = 0; i < 3; i += 1) expect(await runLifecycle()).toMatchObject({ warningsProcessed: 0, usageWarnings: 0 });

      await api()
        .post(`${ADMIN}/members/${user.id}/grant`)
        .set(admin.auth)
        .send({ planCode: 'plus', validity: { kind: 'monthly' } })
        .expect(201);
      expect(await spend(user.id)).toEqual(['ok']); // Plus 5 of 5
      expect((await runLifecycle()).usageWarnings).toBe(1);

      // Back on Free in the same window: its warnings were already recorded, so nothing new is queued.
      await api().post(`${ADMIN}/members/${user.id}/revoke`).set(admin.auth).send({ reason: 'Ended' }).expect(200);
      expect(await spend(user.id)).toEqual(['AI_ALLOWANCE_EXCEEDED']);
      expect((await runLifecycle()).usageWarnings).toBe(0);
      expect(await titles(user.id)).toEqual([ALL, ALL]);
    });
  });
});
