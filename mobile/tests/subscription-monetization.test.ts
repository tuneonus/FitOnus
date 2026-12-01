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
import { subscriptionApi } from '../src/features/subscription/api/subscription-api';
import { apiClient } from '../src/services/api-client';
import { normalizeMobileApiError } from '../src/services/error-normalizer';
import { shouldRetryQuery } from '../src/providers/query-provider';
import {
  accessRequestErrorMessage,
  accessRequestPill,
  approvedSince,
  isRequestable,
  newIdempotencyKey,
  pendingRequest,
} from '../src/features/subscription/utils/access-requests';
import type { AccessRequest } from '../src/features/subscription/types/subscription';
import {
  bestYearlySaving,
  billingAmount,
  billingRecordTitle,
  billingStatusPill,
  bindingWindow,
  daysLeft,
  grantsAccess,
  hasEnded,
  notStarted,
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
  warningThresholds: [80, 90, 100],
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

  it('marks Plus as Recommended and Pro as the highest allowance, with the reference taglines', () => {
    assert.equal(PLAN_PRESENTATION.plus.badge, 'Recommended');
    assert.equal(PLAN_PRESENTATION.pro.badge, 'Highest AI Allowance');
    assert.equal(PLAN_PRESENTATION.free.badge, undefined);
    assert.equal(PLAN_PRESENTATION.pro.tagline, 'Reach your full potential');
    assert.equal(PLAN_PRESENTATION.plus.tagline, 'Build healthier habits');
    assert.equal(PLAN_PRESENTATION.free.tagline, 'Start your journey');
    assert.equal(PLAN_PRESENTATION.plus.includes, 'Everything in Free, plus:');
    assert.equal(PLAN_PRESENTATION.pro.includes, 'Everything in Plus, plus:');
    assert.ok(PLAN_PRESENTATION.free.highlights.includes('AI fitness coaching'));
    // Plans differ by AI allowance only: no unsupported promises in any plan's benefits.
    const copy = Object.values(PLAN_PRESENTATION).flatMap((p) => [p.badge ?? '', p.tagline, ...p.highlights]).join(' ');
    assert.doesNotMatch(copy, /unlimited|priority|personali[sz]ed|faster|exclusive/i);
    assert.deepEqual(PLAN_DISPLAY_ORDER, ['pro', 'plus', 'free']);
  });
});

