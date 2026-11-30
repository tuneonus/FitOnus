import { AI_FEATURE_LABELS } from '../constants';
import type {
  AllowanceWindow,
  BillingPeriod,
  BillingRecord,
  FeatureUsage,
  MemberSubscription,
  SubscriptionPlan,
} from '../types/subscription';

// --- money ---------------------------------------------------------------------------------------

/** Indian digit grouping (1,999 · 12,34,567) without relying on the runtime's Intl data. */
function groupIndian(whole: number): string {
  const digits = String(Math.trunc(Math.abs(whole)));
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

/** Paise to a rupee label: 199900 → "₹1,999", 9950 → "₹99.50". */
export function formatInr(amountMinor: number): string {
  const rupees = Math.floor(amountMinor / 100);
  const paise = Math.abs(amountMinor % 100);
  return `₹${groupIndian(rupees)}${paise ? `.${String(paise).padStart(2, '0')}` : ''}`;
}

export function priceFor(plan: SubscriptionPlan, period: BillingPeriod): number | null {
  return plan.prices.find((p) => p.billingPeriod === period)?.amountMinor ?? null;
}

/** Whole-rupee monthly equivalent of a yearly price (999 → 83). */
export function monthlyEquivalentMinor(yearlyMinor: number): number {
  return Math.round(yearlyMinor / 12 / 100) * 100;
}

/** Percent saved by paying yearly instead of 12 monthly payments, or null when either price is missing. */
export function yearlySavingPercent(plan: SubscriptionPlan): number | null {
  const monthly = priceFor(plan, 'monthly');
  const yearly = priceFor(plan, 'yearly');
  if (!monthly || yearly == null) return null;
  const pct = Math.round((1 - yearly / (monthly * 12)) * 100);
  return pct > 0 ? pct : null;
}

/** The headline saving for the Yearly toggle: the largest across paid plans. */
export function bestYearlySaving(plans: SubscriptionPlan[]): number | null {
  const all = plans.map(yearlySavingPercent).filter((n): n is number => n != null);
  return all.length ? Math.max(...all) : null;
}

// --- allowance -----------------------------------------------------------------------------------

/** Whole percent of the window used (floored, so 79.9% never reads as a warning), or null with no limit set. */
export function usagePercent(w: Pick<AllowanceWindow, 'unitLimit' | 'unitsUsed'>): number | null {
  if (w.unitLimit == null) return null;
  if (w.unitLimit <= 0) return 100;
  return Math.min(100, Math.floor((Math.max(0, w.unitsUsed) * 100) / w.unitLimit));
}

export type WarningLevel = number;

/** The highest configured threshold reached; no local threshold defaults. */
export function warningLevel(percent: number | null, thresholds: readonly number[] = []): WarningLevel | null {
  if (percent == null) return null;
  let level: WarningLevel | null = null;
  for (const t of thresholds) if (Number.isInteger(t) && t > 0 && t <= 100 && percent >= t) level = Math.max(level ?? 0, t);
  return level;
}

/** The server's `exhausted` verdict when present (it is what AI_ALLOWANCE_EXCEEDED enforces), else used ≥ limit. */
export function isExhausted(w: Pick<AllowanceWindow, 'unitLimit' | 'unitsUsed' | 'exhausted'>): boolean {
  if (typeof w.exhausted === 'boolean') return w.exhausted;
  return w.unitLimit != null && w.unitsUsed >= w.unitLimit;
}

export function remainingUnits(w: Pick<AllowanceWindow, 'unitLimit' | 'unitsUsed' | 'unitsRemaining'>): number | null {
  if (w.unitsRemaining != null) return Math.max(0, w.unitsRemaining);
  if (w.unitLimit == null) return null;
  return Math.max(0, w.unitLimit - w.unitsUsed);
}

/**
 * Both windows are enforced at once and AI is blocked when either is exhausted, so the window that matters to the
 * member is an exhausted one, else the one closest to its limit, else the first.
 */
export function bindingWindow(windows: AllowanceWindow[]): AllowanceWindow | null {
  if (!windows.length) return null;
  const exhausted = windows.find(isExhausted);
  if (exhausted) return exhausted;
  return [...windows].sort((a, b) => (usagePercent(b) ?? -1) - (usagePercent(a) ?? -1))[0] ?? null;
}

export const periodNoun = (p: AllowanceWindow['period']) => (p === 'daily' ? 'day' : p === 'weekly' ? 'week' : 'month');
export const periodLabel = (p: AllowanceWindow['period']) => (p === 'daily' ? 'Daily' : p === 'weekly' ? 'Weekly' : 'Monthly');

export const formatUnits = (n: number) => `${n.toLocaleString('en-IN')} ${n === 1 ? 'unit' : 'units'}`;

export function featureLabel(f: FeatureUsage): string {
  return f.label?.trim() || AI_FEATURE_LABELS[f.feature] || f.feature.replace(/_/g, ' ');
}

// --- reset time ----------------------------------------------------------------------------------

/** "2d 14h", "3h 20m", "38 min" until the reset, or null once it has passed. */
export function formatCountdown(resetsAt: string, now: number = Date.now()): string | null {
  const ms = Date.parse(resetsAt) - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const mins = Math.ceil(ms / 60_000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const rest = mins % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${rest}m`;
  return `${rest} min`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short local date of a reset: "1 Dec". */
export function formatResetDate(resetsAt: string): string {
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** Complete reset timestamp in the device's local timezone, including its UTC offset. */
export function formatResetTimestamp(resetsAt: string): string {
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return '—';
  const offset = -d.getTimezoneOffset();
  const zone = `${offset < 0 ? '−' : '+'}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')}:${String(Math.abs(offset) % 60).padStart(2, '0')}`;
  return `${formatResetDate(resetsAt)} ${d.getFullYear()}, ${clockTime(d)} (UTC${zone})`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function clockTime(d: Date): string {
  const h = d.getHours();
  const m = d.getMinutes();
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * When a limit resets, in local time, the way a short status line reads it: "5:30 AM" within a day, "Mon 5:30 AM"
 * within a week, else "1 Dec".
 */
export function formatResetWhen(resetsAt: string, now: number = Date.now()): string {
  const d = new Date(resetsAt);
  const ms = d.getTime() - now;
  if (Number.isNaN(ms)) return '—';
  if (ms < 86_400_000) return clockTime(d);
  if (ms < 6 * 86_400_000) return `${WEEKDAYS[d.getDay()]} ${clockTime(d)}`;
  return formatResetDate(resetsAt);
}

/** "just now", "5 min ago", "2 hr ago" for when usage was last read; null without a time. */
export function formatUpdatedAgo(at: number, now: number = Date.now()): string | null {
  if (!at) return null;
  const mins = Math.floor((now - at) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  return `${Math.floor(mins / 60)} hr ago`;
}

/** Warning copy at configured thresholds, with an exhaustion state independent of optional warnings. */
export function warningCopy(w: AllowanceWindow, now: number = Date.now()): { level: WarningLevel; title: string; body: string } | null {
  const pct = usagePercent(w);
  const level = isExhausted(w) ? 100 : warningLevel(pct, w.warningThresholds);
  if (level == null || pct == null) return null;
  const countdown = formatCountdown(w.resetsAt, now);
  const resets = countdown ? `Resets in ${countdown}.` : 'Resetting now.';
  if (level === 100) {
    return {
      level,
      title: `Your ${w.period} AI allowance is used up`,
      body: `AI features are paused until ${formatResetTimestamp(w.resetsAt)}. Tracking and logging remain available.`,
    };
  }
  return { level, title: `You've used ${pct}% of your ${w.period} AI allowance`, body: resets };
}

// --- subscription status -------------------------------------------------------------------------

type LiveSubscription = NonNullable<MemberSubscription['subscription']>;
export type StatusTone = 'good' | 'warn' | 'neutral';

/** Days until the subscription ends (0 on the last day), or null when it has already ended. */
export function daysLeft(expiresAt: string, now: number = Date.now()): number | null {
  const ms = Date.parse(expiresAt) - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.floor(ms / 86_400_000);
}

/**
 * Whether the member's access has ended. The server reports a live row past its expiry as `accessState: 'elapsed'`
 * before the sweep records it; the local clock also ends access at expires_at while a screen stays open.
 */
export function hasEnded(sub: LiveSubscription, now: number = Date.now()): boolean {
  return sub.status === 'expired' || sub.accessState === 'elapsed' || daysLeft(sub.expiresAt, now) == null;
}

/** A subscription whose start is still ahead (`accessState: 'not_started'`). */
export function notStarted(sub: LiveSubscription, now: number = Date.now()): boolean {
  return Date.parse(sub.startsAt) > now;
}

/** Only active and grace-period subscriptions grant access, and only between their start and expiry. */
export function grantsAccess(sub: LiveSubscription, now: number = Date.now()): boolean {
  return (sub.status === 'active' || sub.status === 'in_grace_period') && !hasEnded(sub, now) && !notStarted(sub, now);
}

/** Status pill and detail line for a subscription. */
export function subscriptionStatus(sub: LiveSubscription, now: number = Date.now()): { label: string; tone: StatusTone; detail: string } {
  const until = formatResetDate(sub.expiresAt);
  if (hasEnded(sub, now)) return { label: 'Expired', tone: 'warn', detail: `Ended ${until}` };
  if (sub.status === 'on_hold') return { label: 'On hold', tone: 'warn', detail: 'Access is on hold' };
  if (sub.status === 'paused') return { label: 'Paused', tone: 'neutral', detail: 'Access is paused' };
  if (notStarted(sub, now)) return { label: 'Scheduled', tone: 'neutral', detail: `Starts ${formatResetDate(sub.startsAt)}` };
  if (sub.status === 'in_grace_period') return { label: 'Grace period', tone: 'warn', detail: `Access until ${until}` };
  const left = daysLeft(sub.expiresAt, now);
  if (left != null && left <= 7) {
    return { label: 'Expires soon', tone: 'warn', detail: left === 0 ? 'Ends today' : `Ends in ${left} ${left === 1 ? 'day' : 'days'}` };
  }
  if (sub.grantType === 'complimentary') return { label: 'Complimentary', tone: 'good', detail: `Active until ${until}` };
  return { label: 'Active', tone: 'good', detail: sub.autoRenew ? `Renews ${until}` : `Active until ${until}` };
}

export const billingPeriodLabel = (p: LiveSubscription['billingPeriod'] | null | undefined) =>
  p === 'monthly' ? 'Monthly' : p === 'yearly' ? 'Yearly' : p === 'custom' ? 'Custom period' : '—';

export const providerLabel = (p: LiveSubscription['provider']) =>
  p === 'manual' ? 'Granted by the FitOnus team' : p === 'revenuecat' ? 'App store' : 'Razorpay';

// --- billing records -----------------------------------------------------------------------------

export function billingRecordTitle(r: BillingRecord): string {
  const plan = r.planName ?? (r.planCode ? r.planCode.charAt(0).toUpperCase() + r.planCode.slice(1) : 'FitOnus');
  const period = r.billingPeriod && r.billingPeriod !== 'custom' ? ` · ${billingPeriodLabel(r.billingPeriod)}` : '';
  if (r.recordType === 'complimentary') return `${plan} · Complimentary`;
  if (r.recordType === 'refund') return `${plan} · Refund`;
  if (r.recordType === 'adjustment') return `${plan} · Adjustment`;
  return `${plan}${period}`;
}

export function billingStatusPill(r: BillingRecord): { text: string; tone: StatusTone } {
  if (r.recordType === 'complimentary') return { text: 'Complimentary', tone: 'good' };
  switch (r.status) {
    case 'succeeded':
      return { text: r.recordType === 'refund' ? 'Refunded' : 'Paid', tone: r.recordType === 'refund' ? 'neutral' : 'good' };
    case 'pending':
      return { text: 'Pending', tone: 'neutral' };
    case 'failed':
      return { text: 'Failed', tone: 'warn' };
    case 'refunded':
      return { text: 'Refunded', tone: 'neutral' };
    case 'partially_refunded':
      return { text: 'Part refunded', tone: 'neutral' };
    default:
      return { text: 'Void', tone: 'neutral' };
  }
}

/** Amount label in the record's currency; non-INR records show the ISO code instead of guessing a symbol. */
export function billingAmount(r: BillingRecord): string {
  if (r.currency === 'INR') return `${r.recordType === 'refund' ? '−' : ''}${formatInr(r.amountMinor)}`;
  return `${r.currency} ${(r.amountMinor / 100).toFixed(2)}`;
}

/** Full local date: "27 Nov 2026". */
export function formatFullDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
