import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Database, PgUnitOfWork } from '../../../src/database/transaction.js';
import { createSubscriptionsModule, type SubscriptionsModule } from '../../../src/modules/subscriptions/index.js';
import { createActor, type Actor } from '../../../src/shared/auth/actor.js';
import { isAppError } from '../../../src/shared/errors/app-error.js';
import { seedUser } from '../../helpers/test-app.js';
import { createTestDatabase, type TestDatabase } from '../../helpers/test-database.js';

/**
 * Monetization M02: the subscription and entitlement engine against real PostgreSQL (migration 0037).
 * Covers the complimentary lifecycle (grant, extend, upgrade, downgrade, revoke), expiry (read-time and sweep),
 * concurrency, member isolation, authorisation and provider-independent entitlement.
 */

const BASE = new Date('2026-12-01T10:00:00Z');
const DAY = 86_400_000;

let db: TestDatabase;
let now: Date;
let mod: SubscriptionsModule;
let admin: Actor;

beforeAll(async () => {
  db = await createTestDatabase();
  const database = new Database(db.pool);
  mod = createSubscriptionsModule({ db: database, uow: new PgUnitOfWork(database), clock: () => now });
  admin = actorFor((await seedUser(db.pool, { role: 'admin' })).id, 'admin');
}, 180_000);

afterAll(async () => {
  await db?.drop();
});

beforeEach(() => {
  now = BASE;
});

function actorFor(userId: string, role: 'admin' | 'member' = 'member'): Actor {
  return createActor({ userId, sessionId: randomUUID(), role });
}

async function newMember(): Promise<string> {
  return (await seedUser(db.pool)).id;
}

const advance = (days: number) => {
  now = new Date(now.getTime() + days * DAY);
};

async function failure(promise: Promise<unknown>): Promise<{ code: string; details: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return { code: error.code, details: error.details };
    throw error;
  }
  throw new Error('expected the operation to fail');
}

async function statusOf(subscriptionId: string): Promise<string> {
  const { rows } = await db.pool.query<{ status: string }>('SELECT status FROM user_subscriptions WHERE id = $1', [
    subscriptionId,
  ]);
  return rows[0]!.status;
}

/** A store-sold subscription, inserted the way a provider integration (M07) will. */
async function insertProviderSubscription(
  userId: string,
  extra: { status?: string; expiresAt?: Date; provider?: string } = {},
): Promise<string> {
  const { rows } = await db.pool.query<{ id: string }>(
    `INSERT INTO user_subscriptions
       (user_id, plan_code, price_id, billing_period, grant_type, provider, store, provider_subscription_id, status,
        starts_at, expires_at, auto_renew)
     SELECT $1, 'pro', id, 'monthly', 'paid', $2, 'play_store', $3, $4, $5, $6, true
       FROM subscription_plan_prices WHERE plan_code = 'pro' AND billing_period = 'monthly' AND is_active
     RETURNING id`,
    [
      userId,
      extra.provider ?? 'revenuecat',
      `GPA.${randomUUID()}`,
      extra.status ?? 'active',
      new Date(now.getTime() - DAY),
      extra.expiresAt ?? new Date(now.getTime() + 30 * DAY),
    ],
  );
  return rows[0]!.id;
}

