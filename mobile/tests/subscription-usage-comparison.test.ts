import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPROVED_PLAN_CATALOGUE } from '../src/features/subscription/constants';
import type { SubscriptionPlan } from '../src/features/subscription/types/subscription';
import { planUsageHighlights } from '../src/features/subscription/utils/plan-comparison';
import { formatResetTimestamp, warningCopy, warningLevel } from '../src/features/subscription/utils/subscription-format';
import { coachLimitNotice, limitAction } from '../src/features/subscription/utils/limit-notice';
import { blockFromDetails, coachGate } from '../src/features/subscription/stores/allowance-gate-store';

const plans: SubscriptionPlan[] = APPROVED_PLAN_CATALOGUE.map((plan, i) => ({
  ...plan,
  allowances: [
    { period: 'daily', unitLimit: [5, 15, 30][i]! },
    { period: 'weekly', unitLimit: [20, 50, 100][i]! },
    { period: 'monthly', unitLimit: null },
  ],
}));

describe('AI access comparisons from the server catalogue', () => {
  it('compares each paid plan with the tier below it, and gives Free no multiplier', () => {
    assert.deepEqual(planUsageHighlights(plans[0]!, plans), []);
    assert.deepEqual(planUsageHighlights(plans[1]!, plans), ['3× Free daily AI usage', '2.5× Free weekly AI usage']);
    assert.deepEqual(planUsageHighlights(plans[2]!, plans), ['2× Plus AI usage, daily and weekly']);
  });

  it('changes multipliers when the admin changes a plan, without inventing amounts or changing prices', () => {
    const changed = plans.map((p) => p.code === 'free'
      ? { ...p, allowances: [{ period: 'daily' as const, unitLimit: 10 }, { period: 'weekly' as const, unitLimit: 25 }] }
      : p);
    assert.deepEqual(planUsageHighlights(changed[1]!, changed), ['1.5× Free daily AI usage', '2× Free weekly AI usage']);
    assert.deepEqual(changed[1]!.prices, APPROVED_PLAN_CATALOGUE[1]!.prices);
    const triple = plans.map((p) => p.code === 'pro'
      ? { ...p, allowances: [{ period: 'daily' as const, unitLimit: 45 }, { period: 'weekly' as const, unitLimit: 150 }] }
      : p);
    assert.deepEqual(planUsageHighlights(triple[2]!, triple), ['3× Plus AI usage, daily and weekly']);
  });

  it('omits multipliers for disabled, missing or zero baselines and marks rounded ratios as approximate', () => {
    assert.deepEqual(planUsageHighlights(APPROVED_PLAN_CATALOGUE[1]!, APPROVED_PLAN_CATALOGUE), []);
    assert.deepEqual(planUsageHighlights(APPROVED_PLAN_CATALOGUE[2]!, APPROVED_PLAN_CATALOGUE), []);
    const baseline = { ...plans[0]!, allowances: [{ period: 'daily' as const, unitLimit: 0 }, { period: 'weekly' as const, unitLimit: null }] };
    assert.deepEqual(planUsageHighlights(plans[1]!, [baseline]), []);
    // Pro never skips an unconfigured Plus to compare with Free.
    const plusUnset = { ...plans[1]!, allowances: [] };
    assert.deepEqual(planUsageHighlights(plans[2]!, [plans[0]!, plusUnset, plans[2]!]), []);
    const odd = { ...plans[1]!, allowances: [{ period: 'daily' as const, unitLimit: 10 }] };
    const three = { ...plans[0]!, allowances: [{ period: 'daily' as const, unitLimit: 3 }] };
    assert.deepEqual(planUsageHighlights(odd, [three]), ['≈ 3.33× Free daily AI usage']);
  });
});

describe('local reset timestamps and configured warnings', () => {
  it('renders UTC reset instants in the user timezone, including DST', () => {
    const previous = process.env.TZ;
    try {
      process.env.TZ = 'Asia/Kolkata';
      assert.equal(formatResetTimestamp('2026-12-07T00:00:00Z'), '7 Dec 2026, 5:30 AM (UTC+05:30)');
      process.env.TZ = 'America/New_York';
      assert.equal(formatResetTimestamp('2026-03-09T00:00:00Z'), '8 Mar 2026, 8:00 PM (UTC−04:00)');
      assert.equal(formatResetTimestamp('2026-11-02T00:00:00Z'), '1 Nov 2026, 7:00 PM (UTC−05:00)');
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it('takes warning levels and dismissibility from the response rather than a mobile default', () => {
    const window = {
      period: 'daily' as const, periodStart: '2026-12-02', resetsAt: '2026-12-03T00:00:00Z',
      unitLimit: 100, unitsUsed: 70, unitsRemaining: 30, warningThresholds: [60, 85, 100],
    };
    assert.equal(warningLevel(70), null);
    assert.equal(warningLevel(70, window.warningThresholds), 60);
    const copy = warningCopy(window)!;
    assert.equal(copy.level, 60);
    assert.doesNotMatch(copy.title + copy.body, /units/);
    const base = { blocked: false, period: null, resetsAt: null, dailyResetsAt: null, actionFor: () => null, now: Date.parse('2026-12-02T10:00:00Z') };
    assert.match(coachLimitNotice({ ...base, windows: [window] })!.dismissKey!, /:60$/);
    assert.equal(coachLimitNotice({ ...base, windows: [{ ...window, unitsUsed: 90 }] })!.dismissKey, null);
  });
});

describe('daily allowances and mobile regression boundaries', () => {
  it('parses a daily refusal, blocks insufficient weighted requests, and lifts a block after a plan refresh', () => {
    const now = Date.parse('2026-12-02T10:00:00Z');
    const block = blockFromDetails({ period: 'daily', action: 'coach_chat', unitLimit: 5, unitsUsed: 4, resetsAt: '2026-12-03T00:00:00Z' }, now);
    assert.equal(block.period, 'daily');
    const windows = [{ period: 'daily' as const, periodStart: '2026-12-02', resetsAt: '2026-12-03T00:00:00Z', unitLimit: 5, unitsUsed: 4, unitsRemaining: 1 }];
    const usage = { windows, byFeature: [], featureWeights: [{ feature: 'coach_chat', units: 2 }] };
    assert.equal(coachGate({ block, usage, usageFetchedAt: now + 1, now }).blocked, true);
    assert.equal(coachGate({ block, usage: { ...usage, windows: [{ ...windows[0]!, unitLimit: 15, unitsRemaining: 11 }] }, usageFetchedAt: now + 2, now }).blocked, false);
    assert.equal(limitAction({ ended: false, plans, currentTierRank: 0, period: 'daily', unitLimit: 5 }), 'upgrade');
    assert.equal(limitAction({ ended: false, plans, currentTierRank: 2, period: 'daily', unitLimit: 30 }), null);
    assert.equal(limitAction({ ended: true, plans, currentTierRank: 2, period: 'daily', unitLimit: 30 }), 'renew');
  });

  it('limits Usage progress rows to daily/weekly and shows no technical allowance counts', () => {
    const screen = readFileSync(join(__dirname, '../src/features/subscription/screens/AiUsageScreen.tsx'), 'utf8');
    assert.match(screen, /w\.period === 'daily' \|\| w\.period === 'weekly'/);
    assert.doesNotMatch(screen, /formatUnits|Monthly limit|monthly allowance/);
    assert.match(screen, /formatResetTimestamp/);
  });
});
