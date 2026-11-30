import { describe, expect, it } from 'vitest';
import type { SubscriptionRepository } from '../../../src/modules/subscriptions/application/ports.js';
import {
  accessStateOf,
  GetMyAiAllowanceUseCase,
  GetMyBillingHistoryUseCase,
  GetMySubscriptionUseCase,
  ListMemberPlansUseCase,
  type MemberSubscriptionDeps,
} from '../../../src/modules/subscriptions/application/use-cases/member-subscriptions.js';
import type { AllowanceWindow } from '../../../src/modules/subscriptions/domain/allowance.js';
import type { Entitlement } from '../../../src/modules/subscriptions/domain/entitlement.js';
import type { Subscription, SubscriptionPlan } from '../../../src/modules/subscriptions/domain/subscription.js';
import { actorFor } from '../../helpers/fakes.js';

/** Member read use cases (M06): own-data scoping, expiry, allowance arithmetic and billing pagination (no database). */

const NOW = new Date('2026-11-29T10:00:00.000Z'); // a Sunday: weekly window 2026-11-23..2026-11-30
const member = actorFor('member');

const plan = (code: string, tierRank: number, extra: Partial<SubscriptionPlan> = {}): SubscriptionPlan => ({
  code,
  name: code.toUpperCase(),
  description: null,
  tierRank,
  isDefault: code === 'free',
  isActive: true,
  ...extra,
});
const PLANS = [plan('free', 0), plan('plus', 1), plan('pro', 2), plan('legacy', 3, { isActive: false })];

