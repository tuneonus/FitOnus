import { describe, expect, it } from 'vitest';
import {
  allowanceThresholdCrossings,
  utcDay,
  type CheckAiQuotaResult,
} from '../../../src/modules/app-settings/application/use-cases/check-and-record-ai-quota.js';
import {
  resolveAllowanceWindows,
  utcPeriodBounds,
  type AllowanceAdjustment,
  type AllowancePolicy,
} from '../../../src/modules/subscriptions/domain/allowance.js';

const at = (iso: string) => new Date(iso);
const day = (d: Date) => d.toISOString().slice(0, 10);

describe('UTC allowance periods', () => {
  it('starts weeks on Monday 00:00 UTC', () => {
    const sundayNight = utcPeriodBounds('weekly', at('2026-12-06T23:59:59.999Z'));
    expect([day(sundayNight.start), day(sundayNight.end)]).toEqual(['2026-11-30', '2026-12-07']);
    const mondayMidnight = utcPeriodBounds('weekly', at('2026-12-07T00:00:00Z'));
    expect([day(mondayMidnight.start), day(mondayMidnight.end)]).toEqual(['2026-12-07', '2026-12-14']);
    // A week spanning a year boundary.
    const newYear = utcPeriodBounds('weekly', at('2027-01-01T12:00:00Z'));
    expect([day(newYear.start), day(newYear.end)]).toEqual(['2026-12-28', '2027-01-04']);
  });

  it('starts months on the 1st 00:00 UTC, including December and leap Februaries', () => {
    const december = utcPeriodBounds('monthly', at('2026-12-31T23:59:59Z'));
    expect([day(december.start), day(december.end)]).toEqual(['2026-12-01', '2027-01-01']);
    const leap = utcPeriodBounds('monthly', at('2028-02-29T08:00:00Z'));
    expect([day(leap.start), day(leap.end)]).toEqual(['2028-02-01', '2028-03-01']);
  });

  it('uses the UTC day for ledger rows, whatever the local time zone', () => {
    // 01:30 IST on 7 December is still 6 December in UTC.
    expect(utcDay(at('2026-12-07T01:30:00+05:30'))).toBe('2026-12-06');
  });
});

