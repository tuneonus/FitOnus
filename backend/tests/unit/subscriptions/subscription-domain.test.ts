import { describe, expect, it } from 'vitest';
import { resolveEntitlement } from '../../../src/modules/subscriptions/domain/entitlement.js';
import {
  addUtcMonths,
  assertSubscribablePlan,
  billingPeriodFor,
  classifyPlanChange,
  endOfValidity,
  grantsAccess,
  hasElapsed,
  isAdminManaged,
  normaliseNote,
  type Subscription,
  type SubscriptionPlan,
} from '../../../src/modules/subscriptions/domain/subscription.js';
import { permissionsForRole } from '../../../src/shared/auth/permissions.js';
import { isAppError } from '../../../src/shared/errors/app-error.js';

const plan = (code: string, tierRank: number, extra: Partial<SubscriptionPlan> = {}): SubscriptionPlan => ({
  code,
  name: code[0]!.toUpperCase() + code.slice(1),
  description: null,
  tierRank,
  isDefault: false,
  isActive: true,
  ...extra,
});

const FREE = plan('free', 0, { isDefault: true });
const PLUS = plan('plus', 1);
const PRO = plan('pro', 2);
const PLANS = [FREE, PLUS, PRO];

const NOW = new Date('2026-11-27T10:00:00Z');
const at = (iso: string) => new Date(iso);

const subscription = (extra: Partial<Subscription> = {}): Subscription => ({
  id: 'sub-1',
  userId: 'user-1',
  planCode: 'plus',
  priceId: null,
  billingPeriod: 'custom',
  grantType: 'complimentary',
  provider: 'manual',
  store: null,
  providerSubscriptionId: null,
  status: 'active',
  startsAt: at('2026-11-01T00:00:00Z'),
  expiresAt: at('2026-12-01T00:00:00Z'),
  autoRenew: false,
  cancelledAt: null,
  endedAt: null,
  revokedAt: null,
  revokedBy: null,
  revokeReason: null,
  grantedBy: null,
  grantNote: null,
  replacesSubscriptionId: null,
  createdAt: at('2026-11-01T00:00:00Z'),
  updatedAt: at('2026-11-01T00:00:00Z'),
  ...extra,
});

const errorCode = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    return isAppError(error) ? error.code : 'not-app-error';
  }
  return undefined;
};

describe('validity arithmetic (UTC calendar)', () => {
  it('adds calendar months and clamps to the last day of shorter months', () => {
    expect(addUtcMonths(at('2026-01-31T08:30:00Z'), 1).toISOString()).toBe('2026-02-28T08:30:00.000Z');
    expect(addUtcMonths(at('2028-01-31T00:00:00Z'), 1).toISOString()).toBe('2028-02-29T00:00:00.000Z');
    expect(addUtcMonths(at('2028-02-29T00:00:00Z'), 12).toISOString()).toBe('2029-02-28T00:00:00.000Z');
    expect(addUtcMonths(at('2026-12-15T00:00:00Z'), 1).toISOString()).toBe('2027-01-15T00:00:00.000Z');
  });

  it('computes monthly, yearly, day-based and explicit expiries', () => {
    expect(endOfValidity(NOW, { kind: 'monthly' }, NOW).toISOString()).toBe('2026-12-27T10:00:00.000Z');
    expect(endOfValidity(NOW, { kind: 'yearly' }, NOW).toISOString()).toBe('2027-11-27T10:00:00.000Z');
    expect(endOfValidity(NOW, { kind: 'days', days: 7 }, NOW).toISOString()).toBe('2026-12-04T10:00:00.000Z');
    const until = at('2027-03-01T00:00:00Z');
    expect(endOfValidity(NOW, { kind: 'until', expiresAt: until }, NOW)).toEqual(until);
  });

  it('extends from a later current expiry, not from now', () => {
    const current = at('2027-01-10T00:00:00Z');
    expect(endOfValidity(current, { kind: 'days', days: 10 }, NOW).toISOString()).toBe('2027-01-20T00:00:00.000Z');
  });

  it('rejects invalid day counts, past or earlier expiries, and expiries over ten years ahead', () => {
    for (const days of [0, -1, 1.5, 3661]) {
      expect(errorCode(() => endOfValidity(NOW, { kind: 'days', days }, NOW))).toBe('VALIDATION_FAILED');
    }
    expect(errorCode(() => endOfValidity(NOW, { kind: 'until', expiresAt: at('2026-11-01T00:00:00Z') }, NOW))).toBe(
      'VALIDATION_FAILED',
    );
    // An 'until' extension must end after the current expiry.
    const current = at('2027-01-10T00:00:00Z');
    expect(errorCode(() => endOfValidity(current, { kind: 'until', expiresAt: at('2027-01-05T00:00:00Z') }, NOW))).toBe(
      'VALIDATION_FAILED',
    );
    expect(errorCode(() => endOfValidity(NOW, { kind: 'until', expiresAt: at('2037-01-01T00:00:00Z') }, NOW))).toBe(
      'VALIDATION_FAILED',
    );
    expect(errorCode(() => endOfValidity(NOW, { kind: 'until', expiresAt: new Date('nope') }, NOW))).toBe(
      'VALIDATION_FAILED',
    );
  });

  it('labels monthly and yearly grants by period and everything else as custom', () => {
    expect(billingPeriodFor({ kind: 'monthly' })).toBe('monthly');
    expect(billingPeriodFor({ kind: 'yearly' })).toBe('yearly');
    expect(billingPeriodFor({ kind: 'days', days: 14 })).toBe('custom');
    expect(billingPeriodFor({ kind: 'until', expiresAt: NOW })).toBe('custom');
  });
});

