/**
 * Subscription AI allowance rules (Monetization M03). Pure: no I/O, no clock.
 *
 * - Allowances are weighted units shared by all AI features, per plan, over UTC windows: weekly = Monday 00:00
 *   UTC to the next Monday, monthly = the 1st 00:00 UTC to the next 1st. A plan may have both; both are enforced.
 *   Yearly subscriptions use the monthly window, so they reset every month.
 * - The same boundaries are implemented in SQL by ai_allowance_period_start() (migration 0037).
 * - No limit is built in: a plan without a policy has no window and only the daily abuse limits apply.
 */

export type AllowancePeriod = 'weekly' | 'monthly';
export const ALLOWANCE_PERIODS: readonly AllowancePeriod[] = ['weekly', 'monthly'];

export interface AllowancePolicy {
  planCode: string;
  period: AllowancePeriod;
  unitLimit: number;
  warningThresholds: readonly number[];
}

export interface AllowanceAdjustment {
  id: string;
  adjustmentType: 'bonus' | 'override';
  period: AllowancePeriod;
  unitAmount: number;
  startsAt: Date;
  endsAt: Date | null;
  createdAt: Date;
}

export interface AllowanceWindow {
  period: AllowancePeriod;
  /** First UTC day of the window (YYYY-MM-DD). */
  periodStart: string;
  /** First UTC day after the window (YYYY-MM-DD): the reset. */
  periodEnd: string;
  unitLimit: number;
  warningThresholds: readonly number[];
}

/** Applied when a policy has no thresholds stored (the column defaults to the same values). */
export const DEFAULT_WARNING_THRESHOLDS: readonly number[] = [80, 90, 100];

const DAY_MS = 86_400_000;
const isoDay = (instant: Date): string => instant.toISOString().slice(0, 10);

/** The UTC window [start, end) of `period` that contains `now`. */
export function utcPeriodBounds(period: AllowancePeriod, now: Date): { start: Date; end: Date } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  if (period === 'monthly') {
    return { start: new Date(Date.UTC(year, month, 1)), end: new Date(Date.UTC(year, month + 1, 1)) };
  }
  const daysSinceMonday = (now.getUTCDay() + 6) % 7;
  const start = new Date(Date.UTC(year, month, now.getUTCDate() - daysSinceMonday));
  return { start, end: new Date(start.getTime() + 7 * DAY_MS) };
}

const inForce = (adjustment: AllowanceAdjustment, now: Date): boolean =>
  adjustment.startsAt.getTime() <= now.getTime() &&
  (adjustment.endsAt === null || now.getTime() < adjustment.endsAt.getTime());

const overlaps = (adjustment: AllowanceAdjustment, start: Date, end: Date): boolean =>
  adjustment.startsAt.getTime() < end.getTime() &&
  (adjustment.endsAt === null || adjustment.endsAt.getTime() > start.getTime());

/**
 * The windows to enforce now. For each period:
 *   limit = (the most recently created override in force) ?? (the plan's policy limit)
 *         + every bonus whose [startsAt, endsAt) overlaps the window.
 * A period with neither a policy nor an override in force has no window. `adjustments` must exclude revoked ones.
 */
export function resolveAllowanceWindows(input: {
  policies: readonly AllowancePolicy[];
  adjustments: readonly AllowanceAdjustment[];
  now: Date;
}): AllowanceWindow[] {
  const { policies, adjustments, now } = input;
  const windows: AllowanceWindow[] = [];

  for (const period of ALLOWANCE_PERIODS) {
    const policy = policies.find((p) => p.period === period);
    const forPeriod = adjustments.filter((a) => a.period === period);
    const override = forPeriod
      .filter((a) => a.adjustmentType === 'override' && inForce(a, now))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (!policy && !override) continue;

    const { start, end } = utcPeriodBounds(period, now);
    const bonus = forPeriod
      .filter((a) => a.adjustmentType === 'bonus' && overlaps(a, start, end))
      .reduce((sum, a) => sum + a.unitAmount, 0);
    const base = override ? override.unitAmount : policy!.unitLimit;

    windows.push({
      period,
      periodStart: isoDay(start),
      periodEnd: isoDay(end),
      unitLimit: base + bonus,
      warningThresholds:
        policy && policy.warningThresholds.length > 0 ? policy.warningThresholds : DEFAULT_WARNING_THRESHOLDS,
    });
  }
  return windows;
}