describe('allowance usage', () => {
  it('floors the percentage so 79.9% shows no warning', () => {
    assert.equal(usagePercent(win({ unitLimit: 1000, unitsUsed: 799 })), 79);
    assert.equal(warningLevel(79, [80, 90, 100]), null);
    assert.equal(warningLevel(80, [80, 90, 100]), 80);
    assert.equal(warningLevel(89, [80, 90, 100]), 80);
    assert.equal(warningLevel(90, [80, 90, 100]), 90);
    assert.equal(warningLevel(100, [80, 90, 100]), 100);
    assert.equal(warningLevel(null, [80, 90, 100]), null);
  });

  it('treats a null limit as not set and a zero limit as exhausted', () => {
    assert.equal(usagePercent(win({ unitLimit: null, unitsUsed: 5 })), null);
    assert.equal(remainingUnits(win({ unitLimit: null })), null);
    assert.equal(usagePercent(win({ unitLimit: 0 })), 100);
    assert.equal(isExhausted(win({ unitLimit: 0 })), true);
    assert.equal(usagePercent(win({ unitLimit: 50, unitsUsed: 70 })), 100);
  });

  it('prefers the server exhausted verdict over local arithmetic', () => {
    assert.equal(isExhausted(win({ unitLimit: 100, unitsUsed: 98, exhausted: true })), true);
    assert.equal(isExhausted(win({ unitLimit: 100, unitsUsed: 100, exhausted: false })), false);
    assert.equal(isExhausted(win({ unitLimit: null, unitsUsed: 500, exhausted: false })), false);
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
    assert.equal(warningCopy(win({ unitsUsed: 94 }), now)?.title, "You've used 94% of your weekly AI allowance");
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
    assert.equal(daysLeft('2026-11-26T00:00:00Z', NOW), null);
  });

  it('follows the server access state: elapsed ends access, not_started is scheduled', () => {
    const elapsed = sub({ status: 'expired', accessState: 'elapsed', expiresAt: '2026-11-26T00:00:00Z' });
    assert.equal(hasEnded(elapsed, NOW), true);
    assert.equal(subscriptionStatus(elapsed, NOW).label, 'Expired');
    assert.equal(hasEnded(sub({ accessState: 'elapsed' }), NOW), true);
    const later = sub({ accessState: 'not_started', startsAt: '2026-12-01T00:00:00Z' });
    assert.equal(notStarted(later, NOW), true);
    assert.equal(grantsAccess(later, NOW), false);
    assert.deepEqual(subscriptionStatus(later, NOW), { label: 'Scheduled', tone: 'neutral', detail: 'Starts 1 Dec' });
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

  it('keeps every member path in one place', () => {
    assert.deepEqual(SUBSCRIPTION_ENDPOINTS, {
      me: '/subscriptions/me',
      plans: '/subscriptions/plans',
      aiUsage: '/subscriptions/me/ai-allowance',
      billingHistory: '/subscriptions/me/billing-history',
      accessRequests: '/subscriptions/me/access-requests',
    });
  });
});

describe('member API contract (M06)', () => {
  const ok = (data: unknown) => Promise.resolve({ data: { success: true, data, message: 'OK' } });
  const withGet = async <T>(impl: (url: string) => Promise<unknown>, run: () => Promise<T>): Promise<T> => {
    const original = apiClient.get;
    apiClient.get = impl as typeof apiClient.get;
    try {
      return await run();
    } finally {
      apiClient.get = original;
    }
  };

  it('reads /me with an elapsed subscription as ended on the default plan', async () => {
    const body = {
      asOf: '2026-11-27T09:00:00.000Z',
      plan: { code: 'free', name: 'Free', description: null, tierRank: 0, isDefault: true },
      source: 'default',
      isComplimentary: false,
      accessExpiresAt: null,
      daysRemaining: null,
      subscription: {
        id: 's1', planCode: 'plus', status: 'expired', accessState: 'elapsed', grantType: 'complimentary',
        provider: 'manual', billingPeriod: 'custom', startsAt: '2026-10-01T00:00:00.000Z',
        expiresAt: '2026-11-26T00:00:00.000Z', autoRenew: false, cancelledAt: null,
      },
    };
    const res = await withGet((url) => (assert.equal(url, '/subscriptions/me'), ok(body)), subscriptionApi.getMySubscription);
    assert.ok(res.available);
    assert.equal(res.data.plan.code, 'free');
    assert.equal(hasEnded(res.data.subscription!, NOW), true);
  });

  it('reads plans with currentPlanCode and unlimited allowances', async () => {
    const body = {
      currentPlanCode: 'plus',
      plans: [
        { ...plan('plus'), isCurrent: true, allowances: [
          { period: 'weekly', unitLimit: 100, warningThresholds: [80, 90, 100] },
          { period: 'monthly', unitLimit: null, warningThresholds: [] },
        ] },
      ],
    };
    const res = await withGet(() => ok(body), subscriptionApi.getPlans);
    assert.ok(res.available);
    assert.equal(res.data.currentPlanCode, 'plus');
    assert.equal(res.data.plans[0]!.allowances!.filter((a) => a.unitLimit != null).length, 1);
  });

  it('reads the allowance and honours the server exhausted flag in the binding window', async () => {
    const body = {
      asOf: '2026-11-27T09:00:00.000Z',
      planCode: 'plus',
      windows: [
        { period: 'weekly', periodStart: '2026-11-23', periodEnd: '2026-11-30', resetsAt: '2026-11-30T00:00:00.000Z',
          unitLimit: 100, unitsUsed: 100, unitsRemaining: 0, percentUsed: 100, warningThresholds: [80, 90, 100],
          thresholdsReached: [80, 90, 100], exhausted: true },
        { period: 'monthly', periodStart: '2026-11-01', periodEnd: '2026-12-01', resetsAt: '2026-12-01T00:00:00.000Z',
          unitLimit: null, unitsUsed: 140, unitsRemaining: null, percentUsed: null, warningThresholds: [],
          thresholdsReached: [], exhausted: false },
      ],
      featureWeights: [{ feature: 'coach_chat', units: 1 }],
      byFeature: [{ feature: 'coach_chat', requests: 40, unitsUsed: 40 }],
    };
    const res = await withGet((url) => (assert.equal(url, '/subscriptions/me/ai-allowance'), ok(body)), subscriptionApi.getAiUsage);
    assert.ok(res.available);
    assert.equal(bindingWindow(res.data.windows)?.period, 'weekly');
    assert.equal(remainingUnits(res.data.windows[1]!), null);
    assert.equal(featureLabel(res.data.byFeature![0]!), 'AI Coach (Chat)');
  });

  it('pages billing history by an encoded cursor until nextCursor is null', async () => {
    const urls: string[] = [];
    const record = { id: 'r1', recordType: 'complimentary', status: 'succeeded', provider: 'manual', planCode: 'plus',
      planName: null, currency: 'INR', amountMinor: 0, taxMinor: 0, refundedMinor: 0, periodStart: null, periodEnd: null,
      description: null, occurredAt: '2026-11-20T00:00:00.000Z' };
    const get = (url: string) => {
      urls.push(url);
      return ok(url.includes('cursor=') ? { items: [record], nextCursor: null } : { items: [record], nextCursor: 'a/b c' });
    };
    const first = await withGet(get, () => subscriptionApi.getBillingHistory(null));
    assert.ok(first.available);
    const second = await withGet(get, () => subscriptionApi.getBillingHistory(first.data.nextCursor));
    assert.ok(second.available);
    assert.equal(second.data.nextCursor, null);
    assert.deepEqual(urls, ['/subscriptions/me/billing-history', '/subscriptions/me/billing-history?cursor=a%2Fb%20c']);
    assert.equal(billingRecordTitle(second.data.items[0]!), 'Plus · Complimentary');
  });

  it('surfaces a 400 bad cursor as a failure, not as "not available"', async () => {
    const err = { response: { status: 400, data: { error: { code: 'VALIDATION_FAILED' } } } };
    await assert.rejects(withGet(() => Promise.reject(err), () => subscriptionApi.getBillingHistory('x')));
  });

  it('maps AI_ALLOWANCE_EXCEEDED to a non-retried allowance message with the reset day', () => {
    const n = normalizeMobileApiError({
      response: {
        status: 429,
        data: { error: { code: 'AI_ALLOWANCE_EXCEEDED', message: 'x', details: { period: 'weekly', resetsAt: '2026-11-30T12:00:00.000Z' } } },
      },
    });
    assert.equal(n.code, 'AI_ALLOWANCE_EXCEEDED');
    assert.equal(n.isRateLimit, true);
    assert.match(n.userMessage, /weekly AI allowance\. It resets on 30 Nov\./);
    assert.equal(shouldRetryQuery(0, { normalized: n }), false);
    const daily = normalizeMobileApiError({ response: { status: 429, data: { error: { code: 'AI_QUOTA_EXCEEDED' } } } });
    assert.equal(daily.code, 'AI_QUOTA_EXCEEDED');
  });
});

describe('access requests (M07-A)', () => {
  const request = (over: Partial<AccessRequest> = {}): AccessRequest => ({
    id: 'r1',
    status: 'pending',
    requestedPlan: { code: 'plus', name: 'Plus' },
    currentPlanCode: 'free',
    message: null,
    rejectionReason: null,
    createdAt: '2026-11-28T09:00:00.000Z',
    decidedAt: null,
    ...over,
  });
  const envelope = (data: unknown) => Promise.resolve({ data: { success: true, data, message: 'OK' } });

  it('lists, creates with an Idempotency-Key and cancels through the documented paths', async () => {
    const originalGet = apiClient.get;
    const originalPost = apiClient.post;
    const calls: Array<{ url: string; body: unknown; headers: unknown }> = [];
    apiClient.get = ((url: string) => (calls.push({ url, body: undefined, headers: undefined }), envelope({ items: [request()] }))) as typeof apiClient.get;
    apiClient.post = ((url: string, body?: unknown, config?: { headers?: unknown }) => (
      calls.push({ url, body, headers: config?.headers }), envelope(request({ status: 'cancelled' }))
    )) as typeof apiClient.post;
    try {
      const list = await subscriptionApi.getAccessRequests();
      assert.ok(list.available);
      assert.equal(list.data.items.length, 1);
      await subscriptionApi.createAccessRequest({ planCode: 'pro', message: '  ' }, 'ar-key-1234');
      await subscriptionApi.createAccessRequest({ planCode: 'pro', message: ' More coaching ' }, 'ar-key-5678');
      const cancelled = await subscriptionApi.cancelAccessRequest('r1');
      assert.equal(cancelled.status, 'cancelled');
    } finally {
      apiClient.get = originalGet;
      apiClient.post = originalPost;
    }
    assert.deepEqual(calls, [
      { url: '/subscriptions/me/access-requests', body: undefined, headers: undefined },
      { url: '/subscriptions/me/access-requests', body: { planCode: 'pro' }, headers: { 'Idempotency-Key': 'ar-key-1234' } },
      { url: '/subscriptions/me/access-requests', body: { planCode: 'pro', message: 'More coaching' }, headers: { 'Idempotency-Key': 'ar-key-5678' } },
      { url: '/subscriptions/me/access-requests/r1/cancel', body: undefined, headers: undefined },
    ]);
  });

  it('treats a missing access-request route as not available yet', async () => {
    const original = apiClient.get;
    apiClient.get = (() => Promise.reject({ response: { status: 404 } })) as typeof apiClient.get;
    try {
      assert.deepEqual(await subscriptionApi.getAccessRequests(), { available: false });
    } finally {
      apiClient.get = original;
    }
  });

  it('allows requests only for a higher, non-default plan', () => {
    assert.equal(isRequestable({ tierRank: 1, isDefault: false }, 0), true);
    assert.equal(isRequestable({ tierRank: 1, isDefault: false }, 1), false);
    assert.equal(isRequestable({ tierRank: 1, isDefault: false }, 2), false);
    assert.equal(isRequestable({ tierRank: 0, isDefault: true }, -1), false);
    assert.equal(isRequestable({ tierRank: 2, isDefault: false }, null), false);
  });

  it('finds the pending request and detects approvals newer than the cached entitlement', () => {
    const approved = request({ id: 'r2', status: 'approved', decidedAt: '2026-11-29T10:00:00.000Z' });
    assert.equal(pendingRequest([approved, request()])?.id, 'r1');
    assert.equal(pendingRequest([approved]), null);
    assert.equal(approvedSince([approved], Date.parse('2026-11-29T09:00:00.000Z')), true);
    assert.equal(approvedSince([approved], Date.parse('2026-11-29T11:00:00.000Z')), false);
    assert.equal(approvedSince([approved], undefined), false);
    assert.equal(approvedSince([request({ status: 'rejected', decidedAt: '2026-11-29T10:00:00.000Z' })], 1), false);
  });

  it('labels statuses and maps refusal reasons to member copy', () => {
    assert.deepEqual(accessRequestPill('rejected'), { text: 'Declined', tone: 'neutral' });
    assert.deepEqual(accessRequestPill('pending'), { text: 'Pending', tone: 'warn' });
    const refusal = (reason: string) => ({ response: { status: 409, data: { error: { code: 'CONFLICT', details: { reason } } } } });
    assert.match(accessRequestErrorMessage(refusal('request_pending'), 'x'), /already have a request/);
    assert.match(accessRequestErrorMessage(refusal('provider_managed'), 'x'), /app store/);
    assert.equal(accessRequestErrorMessage(new Error('offline'), 'Try again'), 'Try again');
  });

  it('builds idempotency keys the server accepts', () => {
    const key = newIdempotencyKey(1_700_000_000_000, () => 0.5);
    assert.match(key, /^[A-Za-z0-9_.:-]{8,255}$/);
    assert.notEqual(newIdempotencyKey(), newIdempotencyKey());
  });
});

describe('monetization screen wiring', () => {
  const read = (p: string) => readFileSync(join(SRC, p), 'utf8');

  it('compares AI access on Choose Your Plan without technical counts or unsupported promises', () => {
    const plans = read('features/subscription/screens/PlansScreen.tsx');
    assert.match(plans, /planUsageHighlights\(plan, plans\)/);
    assert.match(plans, /copy\.includes/);
    assert.match(plans, /copy\.highlights/);
    assert.match(plans, /Every plan includes all FitOnus AI features; plans differ only in how much AI/);
    assert.match(plans, /AI usage limits apply to every plan/);
    assert.match(plans, /See Usage for/);
    assert.match(plans, /Continue for Free/);
    assert.doesNotMatch(plans, /formatUnits|unitLimit|plan\.allowances|unlimited|full power|faster progress/i);
  });

  it('registers every monetization route', () => {
    const routes = read('app/navigation/routes.ts');
    const registry = read('app/routes/screenRegistry.tsx');
    for (const name of ['plans', 'aiUsage', 'aiLimitReached', 'subscription', 'billingHistory', 'subscriptionExpired', 'accessRequests']) {
      assert.match(routes, new RegExp(`\\| '${name}'`));
      assert.match(registry, new RegExp(`\\b${name}: `));
    }
  });

  it('adds the plan card to Profile without touching the bottom navigation', () => {
    assert.match(read('features/profile/screens/ProfileScreen.tsx'), /<SubscriptionCard \/>/);
    assert.doesNotMatch(read('app/AppShell.tsx'), /'(plans|aiUsage|aiLimitReached|subscription|billingHistory|subscriptionExpired)'/);
  });

  it('enables Request Access only for an upgrade with the real catalogue and API, with no support redirect', () => {
    const plans = read('features/subscription/screens/PlansScreen.tsx');
    assert.match(plans, /const requestsOn = fromApi && requests\.available === true;/);
    assert.match(plans, /const canRequest = requestsOn && upgrade && !pending && !createRequest\.isPending;/);
    // Without a Test Store purchase (M08-A) the access-request rule is unchanged.
    // Continue for Free is the only other enabled action; it just leaves the screen.
    assert.match(plans, /disabled=\{buyable \? storeBusy : !pending && !canRequest && !continueFree\}/);
    assert.match(plans, /continueFree \? goBack : submit/);
    assert.match(plans, /navigate\('accessRequests'\)/);
    // The footer links Terms and Privacy only; requests never redirect to support.
    assert.match(plans, /LEGAL_URLS\.terms/);
    assert.match(plans, /LEGAL_URLS\.privacy/);
    assert.doesNotMatch(plans, /LEGAL_URLS\.support/);
  });

  it('links request history from Subscription and refreshes the entitlement on subscription notices', () => {
    assert.match(read('features/subscription/screens/SubscriptionScreen.tsx'), /navigate\('accessRequests'\)/);
    assert.match(read('features/subscription/screens/AccessRequestsScreen.tsx'), /cancel\.mutate\(request\.id/);
    assert.match(read('features/notifications/components/NotificationBridge.tsx'), /onSubscriptionNotice: \(\) => void refreshEntitlement\(\)/);
    assert.match(read('features/subscription/hooks/entitlement-refresh.ts'), /invalidateQueries\(\{ queryKey: \['subscription'\] \}\)/);
  });

  // M08-A: the RevenueCat SDK is isolated in billing/revenuecat-client.ts; screens and the API layer never import it.
  it('keeps payment SDKs out of screens and the API layer', () => {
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
    for (const f of files) assert.doesNotMatch(read(f), /razorpay|react-native-purchases/i, f);
    assert.match(read('features/subscription/billing/revenuecat-client.ts'), /from 'react-native-purchases'/);
  });
});
