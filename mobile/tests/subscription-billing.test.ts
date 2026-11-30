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
  manageUnavailableMessage,
  pickOffering,
  playProductChange,
  revenueCatTestStoreKey,
  selectRevenueCatSetup,
  splitPlayProductId,
  storeNote,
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

describe('RevenueCat SDK key by build environment (M08-C)', () => {
  const env = (over: Partial<Parameters<typeof selectRevenueCatSetup>[0]> = {}) =>
    selectRevenueCatSetup({
      requested: undefined,
      platform: 'android',
      isDevBuild: true,
      testStoreKey: 'test_abc',
      googleKey: 'goog_abc',
      ...over,
    });

  it('keeps the M08-A default: the Test Store key in development builds only', () => {
    assert.deepEqual(env(), { store: 'test_store', apiKey: 'test_abc' });
    assert.deepEqual(env({ requested: ' TEST_STORE ' }), { store: 'test_store', apiKey: 'test_abc' });
    assert.equal(env({ isDevBuild: false }), null);
    assert.equal(env({ testStoreKey: 'goog_abc' }), null);
    // A Google key alone never turns Play on.
    assert.equal(env({ testStoreKey: undefined }), null);
  });

  it('uses Google Play only when the build asks for it, on Android, with a goog_ key', () => {
    assert.deepEqual(env({ requested: 'play_store' }), { store: 'play_store', apiKey: 'goog_abc' });
    assert.deepEqual(env({ requested: 'play_store', isDevBuild: false }), {
      store: 'play_store',
      apiKey: 'goog_abc',
    });
    assert.equal(env({ requested: 'play_store', platform: 'ios' }), null);
    assert.equal(env({ requested: 'play_store', platform: 'web' }), null);
    assert.equal(env({ requested: 'play_store', googleKey: 'test_abc' }), null);
    assert.equal(env({ requested: 'play_store', googleKey: '  ' }), null);
  });

  it('turns billing off for none or an unknown store', () => {
    assert.equal(env({ requested: 'none' }), null);
    assert.equal(env({ requested: 'app_store' }), null);
  });
});

describe('Google Play plan changes (M08-C)', () => {
  const play = (productIdentifier: string, productPlanIdentifier: string | null = null) => ({
    store: 'PLAY_STORE',
    productIdentifier,
    productPlanIdentifier,
  });

  it('splits Play product ids', () => {
    assert.deepEqual(splitPlayProductId('fitonus_pro:yearly'), { subscriptionId: 'fitonus_pro', basePlanId: 'yearly' });
    assert.deepEqual(splitPlayProductId('fitonus_pro'), { subscriptionId: 'fitonus_pro', basePlanId: null });
  });

  it('has nothing to replace without an active Play subscription, or for the one already owned', () => {
    const target = { plan: 'pro' as const, period: 'monthly' as const, productIdentifier: 'fitonus_pro:monthly' };
    assert.equal(playProductChange({}, target), null);
    assert.equal(
      playProductChange({ plus: { store: 'TEST_STORE', productIdentifier: 'plus_monthly' } }, target),
      null,
    );
    assert.equal(playProductChange({ pro: play('fitonus_pro', 'monthly') }, target), null);
    assert.equal(playProductChange({ pro: play('fitonus_pro:monthly') }, target), null);
  });

  it('upgrades now with time proration and downgrades at renewal', () => {
    assert.deepEqual(
      playProductChange(
        { plus: play('fitonus_plus', 'monthly') },
        { plan: 'pro', period: 'monthly', productIdentifier: 'fitonus_pro:monthly' },
      ),
      { oldProductIdentifier: 'fitonus_plus', replacementMode: 'WITH_TIME_PRORATION' },
    );
    assert.deepEqual(
      playProductChange(
        { plus: play('fitonus_plus', 'monthly') },
        { plan: 'plus', period: 'yearly', productIdentifier: 'fitonus_plus:yearly' },
      ),
      { oldProductIdentifier: 'fitonus_plus', replacementMode: 'WITH_TIME_PRORATION' },
    );
    // A Pro product may unlock both entitlements; the highest tier decides.
    const pro = play('fitonus_pro', 'yearly');
    assert.deepEqual(
      playProductChange({ plus: pro, pro }, { plan: 'plus', period: 'yearly', productIdentifier: 'fitonus_plus:yearly' }),
      { oldProductIdentifier: 'fitonus_pro', replacementMode: 'DEFERRED' },
    );
    assert.deepEqual(
      playProductChange({ pro }, { plan: 'pro', period: 'monthly', productIdentifier: 'fitonus_pro:monthly' }),
      { oldProductIdentifier: 'fitonus_pro', replacementMode: 'DEFERRED' },
    );
  });
});

describe('store copy (M08-C)', () => {
  it('names the store the member pays through', () => {
    assert.match(storeNote('play_store'), /Google Play/);
    assert.match(storeNote('test_store'), /no real payment/);
    assert.match(manageUnavailableMessage('play_store'), /Google Play/);
    assert.match(manageUnavailableMessage('test_store'), /RevenueCat dashboard/);
  });
});
