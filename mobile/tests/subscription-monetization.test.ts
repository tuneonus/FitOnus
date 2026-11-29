import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  APPROVED_PLAN_CATALOGUE,
  PLAN_DISPLAY_ORDER,
  PLAN_PRESENTATION,
  SUBSCRIPTION_ENDPOINTS,
} from '../src/features/subscription/constants';
import { isNotDeployed } from '../src/features/subscription/utils/api-availability';
import {
  bestYearlySaving,
  billingAmount,
  billingRecordTitle,
  billingStatusPill,
  bindingWindow,
  daysLeft,
  grantsAccess,
  hasEnded,
  subscriptionStatus,
  featureLabel,
  formatCountdown,
  formatInr,
  isExhausted,
  monthlyEquivalentMinor,
  priceFor,
  remainingUnits,
  usagePercent,
  warningCopy,
  warningLevel,
  yearlySavingPercent,
} from '../src/features/subscription/utils/subscription-format';
import type {
  AllowanceWindow,
  BillingRecord,
  MemberSubscription,
} from '../src/features/subscription/types/subscription';

const SRC = join(__dirname, '../src');
const plan = (code: string) => APPROVED_PLAN_CATALOGUE.find((p) => p.code === code)!;
const win = (over: Partial<AllowanceWindow>): AllowanceWindow => ({
  period: 'weekly',
  periodStart: '2026-11-23T00:00:00Z',
  resetsAt: '2026-11-30T00:00:00Z',
  unitLimit: 100,
  unitsUsed: 0,
  unitsRemaining: null,
  ...over,
});

describe('approved pricing', () => {
  it('matches the approved catalogue in paise', () => {
    assert.equal(plan('free').prices.length, 0);
    assert.equal(priceFor(plan('plus'), 'monthly'), 9900);
    assert.equal(priceFor(plan('plus'), 'yearly'), 99900);
    assert.equal(priceFor(plan('pro'), 'monthly'), 19900);
    assert.equal(priceFor(plan('pro'), 'yearly'), 199900);
  });

  it('carries no invented allowance amounts', () => {
    for (const p of APPROVED_PLAN_CATALOGUE) assert.equal(p.allowances, undefined, p.code);
  });

  it('formats rupees with Indian grouping', () => {
    assert.equal(formatInr(0), '₹0');
    assert.equal(formatInr(9900), '₹99');
    assert.equal(formatInr(199900), '₹1,999');
    assert.equal(formatInr(123456700), '₹12,34,567');
    assert.equal(formatInr(9950), '₹99.50');
  });

  it('computes the yearly saving and monthly equivalent', () => {
    assert.equal(yearlySavingPercent(plan('plus')), 16);
    assert.equal(yearlySavingPercent(plan('pro')), 16);
    assert.equal(yearlySavingPercent(plan('free')), null);
    assert.equal(bestYearlySaving(APPROVED_PLAN_CATALOGUE), 16);
    assert.equal(formatInr(monthlyEquivalentMinor(99900)), '₹83');
    assert.equal(formatInr(monthlyEquivalentMinor(199900)), '₹167');
  });

  it('marks Plus as Most Popular and Pro as Premium, with the reference taglines', () => {
    assert.equal(PLAN_PRESENTATION.plus.badge, 'Most Popular');
    assert.equal(PLAN_PRESENTATION.pro.badge, 'Premium');
    assert.equal(PLAN_PRESENTATION.free.badge, undefined);
    assert.equal(PLAN_PRESENTATION.pro.tagline, 'Full AI power for serious results');
    assert.equal(PLAN_PRESENTATION.plus.tagline, 'More AI, faster progress');
    assert.equal(PLAN_PRESENTATION.free.tagline, 'Get started with essential AI tools');
    assert.ok(PLAN_PRESENTATION.free.highlights.includes('Limited AI access'));
    assert.deepEqual(PLAN_DISPLAY_ORDER, ['pro', 'plus', 'free']);
  });
});