describe('plan rules', () => {
  it('classifies upgrades and downgrades by tier rank', () => {
    expect(classifyPlanChange(PLUS, PRO)).toBe('upgrade');
    expect(classifyPlanChange(PRO, PLUS)).toBe('downgrade');
    expect(classifyPlanChange(PLUS, PLUS)).toBe('same');
  });

  it('refuses unknown, inactive and default plans as subscription targets', () => {
    expect(errorCode(() => assertSubscribablePlan(undefined, 'gold'))).toBe('NOT_FOUND');
    expect(errorCode(() => assertSubscribablePlan(plan('old', 5, { isActive: false }), 'old'))).toBe(
      'INVALID_STATE_TRANSITION',
    );
    expect(errorCode(() => assertSubscribablePlan(FREE, 'free'))).toBe('INVALID_STATE_TRANSITION');
    expect(assertSubscribablePlan(PRO, 'pro')).toBe(PRO);
  });

  it('normalises notes and enforces required reasons and length', () => {
    expect(normaliseNote('  beta tester  ', 'note')).toBe('beta tester');
    expect(normaliseNote('   ', 'note')).toBeNull();
    expect(errorCode(() => normaliseNote('', 'reason', true))).toBe('VALIDATION_FAILED');
    expect(errorCode(() => normaliseNote('x'.repeat(501), 'reason'))).toBe('VALIDATION_FAILED');
  });
});

describe('access and expiry', () => {
  it('grants access only for active or grace-period subscriptions inside their window', () => {
    expect(grantsAccess(subscription(), NOW)).toBe(true);
    expect(grantsAccess(subscription({ status: 'in_grace_period' }), NOW)).toBe(true);
    for (const status of ['on_hold', 'paused', 'expired', 'revoked', 'superseded'] as const) {
      expect(grantsAccess(subscription({ status }), NOW)).toBe(false);
    }
    expect(grantsAccess(subscription({ startsAt: at('2026-11-28T00:00:00Z') }), NOW)).toBe(false);
    expect(grantsAccess(subscription({ expiresAt: NOW }), NOW)).toBe(false); // the expiry instant is exclusive
  });

  it('treats a live subscription past its expiry as elapsed, and terminal ones as not', () => {
    expect(hasElapsed(subscription({ expiresAt: at('2026-11-27T09:59:59Z') }), NOW)).toBe(true);
    expect(hasElapsed(subscription({ status: 'paused', expiresAt: at('2026-11-01T00:00:00Z') }), NOW)).toBe(true);
    expect(hasElapsed(subscription(), NOW)).toBe(false);
    expect(hasElapsed(subscription({ status: 'revoked', expiresAt: at('2026-11-01T00:00:00Z') }), NOW)).toBe(false);
  });
});

