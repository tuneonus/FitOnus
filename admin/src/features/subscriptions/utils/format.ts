import {
  MAX_CUSTOM_DAYS,
  type AiAction,
  type MemberSubscription,
  type SubscriptionStatus,
  type Validity,
} from '../types';

export type ValidityKind = Validity['kind'];

export interface ValidityDraft {
  kind: ValidityKind;
  /** Whole days, for `days`. */
  days: string;
  /** `YYYY-MM-DD`, for `until`: access ends at the end of that UTC day. */
  until: string;
}

export const EMPTY_VALIDITY: ValidityDraft = { kind: 'monthly', days: '30', until: '' };

/** Builds the API `validity`, or returns an error message for the form. */
export function buildValidity(draft: ValidityDraft): Validity | string {
  if (draft.kind === 'monthly' || draft.kind === 'yearly') return { kind: draft.kind };
  if (draft.kind === 'days') {
    const days = Number(draft.days);
    if (!Number.isInteger(days) || days < 1 || days > MAX_CUSTOM_DAYS) {
      return `Days must be a whole number from 1 to ${MAX_CUSTOM_DAYS}.`;
    }
    return { kind: 'days', days };
  }
  const expiresAt = endOfUtcDay(draft.until);
  if (!expiresAt) return 'Choose an expiry date.';
  if (new Date(expiresAt).getTime() <= Date.now()) return 'The expiry date must be in the future.';
  return { kind: 'until', expiresAt };
}

/** `YYYY-MM-DD` → the last millisecond of that UTC day as an ISO string, or null when invalid. */
export function endOfUtcDay(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T23:59:59.999Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** `YYYY-MM-DD` → the start of that UTC day as an ISO string, or null when invalid. */
export function startOfUtcDay(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** Parses "80, 90, 100" into sorted unique integers from 1 to 100, or returns an error message. */
export function parseThresholds(raw: string): number[] | string {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return 'Enter at least one threshold.';
  if (parts.length > 10) return 'Enter at most 10 thresholds.';
  const values = parts.map(Number);
  if (values.some((value) => !Number.isInteger(value) || value < 1 || value > 100)) {
    return 'Thresholds must be whole percentages from 1 to 100.';
  }
  return Array.from(new Set(values)).sort((a, b) => a - b);
}

/** Parses a whole-number field within [min, max], or returns null. */
export function parseWholeNumber(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const value = Number(raw);
  return value >= min && value <= max ? value : null;
}

/**
 * The live subscription an administrator can manage. Admins change only `manual` (complimentary) subscriptions;
 * store subscriptions belong to their provider. A member on the default plan has none.
 */
export function manageableSubscription(view: MemberSubscription) {
  const subscription = view.entitlement.source === 'subscription' ? view.entitlement.subscription : null;
  return subscription && subscription.provider === 'manual' ? subscription : null;
}

export function hasLiveSubscription(view: MemberSubscription): boolean {
  return view.entitlement.source === 'subscription' && view.entitlement.subscription !== null;
}

/** Paise (minor units) → "₹99" or "₹99.50". */
export function formatMoney(amountMinor: number, currency = 'INR'): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

export const formatNumber = (value: number) => new Intl.NumberFormat('en-IN').format(value);

export const formatUsd = (value: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(value);

export const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export const humanize = (value: string) => value.replace(/[_.]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export const FEATURE_LABELS: Record<AiAction, string> = {
  coach_chat: 'AI coach chat',
  voice_meal: 'Voice meal logging',
  meal_photo: 'Meal photo analysis',
  workout_generator: 'Workout generator',
};

export const featureLabel = (feature: string) => FEATURE_LABELS[feature as AiAction] ?? humanize(feature);

export type StatusTone = 'active' | 'pending' | 'disabled' | 'neutral';

export function statusTone(status: SubscriptionStatus): StatusTone {
  if (status === 'active') return 'active';
  if (status === 'in_grace_period' || status === 'on_hold' || status === 'paused') return 'pending';
  if (status === 'revoked') return 'disabled';
  return 'neutral';
}