describe('allowance window resolution', () => {
  const NOW = at('2026-12-02T10:00:00Z'); // week 2026-11-30, month 2026-12
  const policy = (
    period: 'daily' | 'weekly' | 'monthly',
    unitLimit: number,
    thresholds = [80, 90, 100],
  ): AllowancePolicy => ({
    planCode: 'plus',
    period,
    unitLimit,
    warningThresholds: thresholds,
    isEnforced: true,
  });
  let seq = 0;
  const adjustment = (extra: Partial<AllowanceAdjustment>): AllowanceAdjustment => {
    seq += 1;
    return {
      id: `adj-${seq}`,
      adjustmentType: 'bonus',
      period: 'weekly',
      unitAmount: 10,
      startsAt: at('2026-12-01T00:00:00Z'),
      endsAt: at('2026-12-05T00:00:00Z'),
      createdAt: at(`2026-11-0${seq % 9 || 1}T00:00:00Z`),
      ...extra,
    };
  };

  it('has no window, and so no allowance limit, for a plan without a policy', () => {
    expect(resolveAllowanceWindows({ policies: [], adjustments: [], now: NOW })).toEqual([]);
  });

  it('enforces weekly and monthly windows at the same time', () => {
    const windows = resolveAllowanceWindows({ policies: [policy('weekly', 20), policy('monthly', 50)], adjustments: [], now: NOW });
    expect(windows).toEqual([
      { period: 'weekly', periodStart: '2026-11-30', periodEnd: '2026-12-07', unitLimit: 20, warningThresholds: [80, 90, 100] },
      { period: 'monthly', periodStart: '2026-12-01', periodEnd: '2027-01-01', unitLimit: 50, warningThresholds: [80, 90, 100] },
    ]);
  });

  it('adds bonuses that overlap the window and ignores the rest', () => {
    const windows = resolveAllowanceWindows({
      policies: [policy('weekly', 20)],
      adjustments: [
        adjustment({ unitAmount: 5 }), // overlaps this week
        adjustment({ unitAmount: 7, startsAt: at('2026-11-20T00:00:00Z'), endsAt: at('2026-11-30T00:00:00Z') }), // ended
        adjustment({ unitAmount: 9, period: 'monthly' }), // other period
      ],
      now: NOW,
    });
    expect(windows[0]!.unitLimit).toBe(25);
  });

  it('replaces the policy limit with the newest override in force, then adds bonuses', () => {
    const windows = resolveAllowanceWindows({
      policies: [policy('weekly', 20)],
      adjustments: [
        adjustment({ adjustmentType: 'override', unitAmount: 100, endsAt: null, createdAt: at('2026-11-01T00:00:00Z') }),
        adjustment({ adjustmentType: 'override', unitAmount: 3, endsAt: null, createdAt: at('2026-11-15T00:00:00Z') }),
        adjustment({ adjustmentType: 'override', unitAmount: 999, startsAt: at('2026-12-03T00:00:00Z'), endsAt: null, createdAt: at('2026-11-20T00:00:00Z') }), // not yet in force
        adjustment({ unitAmount: 2 }),
      ],
      now: NOW,
    });
    expect(windows[0]!.unitLimit).toBe(5);
  });

  it('lets an override give an allowance to a period the plan has no policy for', () => {
    const windows = resolveAllowanceWindows({
      policies: [],
      adjustments: [adjustment({ adjustmentType: 'override', period: 'monthly', unitAmount: 12, endsAt: null })],
      now: NOW,
    });
    expect(windows).toEqual([
      {
        period: 'monthly',
        periodStart: '2026-12-01',
        periodEnd: '2027-01-01',
        unitLimit: 12,
        warningThresholds: [],
      },
    ]);
  });

  it('uses daily and weekly UTC boundaries while a disabled monthly policy stays disabled under an override', () => {
    const windows = resolveAllowanceWindows({
      policies: [
        policy('daily', 15, [70, 95, 100]),
        policy('weekly', 50),
        { ...policy('monthly', 1), isEnforced: false },
      ],
      adjustments: [
        adjustment({ period: 'monthly', adjustmentType: 'override', unitAmount: 0, endsAt: null }),
      ],
      now: NOW,
    });
    expect(windows.map((w) => [w.period, w.unitLimit, w.periodStart, w.periodEnd])).toEqual([
      ['daily', 15, '2026-12-02', '2026-12-03'],
      ['weekly', 50, '2026-11-30', '2026-12-07'],
    ]);
    expect(windows[0]!.warningThresholds).toEqual([70, 95, 100]);
  });
});

describe('usage warning thresholds', () => {
  const reservation = (unitsUsed: number, unitLimit = 10): CheckAiQuotaResult => ({
    userId: 'user-1',
    actionType: 'coach_chat',
    usageDate: '2026-12-02',
    currentUsage: 1,
    limit: 20,
    remaining: 19,
    totalUsage: 1,
    totalLimit: 50,
    unitsCharged: 1,
    allowanceWindows: [{ period: 'weekly', periodStart: '2026-11-30', periodEnd: '2026-12-07', unitLimit, unitsUsed }],
    allowance: {
      planCode: 'free',
      unitWeight: 1,
      windows: [
        { period: 'weekly', periodStart: '2026-11-30', periodEnd: '2026-12-07', unitLimit, warningThresholds: [80, 90, 100] },
      ],
    },
  });
  const thresholds = (r: CheckAiQuotaResult, refunded = 0) => allowanceThresholdCrossings(r, refunded).map((c) => c.threshold);

  it('reports every threshold the usage has reached', () => {
    expect(thresholds(reservation(7))).toEqual([]);
    expect(thresholds(reservation(8))).toEqual([80]);
    expect(thresholds(reservation(9))).toEqual([80, 90]);
    expect(thresholds(reservation(10))).toEqual([80, 90, 100]);
  });

  it('counts usage after a cache-hit refund, and never warns on a zero limit', () => {
    expect(thresholds(reservation(8), 1)).toEqual([]);
    expect(thresholds(reservation(0, 0))).toEqual([]);
  });
});
