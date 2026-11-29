import { describe, expect, it } from 'vitest';
import {
  assertRequestablePlan,
  expiringSoonNotice,
  usageWarningNotices,
  utcDateLabel,
} from '../../../src/modules/subscriptions/domain/lifecycle.js';
import type { SubscriptionPlan } from '../../../src/modules/subscriptions/domain/subscription.js';

const plan = (code: string, tierRank: number, extra: Partial<SubscriptionPlan> = {}): SubscriptionPlan => ({
  code,
  name: code.toUpperCase(),
  description: null,
  tierRank,
  isDefault: tierRank === 0,
  isActive: true,
  ...extra,
});
const free = plan('free', 0);
const plus = plan('plus', 1);
const pro = plan('pro', 2);

describe('assertRequestablePlan', () => {
  it('accepts a higher, active, non-default plan', () => {
    expect(assertRequestablePlan(pro, 'pro', plus)).toBe(pro);
  });

  it('refuses unknown, retired and default plans as not requestable', () => {
    for (const [target, code] of [
      [undefined, 'gold'],
      [plan('old', 5, { isActive: false }), 'old'],
      [free, 'free'],
    ] as const) {
      expect(() => assertRequestablePlan(target, code, free)).toThrow(
        expect.objectContaining({ kind: 'unprocessable', details: expect.objectContaining({ reason: 'plan_not_requestable' }) }),
      );
    }
  });

  it('refuses the same or a lower plan as not an upgrade', () => {
    expect(() => assertRequestablePlan(plus, 'plus', plus)).toThrow(
      expect.objectContaining({ kind: 'conflict', details: expect.objectContaining({ reason: 'not_an_upgrade' }) }),
    );
    expect(() => assertRequestablePlan(plus, 'plus', pro)).toThrow(expect.objectContaining({ kind: 'conflict' }));
  });
});

describe('lifecycle notices', () => {
  const now = new Date('2026-11-25T10:00:00Z'); // a Wednesday: week starts 2026-11-23, month 2026-11-01

  it('formats UTC dates without locale', () => {
    expect(utcDateLabel(new Date('2026-12-01T00:00:00Z'))).toBe('1 Dec 2026');
  });

  it('counts whole days left, at least one', () => {
    const soon = expiringSoonNotice({
      userId: 'u',
      plan: plus,
      defaultPlan: free,
      expiresAt: new Date('2026-11-27T09:00:00Z'),
      now,
    });
    expect(soon.body).toContain('in 2 days');
    const hours = expiringSoonNotice({
      userId: 'u',
      plan: plus,
      defaultPlan: free,
      expiresAt: new Date('2026-11-25T11:00:00Z'),
      now,
    });
    expect(hours.body).toContain('in 1 day.');
  });

  it('sends the highest threshold per member and window, and drops windows that have reset', () => {
    const notices = usageWarningNotices(
      [
        { userId: 'a', period: 'weekly', periodStart: '2026-11-23', planCode: 'plus', threshold: 80 },
        { userId: 'a', period: 'weekly', periodStart: '2026-11-23', planCode: 'plus', threshold: 90 },
        { userId: 'a', period: 'weekly', periodStart: '2026-11-16', planCode: 'plus', threshold: 100 },
        { userId: 'a', period: 'monthly', periodStart: '2026-11-01', planCode: 'plus', threshold: 100 },
        { userId: 'b', period: 'weekly', periodStart: '2026-11-23', planCode: 'plus', threshold: 80 },
      ],
      now,
    );
    expect(notices.map((n) => [n.userId, n.title])).toEqual([
      ['a', 'You have used 90% of your weekly AI allowance'],
      ['a', 'You have used all of your monthly AI allowance'],
      ['b', 'You have used 80% of your weekly AI allowance'],
    ]);
    expect(notices[0]!.body).toBe('Your allowance resets on 30 Nov 2026 at 00:00 UTC.');
    expect(notices[1]!.body).toContain('1 Dec 2026 at 00:00 UTC');
    expect(notices.every((n) => n.destination === 'ai_usage')).toBe(true);
  });
});