describe('allowance usage', () => {
  it('floors the percentage so 79.9% shows no warning', () => {
    assert.equal(usagePercent(win({ unitLimit: 1000, unitsUsed: 799 })), 79);
    assert.equal(warningLevel(79), null);
    assert.equal(warningLevel(80), 80);
    assert.equal(warningLevel(89), 80);
    assert.equal(warningLevel(90), 90);
    assert.equal(warningLevel(100), 100);
    assert.equal(warningLevel(null), null);
  });

  it('treats a null limit as not set and a zero limit as exhausted', () => {
    assert.equal(usagePercent(win({ unitLimit: null, unitsUsed: 5 })), null);
    assert.equal(remainingUnits(win({ unitLimit: null })), null);
    assert.equal(usagePercent(win({ unitLimit: 0 })), 100);
    assert.equal(isExhausted(win({ unitLimit: 0 })), true);
    assert.equal(usagePercent(win({ unitLimit: 50, unitsUsed: 70 })), 100);
  });

  it('prefers the server remaining value and never goes negative', () => {
    assert.equal(remainingUnits(win({ unitLimit: 100, unitsUsed: 40 })), 60);
    assert.equal(remainingUnits(win({ unitLimit: 100, unitsUsed: 40, unitsRemaining: 55 })), 55);
    assert.equal(remainingUnits(win({ unitLimit: 100, unitsUsed: 140 })), 0);
  });

  it('picks the exhausted window first, else the one closest to its limit', () => {
    const weekly = win({ period: 'weekly', unitLimit: 100, unitsUsed: 95 });
    const monthly = win({ period: 'monthly', unitLimit: 300, unitsUsed: 300 });
    assert.equal(bindingWindow([weekly, monthly])?.period, 'monthly');
    const monthlyLow = win({ period: 'monthly', unitLimit: 300, unitsUsed: 30 });
    assert.equal(bindingWindow([monthlyLow, weekly])?.period, 'weekly');
    const unset = win({ period: 'weekly', unitLimit: null });
    assert.equal(bindingWindow([unset, monthlyLow])?.period, 'monthly');
    assert.equal(bindingWindow([]), null);
  });

  it('formats reset countdowns', () => {
    const now = Date.parse('2026-11-27T09:00:00Z');
    assert.equal(formatCountdown('2026-11-30T00:00:00Z', now), '2d 15h');
    assert.equal(formatCountdown('2026-11-27T12:20:00Z', now), '3h 20m');
    assert.equal(formatCountdown('2026-11-27T09:38:00Z', now), '38 min');
    assert.equal(formatCountdown('2026-11-27T08:00:00Z', now), null);
  });

  it('writes warning copy only at 80, 90 and 100 percent', () => {
    const now = Date.parse('2026-11-27T09:00:00Z');
    assert.equal(warningCopy(win({ unitsUsed: 72 }), now), null);
    assert.equal(warningCopy(win({ unitsUsed: 80 }), now)?.level, 80);
    assert.match(warningCopy(win({ unitsUsed: 80 }), now)!.title, /80% of your weekly/);
    assert.equal(warningCopy(win({ unitsUsed: 94 }), now)?.title, 'Only 6 units left this week');
    const full = warningCopy(win({ period: 'monthly', unitsUsed: 100 }), now)!;
    assert.equal(full.level, 100);
    assert.match(full.title, /monthly AI allowance is used up/);
  });

  it('labels features from the API, then known codes', () => {
    assert.equal(featureLabel({ feature: 'meal_photo', unitsUsed: 3 }), 'Food Analysis');
    assert.equal(featureLabel({ feature: 'meal_photo', label: 'Meal photo', unitsUsed: 3 }), 'Meal photo');
    assert.equal(featureLabel({ feature: 'new_thing', unitsUsed: 1 }), 'new thing');
  });
});

type Sub = NonNullable<MemberSubscription['subscription']>;
const NOW = Date.parse('2026-11-27T09:00:00Z');
const sub = (over: Partial<Sub>): Sub => ({
  status: 'active',
  grantType: 'paid',
  provider: 'manual',
  billingPeriod: 'monthly',
  startsAt: '2026-11-01T00:00:00Z',
  expiresAt: '2026-12-25T00:00:00Z',
  autoRenew: false,
  ...over,
});

describe('subscription status', () => {
  it('ends access at expires_at even before the sweep marks it expired', () => {
    const lapsed = sub({ status: 'active', expiresAt: '2026-11-26T00:00:00Z' });
    assert.equal(hasEnded(lapsed, NOW), true);
    assert.equal(grantsAccess(lapsed, NOW), false);
    assert.equal(subscriptionStatus(lapsed, NOW).label, 'Expired');
  });

  it('grants access only while active or in grace', () => {
    assert.equal(grantsAccess(sub({}), NOW), true);
    assert.equal(grantsAccess(sub({ status: 'in_grace_period' }), NOW), true);
    assert.equal(grantsAccess(sub({ status: 'on_hold' }), NOW), false);
    assert.equal(grantsAccess(sub({ status: 'paused' }), NOW), false);
  });

  it('labels complimentary, expiring and revoked access', () => {
    assert.equal(subscriptionStatus(sub({ grantType: 'complimentary' }), NOW).label, 'Complimentary');
    assert.equal(subscriptionStatus(sub({ expiresAt: '2026-11-30T09:00:00Z' }), NOW).label, 'Expires soon');
    assert.equal(subscriptionStatus(sub({ expiresAt: '2026-11-30T09:00:00Z' }), NOW).detail, 'Ends in 3 days');
    assert.equal(subscriptionStatus(sub({ status: 'revoked' }), NOW).label, 'Revoked');
    assert.equal(daysLeft('2026-11-26T00:00:00Z', NOW), null);
  });
});