describe('entitlement resolution (provider-independent)', () => {
  const resolve = (live: Subscription | null | Subscription[], plans = PLANS) =>
    resolveEntitlement({
      userId: 'user-1',
      plans,
      liveSubscriptions: Array.isArray(live) ? live : live ? [live] : [],
      now: NOW,
    });

  it('puts a member without a subscription on the default plan', () => {
    const entitlement = resolve(null);
    expect(entitlement).toMatchObject({ plan: FREE, source: 'default', subscription: null, accessExpiresAt: null });
  });

  it('resolves the same plan for a complimentary grant and for each payment provider', () => {
    const variants: Partial<Subscription>[] = [
      { provider: 'manual', grantType: 'complimentary' },
      { provider: 'revenuecat', grantType: 'paid', store: 'play_store', billingPeriod: 'monthly', autoRenew: true },
      { provider: 'razorpay', grantType: 'paid', billingPeriod: 'yearly' },
      { provider: 'revenuecat', grantType: 'trial' },
    ];
    for (const variant of variants) {
      const live = subscription({ planCode: 'pro', ...variant });
      expect(resolve(live)).toMatchObject({ plan: PRO, source: 'subscription', accessExpiresAt: live.expiresAt });
    }
    expect(isAdminManaged(subscription())).toBe(true);
    expect(isAdminManaged(subscription({ provider: 'revenuecat' }))).toBe(false);
  });

  it('falls back to the default plan when the live subscription grants no access, but still reports it', () => {
    const onHold = subscription({ status: 'on_hold' });
    expect(resolve(onHold)).toMatchObject({ plan: FREE, source: 'default', subscription: onHold });
    const elapsed = subscription({ expiresAt: at('2026-11-20T00:00:00Z') });
    expect(resolve(elapsed)).toMatchObject({ plan: FREE, source: 'default', subscription: elapsed });
  });

  it('keeps members on a plan that is no longer sold', () => {
    const retired = plan('legacy', 3, { isActive: false });
    expect(resolve(subscription({ planCode: 'legacy' }), [...PLANS, retired]).plan).toBe(retired);
  });

  it('resolves overlapping complimentary and paid subscriptions to the best plan without dropping either', () => {
    const compPro = subscription({ id: 'comp', planCode: 'pro', expiresAt: at('2027-06-01T00:00:00Z') });
    const paidPlus = subscription({
      id: 'paid',
      planCode: 'plus',
      provider: 'revenuecat',
      grantType: 'paid',
      autoRenew: true,
      expiresAt: at('2026-12-27T10:00:00Z'),
    });
    // Higher tier wins regardless of provider or order.
    expect(resolve([paidPlus, compPro]).subscription?.id).toBe('comp');
    expect(resolve([compPro, paidPlus]).subscription?.id).toBe('comp');
    // Same tier: the store subscription is the one shown (the grant still backs it).
    const compPlus = subscription({ id: 'comp-plus', planCode: 'plus', expiresAt: at('2027-06-01T00:00:00Z') });
    expect(resolve([compPlus, paidPlus]).subscription?.id).toBe('paid');
    // When the paid one lapses or is on hold, the grant keeps serving the member.
    const heldPro = { ...paidPlus, planCode: 'pro', status: 'on_hold' as const };
    expect(resolve([heldPro, compPlus])).toMatchObject({ plan: PLUS, subscription: { id: 'comp-plus' } });
    // Nothing grants access: the store row explains why.
    const elapsedComp = subscription({ id: 'old', expiresAt: at('2026-11-20T00:00:00Z') });
    expect(resolve([elapsedComp, heldPro])).toMatchObject({ plan: FREE, source: 'default', subscription: { id: 'paid' } });
  });

  it('fails loudly when no default plan is configured', () => {
    expect(errorCode(() => resolve(null, [PLUS, PRO]))).toBe('INTERNAL_ERROR');
  });
});

describe('subscription permissions', () => {
  it('lets administrators read and manage subscriptions, and members neither', () => {
    expect(permissionsForRole('admin')).toEqual(expect.arrayContaining(['subscriptions:read', 'subscriptions:manage']));
    expect(permissionsForRole('member')).toEqual([]);
  });
});