const subscription = (over: Partial<Subscription> = {}): Subscription => ({
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  userId: member.userId,
  planCode: 'plus',
  priceId: null,
  billingPeriod: 'monthly',
  grantType: 'complimentary',
  provider: 'manual',
  store: null,
  providerSubscriptionId: null,
  status: 'active',
  startsAt: new Date('2026-11-01T00:00:00.000Z'),
  expiresAt: new Date('2026-12-01T12:00:00.000Z'),
  autoRenew: false,
  cancelledAt: null,
  endedAt: null,
  revokedAt: null,
  revokedBy: null,
  revokeReason: null,
  grantedBy: null,
  grantNote: 'internal note',
  replacesSubscriptionId: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

function setup(options: { entitlement?: Partial<Entitlement>; windows?: AllowanceWindow[]; unitsUsed?: number[] } = {}) {
  const calls: string[] = [];
  const entitlement: Entitlement = {
    userId: member.userId,
    plan: PLANS[0]!,
    source: 'default',
    subscription: null,
    accessExpiresAt: null,
    ...options.entitlement,
  };
  const billingRows = Array.from({ length: 3 }, (_, i) => ({
    id: `0000000${i}-0000-4000-8000-000000000000`,
    subscriptionId: null,
    planCode: 'plus',
    planName: 'Plus',
    recordType: 'complimentary' as const,
    status: 'succeeded',
    provider: 'manual' as const,
    currency: 'INR',
    amountMinor: 0,
    taxMinor: 0,
    refundedMinor: 0,
    periodStart: null,
    periodEnd: null,
    description: null,
    occurredAt: NOW,
  }));
  const deps: MemberSubscriptionDeps = {
    clock: () => NOW,
    repo: {
      listPlans: async () => PLANS,
      listBillingRecordsPage: async (userId: string, limit: number, afterId: string | null) => {
        calls.push(`billing:${userId}:${limit}:${afterId}`);
        return afterId === 'unknown' ? null : billingRows.slice(0, limit);
      },
    } as unknown as SubscriptionRepository,
    reads: {
      listActivePrices: async () => [
        { id: 'p1', planCode: 'plus', billingPeriod: 'monthly', currency: 'INR', amountMinor: 9900 },
      ],
      listActivePolicies: async () => [
        {
          id: 'x',
          planCode: 'plus',
          period: 'monthly',
          unitLimit: 300,
          warningThresholds: [80, 90, 100],
          isEnforced: true,
          isActive: true,
          createdBy: null,
          updatedBy: null,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      listWeights: async () => [
        {
          id: 'w',
          action: 'coach_chat',
          units: 2,
          isActive: true,
          deactivatedAt: null,
          createdBy: null,
          createdAt: NOW,
        },
        ...(['voice_meal', 'meal_photo', 'workout_generator'] as const).map((action, i) => ({
          id: action,
          action,
          units: [2, 3, 5][i]!,
          isActive: true,
          deactivatedAt: null,
          createdBy: null,
          createdAt: NOW,
        })),
        {
          id: 'v',
          action: 'meal_photo',
          units: 9,
          isActive: false,
          deactivatedAt: NOW,
          createdBy: null,
          createdAt: NOW,
        },
      ],
      unitsInWindows: async (userId, windows) => {
        calls.push(`units:${userId}:${windows.map((w) => `${w.periodStart}/${w.periodEnd}`).join(',')}`);
        return options.unitsUsed ?? windows.map(() => 0);
      },
      dailyLedger: async (userId, from, to) => {
        calls.push(`ledger:${userId}:${from}:${to}`);
        return [
          { date: '2026-11-02', action: 'coach_chat', requests: 3, allowanceUnits: 3 },
          { date: '2026-11-20', action: 'coach_chat', requests: 2, allowanceUnits: 2 },
          { date: '2026-11-20', action: 'meal_photo', requests: 1, allowanceUnits: 3 },
        ];
      },
    },
    entitlements: {
      resolve: async (userId: string) => (calls.push(`resolve:${userId}`), entitlement),
    } as unknown as MemberSubscriptionDeps['entitlements'],
    allowance: {
      quote: async (userId: string) => (
        calls.push(`quote:${userId}`),
        { planCode: entitlement.plan.code, unitWeight: 1, windows: options.windows ?? [] }
      ),
    } as unknown as MemberSubscriptionDeps['allowance'],
  };
  return { deps, calls };
}

describe('accessStateOf', () => {
  it.each([
    [subscription(), 'active'],
    [subscription({ status: 'in_grace_period' }), 'grace_period'],
    [subscription({ status: 'on_hold' }), 'on_hold'],
    [subscription({ status: 'paused' }), 'paused'],
    [subscription({ startsAt: new Date('2026-12-01T00:00:00.000Z') }), 'not_started'],
    [subscription({ expiresAt: NOW }), 'elapsed'],
    [subscription({ status: 'on_hold', expiresAt: new Date('2026-11-01T00:00:00.000Z') }), 'elapsed'],
  ])('%#: %s', (sub, state) => {
    expect(accessStateOf(sub, NOW)).toBe(state);
  });
});

describe('ListMemberPlansUseCase', () => {
  it('lists active plans with real prices and null limits where no policy exists', async () => {
    const { deps, calls } = setup();
    const view = await new ListMemberPlansUseCase(deps).execute(member);
    expect(view.currentPlanCode).toBe('free');
    expect(view.plans.map((p) => p.plan.code)).toEqual(['free', 'plus', 'pro']);
    const plus = view.plans[1]!;
    expect(plus.prices).toEqual([{ billingPeriod: 'monthly', currency: 'INR', amountMinor: 9900 }]);
    expect(plus.allowances).toEqual([
      { period: 'daily', unitLimit: null, warningThresholds: [] },
      { period: 'weekly', unitLimit: null, warningThresholds: [] },
      { period: 'monthly', unitLimit: 300, warningThresholds: [80, 90, 100] },
    ]);
    expect(view.plans[0]!.allowances.every((a) => a.unitLimit === null)).toBe(true);
    expect(calls).toEqual([`resolve:${member.userId}`]);
  });

  it('keeps a retired plan in the list for the member still on it', async () => {
    const { deps } = setup({ entitlement: { plan: PLANS[3]!, source: 'subscription' } });
    const view = await new ListMemberPlansUseCase(deps).execute(member);
    expect(view.plans.filter((p) => p.isCurrent).map((p) => p.plan.code)).toEqual(['legacy']);
  });
});

describe('GetMySubscriptionUseCase', () => {
  it('reports a complimentary grant with its expiry and whole days remaining', async () => {
    const sub = subscription();
    const { deps, calls } = setup({
      entitlement: { plan: PLANS[1]!, source: 'subscription', subscription: sub, accessExpiresAt: sub.expiresAt },
    });
    const view = await new GetMySubscriptionUseCase(deps).execute(member);
    expect(view).toMatchObject({ isComplimentary: true, daysRemaining: 3, accessState: 'active' });
    expect(calls).toEqual([`resolve:${member.userId}`]);
  });

  it('reports an elapsed subscription as giving no access before the sweep runs', async () => {
    const sub = subscription({ expiresAt: new Date('2026-11-29T09:59:59.000Z') });
    const { deps } = setup({ entitlement: { subscription: sub } });
    const view = await new GetMySubscriptionUseCase(deps).execute(member);
    expect(view).toMatchObject({ isComplimentary: false, daysRemaining: null, accessState: 'elapsed' });
    expect(view.entitlement.source).toBe('default');
  });

  it('is not complimentary for a paid subscription', async () => {
    const sub = subscription({ grantType: 'paid', provider: 'revenuecat' });
    const { deps } = setup({
      entitlement: { plan: PLANS[1]!, source: 'subscription', subscription: sub, accessExpiresAt: sub.expiresAt },
    });
    expect((await new GetMySubscriptionUseCase(deps).execute(member)).isComplimentary).toBe(false);
  });
});

describe('GetMyAiAllowanceUseCase', () => {
  const monthly: AllowanceWindow = {
    period: 'monthly',
    periodStart: '2026-11-01',
    periodEnd: '2026-12-01',
    unitLimit: 100,
    warningThresholds: [90, 80, 100],
  };

  it('returns both periods, null limits where unlimited, and thresholds reached from exact units', async () => {
    const { deps, calls } = setup({ windows: [monthly], unitsUsed: [3, 12, 85] });
    const view = await new GetMyAiAllowanceUseCase(deps).execute(member);
    expect(view.windows).toEqual([
      {
        period: 'daily',
        periodStart: '2026-11-29',
        periodEnd: '2026-11-30',
        resetsAt: new Date('2026-11-30T00:00:00.000Z'),
        unitLimit: null,
        unitsUsed: 3,
        unitsRemaining: null,
        percentUsed: null,
        warningThresholds: [],
        thresholdsReached: [],
        exhausted: false,
      },
      {
        period: 'weekly',
        periodStart: '2026-11-23',
        periodEnd: '2026-11-30',
        resetsAt: new Date('2026-11-30T00:00:00.000Z'),
        unitLimit: null,
        unitsUsed: 12,
        unitsRemaining: null,
        percentUsed: null,
        warningThresholds: [],
        thresholdsReached: [],
        exhausted: false,
      },
      {
        period: 'monthly',
        periodStart: '2026-11-01',
        periodEnd: '2026-12-01',
        resetsAt: new Date('2026-12-01T00:00:00.000Z'),
        unitLimit: 100,
        unitsUsed: 85,
        unitsRemaining: 15,
        percentUsed: 85,
        warningThresholds: [80, 90, 100],
        thresholdsReached: [80],
        exhausted: false,
      },
    ]);
    expect(view.featureWeights).toEqual([
      { feature: 'coach_chat', units: 2 },
      { feature: 'voice_meal', units: 2 },
      { feature: 'meal_photo', units: 3 },
      { feature: 'workout_generator', units: 5 },
    ]);
    expect(view.byFeature).toEqual([
      { feature: 'coach_chat', requests: 5, unitsUsed: 5 },
      { feature: 'meal_photo', requests: 1, unitsUsed: 3 },
    ]);
    expect(calls).toEqual([
      `quote:${member.userId}`,
      `units:${member.userId}:2026-11-29/2026-11-30,2026-11-23/2026-11-30,2026-11-01/2026-12-01`,
      `ledger:${member.userId}:2026-11-01:2026-12-01`,
    ]);
  });

  it('marks a zero-unit override and an overdrawn window as exhausted', async () => {
    const { deps } = setup({
      windows: [
        { ...monthly, period: 'weekly', periodStart: '2026-11-23', periodEnd: '2026-11-30', unitLimit: 0 },
        monthly,
      ],
      unitsUsed: [0, 0, 104],
    });
    const [, weekly, month] = (await new GetMyAiAllowanceUseCase(deps).execute(member)).windows;
    expect(weekly).toMatchObject({ unitLimit: 0, unitsRemaining: 0, percentUsed: 100, exhausted: true });
    expect(weekly!.thresholdsReached).toEqual([80, 90, 100]);
    expect(month).toMatchObject({ unitsRemaining: 0, percentUsed: 100, exhausted: true, thresholdsReached: [80, 90, 100] });
  });
});

describe('GetMyBillingHistoryUseCase', () => {
  it("reads only the caller's records and returns a cursor when more exist", async () => {
    const { deps, calls } = setup();
    const page = await new GetMyBillingHistoryUseCase(deps).execute(member, { limit: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).toBe(page.items[1]!.id);
    expect(calls).toEqual([`billing:${member.userId}:3:null`]);
  });

  it('returns no cursor on the last page and clamps the limit', async () => {
    const { deps, calls } = setup();
    const page = await new GetMyBillingHistoryUseCase(deps).execute(member, { limit: 500 });
    expect(page.nextCursor).toBeNull();
    expect(calls).toEqual([`billing:${member.userId}:51:null`]);
  });

  it('rejects a cursor that is not one of the caller’s records', async () => {
    const { deps } = setup();
    await expect(new GetMyBillingHistoryUseCase(deps).execute(member, { cursor: 'unknown' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
});
