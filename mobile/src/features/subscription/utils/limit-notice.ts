import type { AllowancePeriod, AllowanceWindow, SubscriptionPlan } from '../types/subscription';
import { bindingWindow, formatResetWhen, usagePercent, warningLevel } from './subscription-format';

/** What a limit prompt may offer: renewing an ended subscription, an upgrade that raises the limit, or nothing. */
export type LimitAction = 'renew' | 'upgrade' | null;

/**
 * Renew when the subscription has ended. Otherwise Upgrade only when a higher plan lifts the limit in question: it
 * has no limit for that window, or a larger one. A higher plan whose allowances are unknown (the offline price
 * catalogue) counts as lifting it. With no window (`period` null) any higher plan qualifies.
 */
export function limitAction({
  ended,
  plans,
  currentTierRank,
  period,
  unitLimit,
}: {
  ended: boolean;
  plans: SubscriptionPlan[];
  currentTierRank: number;
  period: AllowancePeriod | null;
  unitLimit: number | null;
}): LimitAction {
  if (ended) return 'renew';
  const lifts = plans.some((p) => {
    if (p.tierRank <= currentTierRank) return false;
    if (!period || !p.allowances) return true;
    const a = p.allowances.find((x) => x.period === period);
    return !a || a.unitLimit == null || unitLimit == null || a.unitLimit > unitLimit;
  });
  return lifts ? 'upgrade' : null;
}

/**
 * The one-line limit notice above the Coach composer, in the order that matters to the member: an allowance that
 * has run out, then the daily fair-use limit, then an allowance at 80% or more. Only the 80% warning can be
 * dismissed; 90% and above stay until the window resets.
 */
export type LimitNotice = {
  tone: 'error' | 'warning';
  text: string;
  /** Renew or Upgrade link; never for the daily limit, which is the same on every plan. */
  action: LimitAction;
  /** Set only for a dismissible notice: dismissing hides this window at this level until it resets. */
  dismissKey: string | null;
};

const label = (p: AllowancePeriod | null) => (p === 'daily' ? 'Daily' : p === 'weekly' ? 'Weekly' : p === 'monthly' ? 'Monthly' : 'AI');

export function coachLimitNotice({
  blocked,
  period,
  resetsAt,
  dailyResetsAt,
  windows,
  actionFor,
  now,
}: {
  blocked: boolean;
  period: AllowancePeriod | null;
  resetsAt: string | null;
  dailyResetsAt: string | null;
  windows: AllowanceWindow[];
  /** The prompt for a window's limit (see limitAction). */
  actionFor: (period: AllowancePeriod | null, unitLimit: number | null) => LimitAction;
  now: number;
}): LimitNotice | null {
  if (blocked) {
    const when = resetsAt ? ` · resets ${formatResetWhen(resetsAt, now)}` : '';
    const limit = windows.find((x) => x.period === period)?.unitLimit ?? null;
    return { tone: 'error', text: `${label(period)} limit reached${when}`, action: actionFor(period, limit), dismissKey: null };
  }
  if (dailyResetsAt) {
    return {
      tone: 'error',
      text: `Daily coach limit reached · resets ${formatResetWhen(dailyResetsAt, now)}`,
      action: null,
      dismissKey: null,
    };
  }
  const w = bindingWindow(windows.filter((x) => Date.parse(x.resetsAt) > now));
  const pct = w ? usagePercent(w) : null;
  const level = warningLevel(pct, w?.warningThresholds);
  if (!w || pct == null || level == null) return null;
  const when = formatResetWhen(w.resetsAt, now);
  const action = actionFor(w.period, w.unitLimit);
  if (level === 100) {
    return { tone: 'error', text: `${label(w.period)} limit reached · resets ${when}`, action, dismissKey: null };
  }
  return {
    tone: 'warning',
    text: `You've used ${pct}% of your ${w.period} limit · resets ${when}`,
    action,
    dismissKey: level < 100 && level === Math.min(...(w.warningThresholds ?? [])) ? `${w.period}:${w.resetsAt}:${level}` : null,
  };
}