describe('billing records', () => {
  const rec = (over: Partial<BillingRecord>): BillingRecord => ({
    id: 'r1',
    recordType: 'payment',
    status: 'succeeded',
    provider: 'manual',
    planCode: 'plus',
    billingPeriod: 'yearly',
    currency: 'INR',
    amountMinor: 99900,
    periodStart: null,
    periodEnd: null,
    description: null,
    occurredAt: '2026-11-27T09:00:00Z',
    ...over,
  });

  it('shows complimentary grants as ₹0 complimentary records', () => {
    const r = rec({ recordType: 'complimentary', amountMinor: 0, planCode: 'pro', billingPeriod: 'custom' });
    assert.equal(billingRecordTitle(r), 'Pro · Complimentary');
    assert.deepEqual(billingStatusPill(r), { text: 'Complimentary', tone: 'good' });
    assert.equal(billingAmount(r), '₹0');
  });

  it('formats payments, refunds and failures', () => {
    assert.equal(billingRecordTitle(rec({})), 'Plus · Yearly');
    assert.equal(billingAmount(rec({})), '₹999');
    assert.equal(billingStatusPill(rec({})).text, 'Paid');
    assert.equal(billingAmount(rec({ recordType: 'refund', amountMinor: 9900 })), '−₹99');
    assert.equal(billingStatusPill(rec({ status: 'failed' })).tone, 'warn');
    assert.equal(billingAmount(rec({ currency: 'USD', amountMinor: 499 })), 'USD 4.99');
  });
});

describe('member API availability', () => {
  it('treats 404 and 501 as not deployed and everything else as a failure', () => {
    assert.equal(isNotDeployed({ response: { status: 404 } }), true);
    assert.equal(isNotDeployed({ response: { status: 501 } }), true);
    assert.equal(isNotDeployed({ response: { status: 500 } }), false);
    assert.equal(isNotDeployed(new Error('Network Error')), false);
    assert.equal(isNotDeployed(null), false);
  });

  it('keeps every provisional member path in one place', () => {
    assert.deepEqual(SUBSCRIPTION_ENDPOINTS, {
      me: '/subscriptions/me',
      plans: '/subscriptions/plans',
      aiUsage: '/subscriptions/me/ai-allowance',
      billingHistory: '/subscriptions/me/billing-history',
      accessRequests: '/subscriptions/me/access-requests',
    });
  });
});

describe('monetization screen wiring', () => {
  const read = (p: string) => readFileSync(join(SRC, p), 'utf8');

  it('registers every monetization route', () => {
    const routes = read('app/navigation/routes.ts');
    const registry = read('app/routes/screenRegistry.tsx');
    for (const name of ['plans', 'aiUsage', 'aiLimitReached', 'subscription', 'billingHistory', 'subscriptionExpired']) {
      assert.match(routes, new RegExp(`\\| '${name}'`));
      assert.match(registry, new RegExp(`\\b${name}: `));
    }
  });

  it('adds the plan card to Profile without touching the bottom navigation', () => {
    assert.match(read('features/profile/screens/ProfileScreen.tsx'), /<SubscriptionCard \/>/);
    assert.doesNotMatch(read('app/AppShell.tsx'), /'(plans|aiUsage|aiLimitReached|subscription|billingHistory|subscriptionExpired)'/);
  });

  it('keeps Request Access disabled with no support redirect', () => {
    const plans = read('features/subscription/screens/PlansScreen.tsx');
    assert.match(plans, /<GlassButton[\s\S]*?\bdisabled\b/);
    assert.doesNotMatch(plans, /openUrl|LEGAL_URLS|onPress=\{\(\) => void/);
    assert.doesNotMatch(read('features/subscription/api/subscription-api.ts'), /accessRequests|\.post\(/);
  });

  it('uses no payment SDKs', () => {
    const files = [
      'features/subscription/screens/PlansScreen.tsx',
      'features/subscription/screens/AiUsageScreen.tsx',
      'features/subscription/screens/AiLimitReachedScreen.tsx',
      'features/subscription/screens/SubscriptionScreen.tsx',
      'features/subscription/screens/BillingHistoryScreen.tsx',
      'features/subscription/screens/SubscriptionExpiredScreen.tsx',
      'features/subscription/components/SubscriptionCard.tsx',
      'features/subscription/components/UpgradeSheet.tsx',
      'features/subscription/api/subscription-api.ts',
    ];
    for (const f of files) assert.doesNotMatch(read(f), /revenuecat|razorpay|react-native-purchases/i, f);
  });
});
