import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  activeStorePlan,
  backendConfirms,
  classifyPurchaseError,
  findPackage,
  missingPackages,
  pickOffering,
  revenueCatTestStoreKey,
  waitForBackendEntitlement,
} from '../src/features/subscription/billing/billing-logic';
import type { Availability, MemberSubscription } from '../src/features/subscription/types/subscription';

const pkg = (identifier: string) => ({ identifier, product: { priceString: '₹99.00' } });
const offering = (identifier: string, ids: string[]) => ({ identifier, availablePackages: ids.map(pkg) });

const member = (
  code: 'free' | 'plus' | 'pro',
  sub: Partial<NonNullable<MemberSubscription['subscription']>> | null,
): Availability<MemberSubscription> => ({
  available: true,
  data: {
    plan: { code, name: code, tierRank: { free: 0, plus: 1, pro: 2 }[code] },
    subscription: sub
      ? {
          status: 'active',
          accessState: 'active',
          grantType: 'paid',
          provider: 'revenuecat',
          billingPeriod: 'monthly',
          startsAt: '2026-11-29T00:00:00Z',
          expiresAt: '2026-12-29T00:00:00Z',
          autoRenew: true,
          ...sub,
        }
      : null,
  },
});

describe('RevenueCat Test Store gating', () => {
  it('accepts only a test_ key in a development build', () => {
    assert.equal(revenueCatTestStoreKey(' test_abc ', true), 'test_abc');
    assert.equal(revenueCatTestStoreKey('test_abc', false), null);
    assert.equal(revenueCatTestStoreKey('goog_abc', true), null);
    assert.equal(revenueCatTestStoreKey(undefined, true), null);
    assert.equal(revenueCatTestStoreKey('', true), null);
  });
});

describe('offering packages', () => {
  const all = { default: offering('default', ['plus_monthly', 'plus_yearly', 'pro_monthly']) };

  it('prefers the default offering and finds packages by plan and period', () => {
    const o = pickOffering({ current: offering('other', []), all });
    assert.equal(o?.identifier, 'default');
    assert.equal(findPackage(o, 'plus', 'yearly')?.identifier, 'plus_yearly');
    assert.equal(findPackage(o, 'pro', 'yearly'), null);
    assert.equal(findPackage(o, 'free', 'monthly'), null);
    assert.equal(findPackage(null, 'plus', 'monthly'), null);
  });

  it('falls back to the current offering and reports missing packages', () => {
    assert.equal(pickOffering({ current: offering('x', []), all: {} })?.identifier, 'x');
    assert.deepEqual(missingPackages({ current: null, all }), ['pro_yearly']);
  });
});

describe('purchase errors', () => {
  it('maps cancellation, pending and common failures', () => {
    assert.equal(classifyPurchaseError({ code: '1', userCancelled: true }).kind, 'cancelled');
    assert.equal(classifyPurchaseError({ userCancelled: true }).kind, 'cancelled');
    assert.equal(classifyPurchaseError({ code: '20' }).kind, 'pending');
    assert.equal(classifyPurchaseError({ code: '6' }).kind, 'already_owned');
    assert.equal(classifyPurchaseError({ code: '10' }).kind, 'network');
    assert.equal(classifyPurchaseError({ code: '23' }).kind, 'configuration');
    assert.equal(classifyPurchaseError(new Error('boom')).kind, 'unknown');
    assert.equal(classifyPurchaseError(undefined).kind, 'unknown');
    assert.match(classifyPurchaseError({ code: '1' }).message, /cancelled/);
  });
});

describe('backend is the entitlement source', () => {
  it('confirms only a backend-reported store subscription at or above the tier', () => {
    assert.equal(backendConfirms(member('plus', {}), 'plus'), true);
    assert.equal(backendConfirms(member('pro', {}), 'plus'), true);
    assert.equal(backendConfirms(member('plus', {}), 'pro'), false);
    assert.equal(backendConfirms(member('free', null), 'plus'), false);
    assert.equal(backendConfirms({ available: false }, 'plus'), false);
    assert.equal(backendConfirms(undefined, 'plus'), false);
  });

  it('never treats an admin complimentary grant as a confirmed purchase', () => {
    assert.equal(
      backendConfirms(member('pro', { provider: 'manual', grantType: 'complimentary' }), 'plus'),
      false,
    );
  });

  it('ignores store subscriptions that grant no access', () => {
    assert.equal(backendConfirms(member('plus', { accessState: 'elapsed' }), 'plus'), false);
    assert.equal(backendConfirms(member('plus', { accessState: 'grace_period' }), 'plus'), true);
  });

  it('polls the backend until it confirms, tolerating failed reads', async () => {
    const answers = [
      () => Promise.reject(new Error('offline')),
      () => Promise.resolve(member('free', null)),
      () => Promise.resolve(member('plus', {})),
    ];
    let reads = 0;
    const sleeps: number[] = [];
    const outcome = await waitForBackendEntitlement({
      plan: 'plus',
      read: () => answers[reads++]!(),
      delayMs: 7,
      sleep: async (ms) => void sleeps.push(ms),
    });
    assert.equal(outcome, 'confirmed');
    assert.equal(reads, 3);
    assert.deepEqual(sleeps, [7, 7]);
  });

  it('reports awaiting_backend when the backend never confirms', async () => {
    let reads = 0;
    const outcome = await waitForBackendEntitlement({
      plan: 'pro',
      read: async () => (reads++, member('free', null)),
      attempts: 3,
      sleep: async () => {},
    });
    assert.equal(outcome, 'awaiting_backend');
    assert.equal(reads, 3);
  });

  it('reads the highest active store entitlement for messaging only', () => {
    assert.equal(activeStorePlan({ entitlements: { active: { plus: {}, pro: {} } } }), 'pro');
    assert.equal(activeStorePlan({ entitlements: { active: { plus: {} } } }), 'plus');
    assert.equal(activeStorePlan({ entitlements: { active: {} } }), null);
  });

  it('client store results never write the plan locally', () => {
    const src = readFileSync(join(__dirname, '../src/features/subscription/billing/use-billing.ts'), 'utf8');
    assert.match(src, /waitForBackendEntitlement/);
    assert.doesNotMatch(src, /setQueryData/);
  });
});
