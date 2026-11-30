import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Database, PgUnitOfWork } from '../../../src/database/transaction.js';
import { createSubscriptionsModule } from '../../../src/modules/subscriptions/index.js';
import {
  createTestContext,
  login,
  seedUser,
  type LoggedIn,
  type SeededUser,
  type TestContext,
} from '../../helpers/test-app.js';

/**
 * Administrator subscription API (Monetization M04) over HTTP against the real container and PostgreSQL:
 * authorisation, every endpoint's contract, server-side entitlement resolution, and one admin_audit_logs row per
 * write, committed (or rolled back) with the change it records.
 */
describe('admin subscriptions API over HTTP (real container + PostgreSQL)', () => {
  const BASE = '/api/v1/admin/subscriptions';
  let ctx: TestContext;
  let admin: LoggedIn;
  let adminUser: SeededUser;
  let memberAuth: LoggedIn;
  let member: SeededUser;
  let other: SeededUser;

  const api = () => request(ctx.app);
  const pool = () => ctx.db.pool;
  const auditRows = async (action: string) =>
    (
      await pool().query<{
        admin_id: string;
        target_user_id: string | null;
        details: Record<string, unknown>;
      }>(
        'SELECT admin_id, target_user_id, details FROM admin_audit_logs WHERE action = $1 ORDER BY created_at',
        [action],
      )
    ).rows;
  const today = () => new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestContext();
    adminUser = await seedUser(ctx.db.pool, { role: 'admin' });
    admin = await login(ctx.app, adminUser);
    member = await seedUser(ctx.db.pool, { email: `member.${Date.now()}@example.test` });
    memberAuth = await login(ctx.app, member);
    other = await seedUser(ctx.db.pool);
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
    await pool().query('DELETE FROM gemini_usage_events');
  });

  // ---------------------------------------------------------------------------------------------
  describe('authentication and authorization', () => {
    const uuid = '00000000-0000-4000-8000-000000000000';
    const routes: [method: 'get' | 'post' | 'put' | 'delete', path: string][] = [
      ['get', `${BASE}/members/lookup?email=a@b.test`],
      ['get', `${BASE}/members/${uuid}`],
      ['get', `${BASE}/members/${uuid}/history`],
      ['get', `${BASE}/members/${uuid}/ai-usage`],
      ['post', `${BASE}/members/${uuid}/grant`],
      ['post', `${BASE}/members/${uuid}/extend`],
      ['post', `${BASE}/members/${uuid}/change-plan`],
      ['post', `${BASE}/members/${uuid}/revoke`],
      ['get', `${BASE}/members/${uuid}/adjustments`],
      ['post', `${BASE}/members/${uuid}/adjustments`],
      ['post', `${BASE}/members/${uuid}/adjustments/${uuid}/revoke`],
      ['get', `${BASE}/plans`],
      ['put', `${BASE}/plans/plus/allowances/monthly`],
      ['delete', `${BASE}/plans/plus/allowances/monthly`],
      ['get', `${BASE}/feature-weights`],
      ['put', `${BASE}/feature-weights/coach_chat`],
    ];

    it.each(routes)(
      '%s %s needs a session (401) and the subscriptions permission (403 for members)',
      async (m, path) => {
        const anonymous = await api()[m](path).send({});
        expect(anonymous.status).toBe(401);
        const asMember = await api()[m](path).set(memberAuth.auth).send({});
        expect(asMember.status).toBe(403);
        expect(asMember.body.error.code).toBe('FORBIDDEN');
      },
    );

    it('is published in the OpenAPI document', async () => {
      const res = await api().get('/api/v1/openapi.json');
      expect(res.status).toBe(200);
      const paths = Object.keys(res.body.paths as Record<string, unknown>);
      expect(paths).toEqual(
        expect.arrayContaining([
          `${BASE}/members/lookup`,
          `${BASE}/members/{userId}/ai-usage`,
          `${BASE}/plans/{planCode}/allowances/{period}`,
          `${BASE}/feature-weights/{action}`,
        ]),
      );
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('member lookup and entitlement', () => {
    it('finds a member by email case-insensitively and resolves the default plan on the server', async () => {
      const res = await api()
        .get(`${BASE}/members/lookup`)
        .query({ email: `  ${member.email.toUpperCase()} ` })
        .set(admin.auth);
      expect(res.status).toBe(200);
      expect(res.body.data.member).toMatchObject({ id: member.id, email: member.email, role: 'member' });
      expect(res.body.data.member).not.toHaveProperty('passwordHash');
      expect(res.body.data.entitlement).toMatchObject({
        source: 'default',
        accessExpiresAt: null,
        subscription: null,
        plan: { code: 'free', isDefault: true },
      });
    });

    it('answers 404 for an unknown email or user and 400 for a malformed one', async () => {
      const unknown = await api()
        .get(`${BASE}/members/lookup`)
        .query({ email: 'nobody@example.test' })
        .set(admin.auth);
      expect(unknown.status).toBe(404);
      expect(unknown.body.error.code).toBe('USER_NOT_FOUND');
      const missing = await api().get(`${BASE}/members/00000000-0000-4000-8000-000000000000`).set(admin.auth);
      expect(missing.status).toBe(404);
      const malformed = await api()
        .get(`${BASE}/members/lookup`)
        .query({ email: 'not-an-email' })
        .set(admin.auth);
      expect(malformed.status).toBe(400);
      const badId = await api().get(`${BASE}/members/not-a-uuid`).set(admin.auth);
      expect(badId.status).toBe(400);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('subscription lifecycle', () => {
    it('grants, extends, upgrades and revokes with history, billing records and one audit row each', async () => {
      const grant = await api()
        .post(`${BASE}/members/${member.id}/grant`)
        .set(admin.auth)
        .set('User-Agent', 'm04-test')
        .send({ planCode: 'plus', validity: { kind: 'monthly' }, note: 'Launch promo' });
      expect(grant.status).toBe(201);
      expect(grant.body.data).toMatchObject({
        userId: member.id,
        planCode: 'plus',
        provider: 'manual',
        status: 'active',
        grantedBy: adminUser.id,
      });
      const firstExpiry = new Date(grant.body.data.expiresAt as string).getTime();

      const view = await api().get(`${BASE}/members/${member.id}`).set(admin.auth);
      expect(view.body.data.entitlement).toMatchObject({ source: 'subscription', plan: { code: 'plus' } });

      const again = await api()
        .post(`${BASE}/members/${member.id}/grant`)
        .set(admin.auth)
        .send({ planCode: 'pro', validity: { kind: 'monthly' } });
      expect(again.status).toBe(409);

      const extend = await api()
        .post(`${BASE}/members/${member.id}/extend`)
        .set(admin.auth)
        .send({ validity: { kind: 'days', days: 10 }, reason: 'Support goodwill' });
      expect(extend.status).toBe(200);
      expect(new Date(extend.body.data.expiresAt as string).getTime()).toBe(firstExpiry + 10 * 86_400_000);

      const upgrade = await api()
        .post(`${BASE}/members/${member.id}/change-plan`)
        .set(admin.auth)
        .send({ planCode: 'pro', reason: 'Upgrade' });
      expect(upgrade.status).toBe(200);
      expect(upgrade.body.data.direction).toBe('upgrade');
      expect(upgrade.body.data.previous.status).toBe('superseded');
      expect(upgrade.body.data.subscription.planCode).toBe('pro');

      const revokeWithoutReason = await api()
        .post(`${BASE}/members/${member.id}/revoke`)
        .set(admin.auth)
        .send({});
      expect(revokeWithoutReason.status).toBe(400);
      const revoke = await api()
        .post(`${BASE}/members/${member.id}/revoke`)
        .set(admin.auth)
        .send({ reason: 'Granted by mistake' });
      expect(revoke.status).toBe(200);
      expect(revoke.body.data).toMatchObject({ status: 'revoked', revokedBy: adminUser.id });

      const after = await api().get(`${BASE}/members/${member.id}`).set(admin.auth);
      expect(after.body.data.entitlement).toMatchObject({ source: 'default', plan: { code: 'free' } });

      const history = await api().get(`${BASE}/members/${member.id}/history`).set(admin.auth);
      expect(history.status).toBe(200);
      expect(history.body.data.subscriptions).toHaveLength(2);
      expect(history.body.data.events.length).toBeGreaterThanOrEqual(4);
      expect(history.body.data.billingRecords.length).toBeGreaterThanOrEqual(3);
      for (const record of history.body.data.billingRecords as {
        recordType: string;
        amountMinor: number;
      }[]) {
        expect(record).toMatchObject({ recordType: 'complimentary', amountMinor: 0 });
      }

      for (const action of [
        'subscription.grant',
        'subscription.extend',
        'subscription.change_plan',
        'subscription.revoke',
      ]) {
        const rows = await auditRows(action);
        expect(rows, action).toHaveLength(1);
        expect(rows[0]).toMatchObject({ admin_id: adminUser.id, target_user_id: member.id });
      }
      const { rows: ua } = await pool().query<{ user_agent: string }>(
        "SELECT user_agent FROM admin_audit_logs WHERE action = 'subscription.grant'",
      );
      expect(ua[0]!.user_agent).toBe('m04-test');
      // The refused second grant changed nothing and wrote no audit row.
      expect(await auditRows('subscription.grant')).toHaveLength(1);
    });

    it('rejects unknown fields, unknown plans and out-of-range validity', async () => {
      const extra = await api()
        .post(`${BASE}/members/${member.id}/grant`)
        .set(admin.auth)
        .send({ planCode: 'plus', validity: { kind: 'monthly' }, provider: 'revenuecat' });
      expect(extra.status).toBe(400);
      const noPlan = await api()
        .post(`${BASE}/members/${member.id}/grant`)
        .set(admin.auth)
        .send({ planCode: 'gold', validity: { kind: 'monthly' } });
      expect([404, 422]).toContain(noPlan.status);
      const zeroDays = await api()
        .post(`${BASE}/members/${member.id}/grant`)
        .set(admin.auth)
        .send({ planCode: 'plus', validity: { kind: 'days', days: 0 } });
      expect(zeroDays.status).toBe(400);
      const { rows } = await pool().query('SELECT 1 FROM user_subscriptions WHERE user_id = $1', [member.id]);
      expect(rows).toHaveLength(0);
      expect(await auditRows('subscription.grant')).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('plans, allowance policies and feature weights', () => {
    it('lists the plan catalogue with prices and active policies', async () => {
      const res = await api().get(`${BASE}/plans`).set(admin.auth);
      expect(res.status).toBe(200);
      const codes = (res.body.data as { plan: { code: string } }[]).map((e) => e.plan.code);
      expect(codes).toEqual(['free', 'plus', 'pro']);
      const plus = (res.body.data as { plan: { code: string }; prices: { amountMinor: number }[] }[]).find(
        (e) => e.plan.code === 'plus',
      )!;
      expect(plus.prices.map((p) => p.amountMinor).sort((a, b) => a - b)).toEqual([9900, 99900]);
    });

    it('sets, replaces and removes a policy, keeping history and auditing each change', async () => {
      const first = await api()
        .put(`${BASE}/plans/plus/allowances/monthly`)
        .set(admin.auth)
        .send({ unitLimit: 300, warningThresholds: [100, 80, 90, 80] });
      expect(first.status).toBe(200);
      expect(first.body.data).toMatchObject({
        planCode: 'plus',
        period: 'monthly',
        unitLimit: 300,
        isActive: true,
      });
      expect(first.body.data.warningThresholds).toEqual([80, 90, 100]);

      const second = await api()
        .put(`${BASE}/plans/plus/allowances/monthly`)
        .set(admin.auth)
        .send({ unitLimit: 500 });
      expect(second.status).toBe(200);
      expect(second.body.data.unitLimit).toBe(500);

      const catalogue = await api().get(`${BASE}/plans`).set(admin.auth);
      const plus = (
        catalogue.body.data as { plan: { code: string }; allowancePolicies: { unitLimit: number }[] }[]
      ).find((e) => e.plan.code === 'plus')!;
      expect(plus.allowancePolicies.map((p) => p.unitLimit)).toEqual([500]);
      const { rows: all } = await pool().query(
        "SELECT is_active FROM ai_allowance_policies WHERE plan_code = 'plus'",
      );
      expect(all).toHaveLength(2);

      const audits = await auditRows('subscription.allowance_policy_set');
      expect(audits).toHaveLength(2);
      expect(audits[1]!.details).toMatchObject({ unitLimit: 500, previous: { unitLimit: 300 } });

      const removed = await api().delete(`${BASE}/plans/plus/allowances/monthly`).set(admin.auth);
      expect(removed.status).toBe(200);
      expect(removed.body.data.isActive).toBe(false);
      const again = await api().delete(`${BASE}/plans/plus/allowances/monthly`).set(admin.auth);
      expect(again.status).toBe(404);
      expect(await auditRows('subscription.allowance_policy_remove')).toHaveLength(1);
    });

    it('validates policy input and rejects unknown plans', async () => {
      const badThreshold = await api()
        .put(`${BASE}/plans/plus/allowances/weekly`)
        .set(admin.auth)
        .send({ unitLimit: 10, warningThresholds: [0] });
      expect(badThreshold.status).toBe(400);
      const badPeriod = await api()
        .put(`${BASE}/plans/plus/allowances/quarterly`)
        .set(admin.auth)
        .send({ unitLimit: 10 });
      expect(badPeriod.status).toBe(400);
      const unknownPlan = await api()
        .put(`${BASE}/plans/gold/allowances/weekly`)
        .set(admin.auth)
        .send({ unitLimit: 10 });
      expect(unknownPlan.status).toBe(404);
      expect(await auditRows('subscription.allowance_policy_set')).toHaveLength(0);
    });

    it('changes a feature weight, keeps the previous one as history and applies it to the next quote', async () => {
      const { rows: before } = await pool().query<{ id: string; units: number }>(
        "SELECT id, units FROM ai_feature_unit_weights WHERE action_type = 'workout_generator' AND is_active",
      );
      try {
        const res = await api()
          .put(`${BASE}/feature-weights/workout_generator`)
          .set(admin.auth)
          .send({ units: 7 });
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ action: 'workout_generator', units: 7, isActive: true });
        const list = await api().get(`${BASE}/feature-weights`).set(admin.auth);
        const workout = (list.body.data as { action: string; units: number; isActive: boolean }[]).filter(
          (w) => w.action === 'workout_generator',
        );
        expect(workout.filter((w) => w.isActive).map((w) => w.units)).toEqual([7]);
        expect(workout.length).toBeGreaterThanOrEqual(2);
        // The AI quota's allowance provider reads the new weight on the next request (no cache).
        const quoteService = createSubscriptionsModule({
          db: new Database(pool()),
          uow: new PgUnitOfWork(new Database(pool())),
        }).allowance;
        const quote = await quoteService.quote(member.id, 'workout_generator', new Date());
        expect(quote.unitWeight).toBe(7);
        expect((await auditRows('subscription.feature_weight_set'))[0]!.details).toMatchObject({
          action: 'workout_generator',
          units: 7,
          previousUnits: before[0]?.units ?? null,
        });
        const invalid = await api()
          .put(`${BASE}/feature-weights/nutrition`)
          .set(admin.auth)
          .send({ units: 1 });
        expect(invalid.status).toBe(400);
      } finally {
        // Restore the seeded weight for the other tests in this file.
        await pool().query(
          "DELETE FROM ai_feature_unit_weights WHERE action_type = 'workout_generator' AND id <> $1",
          [before[0]!.id],
        );
        await pool().query(
          'UPDATE ai_feature_unit_weights SET is_active = true, deactivated_at = NULL WHERE id = $1',
          [before[0]!.id],
        );
      }
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('per-member adjustments', () => {
    it('creates and revokes a bonus scoped to its member, with audit rows', async () => {
      const endsAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
      const created = await api()
        .post(`${BASE}/members/${member.id}/adjustments`)
        .set(admin.auth)
        .send({ type: 'bonus', period: 'monthly', units: 50, endsAt, reason: 'Beta tester' });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({
        userId: member.id,
        type: 'bonus',
        units: 50,
        revokedAt: null,
      });
      const id = created.body.data.id as string;

      const list = await api().get(`${BASE}/members/${member.id}/adjustments`).set(admin.auth);
      expect((list.body.data as { id: string }[]).map((a) => a.id)).toEqual([id]);

      // Another member's id cannot revoke it.
      const wrongMember = await api()
        .post(`${BASE}/members/${other.id}/adjustments/${id}/revoke`)
        .set(admin.auth)
        .send({});
      expect(wrongMember.status).toBe(404);

      const revoked = await api()
        .post(`${BASE}/members/${member.id}/adjustments/${id}/revoke`)
        .set(admin.auth)
        .send({ reason: 'Ended early' });
      expect(revoked.status).toBe(200);
      expect(revoked.body.data.revokedBy).toBe(adminUser.id);
      const twice = await api()
        .post(`${BASE}/members/${member.id}/adjustments/${id}/revoke`)
        .set(admin.auth)
        .send({});
      expect(twice.status).toBe(404);

      expect(await auditRows('subscription.allowance_adjustment_create')).toHaveLength(1);
      const revokeAudit = await auditRows('subscription.allowance_adjustment_revoke');
      expect(revokeAudit).toHaveLength(1);
      expect(revokeAudit[0]).toMatchObject({ target_user_id: member.id, details: { reason: 'Ended early' } });
    });

    it('rejects a bonus without an end date, a past end date and a missing reason', async () => {
      const noEnd = await api()
        .post(`${BASE}/members/${member.id}/adjustments`)
        .set(admin.auth)
        .send({ type: 'bonus', period: 'weekly', units: 5, reason: 'x' });
      expect(noEnd.status).toBe(400);
      const past = await api().post(`${BASE}/members/${member.id}/adjustments`).set(admin.auth).send({
        type: 'override',
        period: 'weekly',
        units: 5,
        endsAt: '2020-01-01T00:00:00.000Z',
        reason: 'x',
      });
      expect(past.status).toBe(400);
      const noReason = await api()
        .post(`${BASE}/members/${member.id}/adjustments`)
        .set(admin.auth)
        .send({ type: 'override', period: 'weekly', units: 5 });
      expect(noReason.status).toBe(400);
      expect(await auditRows('subscription.allowance_adjustment_create')).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('per-member AI usage', () => {
    it('reports allowance windows from the ledger and tokens/cost from provider telemetry, side by side', async () => {
      await api().put(`${BASE}/plans/free/allowances/monthly`).set(admin.auth).send({ unitLimit: 40 });
      const day = today();
      await pool().query(
        `INSERT INTO user_ai_usage (user_id, usage_date, action_type, request_count, allowance_units)
         VALUES ($1, $2, 'coach_chat', 6, 4), ($1, $2, 'meal_photo', 2, 6), ($3, $2, 'coach_chat', 9, 9)`,
        [member.id, day, other.id],
      );
      await pool().query(
        `INSERT INTO gemini_usage_events
           (request_id, user_id, feature, model, status, input_tokens, output_tokens, cached_tokens, total_tokens,
            estimated_cost_usd)
         VALUES ('r1', $1, 'coach_chat', 'm', 'success', 100, 50, 10, 150, 0.0015),
                ('r2', $1, 'coach_chat', 'm', 'error', 20, 0, 0, 20, 0.0002),
                ('r3', $2, 'coach_chat', 'm', 'success', 999, 999, 0, 1998, 1)`,
        [member.id, other.id],
      );

      const res = await api().get(`${BASE}/members/${member.id}/ai-usage`).set(admin.auth);
      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data).toMatchObject({ userId: member.id, planCode: 'free', range: { to: day } });
      const monthly = (data.allowance.windows as { period: string }[]).find((w) => w.period === 'monthly');
      expect(monthly).toMatchObject({ unitLimit: 40, unitsUsed: 10, unitsRemaining: 30, percentUsed: 25 });
      expect(data.totals).toMatchObject({
        requests: 8,
        allowanceUnits: 10,
        providerRequests: 2,
        failedProviderRequests: 1,
        inputTokens: 120,
        outputTokens: 50,
        cachedTokens: 10,
      });
      expect(data.totals.estimatedCostUsd).toBeCloseTo(0.0017, 6);
      const coach = (data.byFeature as { feature: string; requests: number }[]).find(
        (f) => f.feature === 'coach_chat',
      );
      expect(coach).toMatchObject({ requests: 6, allowanceUnits: 4, providerRequests: 2 });
      expect(data.daily).toHaveLength(2);
    });

    it('rejects an inverted or too-long range', async () => {
      const inverted = await api()
        .get(`${BASE}/members/${member.id}/ai-usage`)
        .query({ from: '2026-03-10', to: '2026-03-01' })
        .set(admin.auth);
      expect(inverted.status).toBe(400);
      const tooLong = await api()
        .get(`${BASE}/members/${member.id}/ai-usage`)
        .query({ from: '2026-01-01', to: '2026-06-01' })
        .set(admin.auth);
      expect(tooLong.status).toBe(400);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('transactional audit', () => {
    it('rolls the change back when its audit row cannot be written', async () => {
      // A temporary constraint makes the audit insert fail after the policy row was written in the same transaction.
      await pool().query(
        "ALTER TABLE admin_audit_logs ADD CONSTRAINT m04_test_block CHECK (action <> 'subscription.allowance_policy_set')",
      );
      try {
        const res = await api()
          .put(`${BASE}/plans/pro/allowances/weekly`)
          .set(admin.auth)
          .send({ unitLimit: 99 });
        expect(res.status).toBeGreaterThanOrEqual(400); // the database error is mapped (409); nothing commits
        const { rows } = await pool().query("SELECT 1 FROM ai_allowance_policies WHERE plan_code = 'pro'");
        expect(rows).toHaveLength(0);
      } finally {
        await pool().query('ALTER TABLE admin_audit_logs DROP CONSTRAINT m04_test_block');
      }
    });
  });
});