describe('complimentary subscription lifecycle', () => {
  it('grants, extends, upgrades, downgrades and revokes, recording every step', async () => {
    const userId = await newMember();
    const member = actorFor(userId);

    expect((await mod.getEntitlement.execute(member, userId)).plan.code).toBe('free');

    const granted = await mod.grant.execute(admin, {
      userId,
      planCode: 'plus',
      validity: { kind: 'monthly' },
      note: 'Beta tester',
    });
    expect(granted).toMatchObject({
      planCode: 'plus',
      status: 'active',
      grantType: 'complimentary',
      provider: 'manual',
      billingPeriod: 'monthly',
      grantedBy: admin.userId,
      grantNote: 'Beta tester',
    });
    expect(granted.expiresAt.toISOString()).toBe('2027-01-01T10:00:00.000Z');
    expect(await mod.getEntitlement.execute(member, userId)).toMatchObject({
      plan: { code: 'plus' },
      source: 'subscription',
      accessExpiresAt: granted.expiresAt,
    });

    advance(3);
    const extended = await mod.extend.execute(admin, { userId, validity: { kind: 'days', days: 15 } });
    expect(extended.id).toBe(granted.id);
    expect(extended.expiresAt.toISOString()).toBe('2027-01-16T10:00:00.000Z'); // from the old expiry, not from now

    advance(1);
    const upgrade = await mod.changePlan.execute(admin, { userId, planCode: 'pro', reason: 'Coach programme' });
    expect(upgrade.direction).toBe('upgrade');
    expect(upgrade.previous).toMatchObject({ id: granted.id, status: 'superseded' });
    expect(upgrade.subscription).toMatchObject({ planCode: 'pro', replacesSubscriptionId: granted.id });
    expect(upgrade.subscription.expiresAt).toEqual(extended.expiresAt); // remaining time carries over
    expect((await mod.getEntitlement.execute(member, userId)).plan.code).toBe('pro');

    advance(1);
    const downgrade = await mod.changePlan.execute(admin, {
      userId,
      planCode: 'plus',
      validity: { kind: 'yearly' },
    });
    expect(downgrade.direction).toBe('downgrade');
    expect(downgrade.subscription).toMatchObject({ billingPeriod: 'yearly', planCode: 'plus' });
    expect(downgrade.subscription.expiresAt.toISOString()).toBe('2027-12-06T10:00:00.000Z');

    advance(1);
    const revoked = await mod.revoke.execute(admin, { userId, reason: 'Programme ended' });
    expect(revoked).toMatchObject({ status: 'revoked', revokedBy: admin.userId, revokeReason: 'Programme ended' });
    expect(await mod.getEntitlement.execute(member, userId)).toMatchObject({
      plan: { code: 'free' },
      source: 'default',
      subscription: null,
    });

    const history = await mod.getHistory.execute(member, userId);
    expect(history.events.map((e) => e.eventType).reverse()).toEqual([
      'granted',
      'extended',
      'superseded',
      'upgraded',
      'superseded',
      'downgraded',
      'revoked',
    ]);
    expect(history.events.every((e) => e.actorType === 'admin' && e.actorUserId === admin.userId)).toBe(true);
    expect(history.subscriptions.map((s) => s.status).sort()).toEqual(['revoked', 'superseded', 'superseded']);
    expect(history.billingRecords).toHaveLength(4); // grant, extension, upgrade, downgrade
    expect(
      history.billingRecords.every((r) => r.recordType === 'complimentary' && r.amountMinor === 0 && r.currency === 'INR'),
    ).toBe(true);
  });

  it('refuses a second grant while one is live, and grants for the default or unknown plans', async () => {
    const userId = await newMember();
    const grant = await mod.grant.execute(admin, { userId, planCode: 'plus', validity: { kind: 'days', days: 30 } });

    expect(await failure(mod.grant.execute(admin, { userId, planCode: 'pro', validity: { kind: 'monthly' } }))).toEqual({
      code: 'CONFLICT',
      details: { reason: 'live_subscription_exists', subscriptionId: grant.id },
    });
    const other = await newMember();
    expect((await failure(mod.grant.execute(admin, { userId: other, planCode: 'free', validity: { kind: 'monthly' } }))).code).toBe(
      'INVALID_STATE_TRANSITION',
    );
    expect((await failure(mod.grant.execute(admin, { userId: other, planCode: 'gold', validity: { kind: 'monthly' } }))).code).toBe(
      'NOT_FOUND',
    );
    expect(
      (await failure(mod.grant.execute(admin, { userId: randomUUID(), planCode: 'plus', validity: { kind: 'monthly' } }))).code,
    ).toBe('USER_NOT_FOUND');
    expect(
      (await failure(mod.grant.execute(admin, { userId: other, planCode: 'plus', validity: { kind: 'days', days: 0 } }))).code,
    ).toBe('VALIDATION_FAILED');
  });

  it('rejects a change to the same plan or to the default plan', async () => {
    const userId = await newMember();
    await mod.grant.execute(admin, { userId, planCode: 'pro', validity: { kind: 'monthly' } });
    expect(await failure(mod.changePlan.execute(admin, { userId, planCode: 'pro' }))).toEqual({
      code: 'CONFLICT',
      details: { reason: 'same_plan' },
    });
    expect((await failure(mod.changePlan.execute(admin, { userId, planCode: 'free' }))).code).toBe(
      'INVALID_STATE_TRANSITION',
    );
  });

  it('requires a revocation reason, and nothing is left to extend or revoke afterwards', async () => {
    const userId = await newMember();
    await mod.grant.execute(admin, { userId, planCode: 'plus', validity: { kind: 'monthly' } });
    expect((await failure(mod.revoke.execute(admin, { userId, reason: '  ' }))).code).toBe('VALIDATION_FAILED');
    await mod.revoke.execute(admin, { userId, reason: 'Abuse' });
    expect((await failure(mod.revoke.execute(admin, { userId, reason: 'Again' }))).code).toBe('NOT_FOUND');
    expect((await failure(mod.extend.execute(admin, { userId, validity: { kind: 'monthly' } }))).code).toBe('NOT_FOUND');
    // A revoked member can be granted again.
    await mod.grant.execute(admin, { userId, planCode: 'pro', validity: { kind: 'monthly' } });
  });

  it('lets exactly one of several concurrent grants for the same member succeed', async () => {
    const userId = await newMember();
    const results = await Promise.allSettled(
      ['plus', 'pro', 'plus', 'pro'].map((planCode) =>
        mod.grant.execute(admin, { userId, planCode, validity: { kind: 'monthly' } }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const { rows } = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM user_subscriptions WHERE user_id = $1',
      [userId],
    );
    expect(rows[0]!.n).toBe(1);
  });
});

describe('expiry', () => {
  it('ends access at the expiry instant even before the sweep runs, then the sweep records it once', async () => {
    const userId = await newMember();
    const member = actorFor(userId);
    const grant = await mod.grant.execute(admin, { userId, planCode: 'plus', validity: { kind: 'days', days: 1 } });

    advance(0.5);
    expect((await mod.getEntitlement.execute(member, userId)).plan.code).toBe('plus');

    advance(1);
    const entitlement = await mod.getEntitlement.execute(member, userId);
    expect(entitlement).toMatchObject({ plan: { code: 'free' }, source: 'default' });
    expect(entitlement.subscription?.id).toBe(grant.id); // still reported, awaiting the sweep
    expect(await statusOf(grant.id)).toBe('active');

    expect(await mod.expireElapsed.execute()).toBeGreaterThanOrEqual(1);
    expect(await statusOf(grant.id)).toBe('expired');
    await mod.expireElapsed.execute();

    const history = await mod.getHistory.execute(member, userId);
    const expiredEvents = history.events.filter((e) => e.eventType === 'expired');
    expect(expiredEvents).toHaveLength(1);
    expect(expiredEvents[0]).toMatchObject({ actorType: 'system', occurredAt: grant.expiresAt });
    expect(history.subscriptions[0]!.endedAt).toEqual(grant.expiresAt);
    expect((await mod.getEntitlement.execute(member, userId)).subscription).toBeNull();
  });

  it('does not expire subscriptions that are still valid', async () => {
    const userId = await newMember();
    const grant = await mod.grant.execute(admin, { userId, planCode: 'pro', validity: { kind: 'monthly' } });
    advance(10);
    await mod.expireElapsed.execute();
    expect(await statusOf(grant.id)).toBe('active');
  });

  it('refuses to extend an elapsed subscription (a failed request writes nothing)', async () => {
    const userId = await newMember();
    const old = await mod.grant.execute(admin, { userId, planCode: 'plus', validity: { kind: 'days', days: 2 } });
    advance(3);
    expect((await failure(mod.extend.execute(admin, { userId, validity: { kind: 'monthly' } }))).code).toBe('NOT_FOUND');
    // The failed request rolled back entirely; the sweep (or the next successful change) records the expiry.
    expect(await statusOf(old.id)).toBe('active');
    expect((await mod.entitlements.resolve(userId)).plan.code).toBe('free');
  });

  it('records an elapsed subscription as expired before a new grant, keeping both in history', async () => {
    const userId = await newMember();
    const old = await mod.grant.execute(admin, { userId, planCode: 'plus', validity: { kind: 'days', days: 2 } });
    advance(3);
    const fresh = await mod.grant.execute(admin, { userId, planCode: 'pro', validity: { kind: 'monthly' } });
    expect(await statusOf(old.id)).toBe('expired');
    expect(await statusOf(fresh.id)).toBe('active');
    const types = (await mod.getHistory.execute(admin, userId)).events.map((e) => e.eventType).reverse();
    expect(types).toEqual(['granted', 'expired', 'granted']);
  });
});

describe('member isolation and authorisation', () => {
  it('keeps one member’s subscription, history and entitlement separate from another’s', async () => {
    const alice = await newMember();
    const bob = await newMember();
    await mod.grant.execute(admin, { userId: alice, planCode: 'pro', validity: { kind: 'monthly' } });

    expect((await mod.getEntitlement.execute(actorFor(alice), alice)).plan.code).toBe('pro');
    expect((await mod.getEntitlement.execute(actorFor(bob), bob)).plan.code).toBe('free');
    const bobHistory = await mod.getHistory.execute(actorFor(bob), bob);
    expect(bobHistory).toEqual({ subscriptions: [], events: [], billingRecords: [] });

    await mod.revoke.execute(admin, { userId: alice, reason: 'Done' });
    expect((await mod.getHistory.execute(actorFor(bob), bob)).events).toEqual([]);
  });

  it('forbids members from reading other members or managing subscriptions; admins may read anyone', async () => {
    const alice = await newMember();
    const bob = await newMember();
    const asAlice = actorFor(alice);
    expect((await failure(mod.getEntitlement.execute(asAlice, bob))).code).toBe('FORBIDDEN');
    expect((await failure(mod.getHistory.execute(asAlice, bob))).code).toBe('FORBIDDEN');
    expect(
      (await failure(mod.grant.execute(asAlice, { userId: alice, planCode: 'pro', validity: { kind: 'monthly' } }))).code,
    ).toBe('FORBIDDEN');
    expect((await failure(mod.revoke.execute(asAlice, { userId: alice, reason: 'x' }))).code).toBe('FORBIDDEN');
    expect((await mod.getEntitlement.execute(admin, bob)).plan.code).toBe('free');
    expect((await failure(mod.getEntitlement.execute(admin, randomUUID()))).code).toBe('USER_NOT_FOUND');
  });
});

describe('provider-independent architecture', () => {
  it('entitles a store-sold subscription exactly like a complimentary one', async () => {
    for (const provider of ['revenuecat', 'razorpay']) {
      const userId = await newMember();
      const id = await insertProviderSubscription(userId, { provider });
      const entitlement = await mod.entitlements.resolve(userId);
      expect(entitlement).toMatchObject({ plan: { code: 'pro' }, source: 'subscription', subscription: { id, provider } });
    }
  });

  it('grants access during a grace period and none while on hold', async () => {
    const graced = await newMember();
    await insertProviderSubscription(graced, { status: 'in_grace_period' });
    expect((await mod.entitlements.resolve(graced)).plan.code).toBe('pro');

    const held = await newMember();
    const heldId = await insertProviderSubscription(held, { status: 'on_hold' });
    expect(await mod.entitlements.resolve(held)).toMatchObject({
      plan: { code: 'free' },
      subscription: { id: heldId, status: 'on_hold' },
    });
  });

  it('never lets an administrator change a store subscription; a grant sits next to it (M08-B)', async () => {
    const userId = await newMember();
    const id = await insertProviderSubscription(userId);
    const noGrant = { code: 'NOT_FOUND', details: undefined };
    expect(await failure(mod.extend.execute(admin, { userId, validity: { kind: 'monthly' } }))).toEqual(noGrant);
    expect(await failure(mod.changePlan.execute(admin, { userId, planCode: 'plus' }))).toEqual(noGrant);
    expect(await failure(mod.revoke.execute(admin, { userId, reason: 'x' }))).toEqual(noGrant);

    // A complimentary grant is allowed alongside; the better plan (the paid Pro) keeps being the entitlement, and
    // revoking the grant leaves the store subscription untouched.
    const grant = await mod.grant.execute(admin, { userId, planCode: 'plus', validity: { kind: 'monthly' } });
    expect(await mod.entitlements.resolve(userId)).toMatchObject({ plan: { code: 'pro' }, subscription: { id } });
    await mod.revoke.execute(admin, { userId, reason: 'x' });
    expect(await statusOf(grant.id)).toBe('revoked');
    expect(await statusOf(id)).toBe('active');
  });

  it('records the expiry of an elapsed provider subscription the same way', async () => {
    const userId = await newMember();
    const id = await insertProviderSubscription(userId, { expiresAt: new Date(now.getTime() + DAY) });
    advance(2);
    expect((await mod.entitlements.resolve(userId)).plan.code).toBe('free');
    await mod.expireElapsed.execute();
    expect(await statusOf(id)).toBe('expired');
  });
});
