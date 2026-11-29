import { AppError } from '../../../shared/errors/app-error.js';

/**
 * Subscription domain: provider-independent types and rules over the migration 0037 schema.
 *
 * Who owns a subscription's lifecycle depends on its provider:
 *   - 'manual' (an administrator): granted, extended, re-planned and revoked through this module.
 *   - 'revenuecat' / 'razorpay': changed only by that provider's events (a later phase). This module still reads
 *     them, so entitlement never depends on which provider sold the plan.
 */

export const SUBSCRIPTION_PROVIDERS = ['manual', 'revenuecat', 'razorpay'] as const;
export type SubscriptionProvider = (typeof SUBSCRIPTION_PROVIDERS)[number];

export const GRANT_TYPES = ['complimentary', 'paid', 'trial'] as const;
export type GrantType = (typeof GRANT_TYPES)[number];

export const BILLING_PERIODS = ['monthly', 'yearly', 'custom'] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];

/** Live statuses: at most one live subscription per member (enforced by a unique index). */
export const LIVE_STATUSES = ['active', 'in_grace_period', 'on_hold', 'paused'] as const;
/** The live statuses that grant access (while `expiresAt` is in the future). */
export const ACCESS_STATUSES = ['active', 'in_grace_period'] as const;
export const TERMINAL_STATUSES = ['expired', 'revoked', 'superseded'] as const;

export type LiveStatus = (typeof LIVE_STATUSES)[number];
export type SubscriptionStatus = LiveStatus | (typeof TERMINAL_STATUSES)[number];

export type SubscriptionEventType =
  | 'granted'
  | 'purchased'
  | 'renewed'
  | 'extended'
  | 'upgraded'
  | 'downgraded'
  | 'cancelled'
  | 'uncancelled'
  | 'grace_period_started'
  | 'on_hold'
  | 'paused'
  | 'resumed'
  | 'billing_issue'
  | 'refunded'
  | 'expired'
  | 'revoked'
  | 'superseded';

export type SubscriptionActorType = 'admin' | 'system' | 'provider' | 'member';

export interface SubscriptionPlan {
  code: string;
  name: string;
  description: string | null;
  tierRank: number;
  isDefault: boolean;
  isActive: boolean;
}

export interface Subscription {
  id: string;
  userId: string;
  planCode: string;
  priceId: string | null;
  billingPeriod: BillingPeriod;
  grantType: GrantType;
  provider: SubscriptionProvider;
  store: string | null;
  providerSubscriptionId: string | null;
  status: SubscriptionStatus;
  startsAt: Date;
  expiresAt: Date;
  autoRenew: boolean;
  cancelledAt: Date | null;
  endedAt: Date | null;
  revokedAt: Date | null;
  revokedBy: string | null;
  revokeReason: string | null;
  grantedBy: string | null;
  grantNote: string | null;
  replacesSubscriptionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SubscriptionEvent {
  id: string;
  subscriptionId: string;
  userId: string;
  eventType: SubscriptionEventType;
  actorType: SubscriptionActorType;
  actorUserId: string | null;
  fromPlanCode: string | null;
  toPlanCode: string | null;
  fromStatus: SubscriptionStatus | null;
  toStatus: SubscriptionStatus | null;
  fromExpiresAt: Date | null;
  toExpiresAt: Date | null;
  reason: string | null;
  occurredAt: Date;
}

export const isLive = (status: SubscriptionStatus): status is LiveStatus =>
  (LIVE_STATUSES as readonly string[]).includes(status);

/** Access is granted only by an access status, inside [startsAt, expiresAt). Independent of provider. */
export const grantsAccess = (subscription: Subscription, now: Date): boolean =>
  (ACCESS_STATUSES as readonly string[]).includes(subscription.status) &&
  subscription.startsAt.getTime() <= now.getTime() &&
  now.getTime() < subscription.expiresAt.getTime();

/** A live subscription whose validity has run out; it only awaits being recorded as expired. */
export const hasElapsed = (subscription: Subscription, now: Date): boolean =>
  isLive(subscription.status) && subscription.expiresAt.getTime() <= now.getTime();

/** Only administrator-granted subscriptions are changed by administrators; providers own the rest. */
export const isAdminManaged = (subscription: Subscription): boolean => subscription.provider === 'manual';

// ---------------------------------------------------------------------------------------------------------------
// Validity
// ---------------------------------------------------------------------------------------------------------------

/** How long a grant or an extension lasts. Calendar arithmetic is in UTC. */
export type Validity =
  | { kind: 'monthly' }
  | { kind: 'yearly' }
  | { kind: 'days'; days: number }
  | { kind: 'until'; expiresAt: Date };

export const MAX_CUSTOM_DAYS = 3660;
/** No grant or extension may end more than this far ahead: guards against a mistyped year. */
export const MAX_VALIDITY_YEARS = 10;

const validationError = (message: string, details?: unknown): AppError =>
  new AppError('validation', 'VALIDATION_FAILED', message, details);

/** Adds calendar months in UTC, clamping to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addUtcMonths(from: Date, months: number): Date {
  const year = from.getUTCFullYear();
  const month = from.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(from.getUTCDate(), lastDay),
      from.getUTCHours(),
      from.getUTCMinutes(),
      from.getUTCSeconds(),
      from.getUTCMilliseconds(),
    ),
  );
}

/**
 * The end of a validity window that starts at `from`. `now` bounds the result: it must be in the future and no
 * more than MAX_VALIDITY_YEARS ahead.
 */
export function endOfValidity(from: Date, validity: Validity, now: Date): Date {
  let end: Date;
  switch (validity.kind) {
    case 'monthly':
      end = addUtcMonths(from, 1);
      break;
    case 'yearly':
      end = addUtcMonths(from, 12);
      break;
    case 'days':
      if (!Number.isInteger(validity.days) || validity.days < 1 || validity.days > MAX_CUSTOM_DAYS) {
        throw validationError(`Custom validity must be a whole number of days between 1 and ${MAX_CUSTOM_DAYS}.`, {
          field: 'days',
        });
      }
      end = new Date(from.getTime() + validity.days * 86_400_000);
      break;
    case 'until':
      if (!(validity.expiresAt instanceof Date) || Number.isNaN(validity.expiresAt.getTime())) {
        throw validationError('Expiry date is invalid.', { field: 'expiresAt' });
      }
      end = validity.expiresAt;
      break;
  }
  if (end.getTime() <= Math.max(from.getTime(), now.getTime())) {
    throw validationError('The new expiry must be later than the current one and in the future.', {
      field: 'expiresAt',
    });
  }
  if (end.getTime() > addUtcMonths(now, MAX_VALIDITY_YEARS * 12).getTime()) {
    throw validationError(`Validity cannot end more than ${MAX_VALIDITY_YEARS} years from now.`, {
      field: 'expiresAt',
    });
  }
  return end;
}

/** Monthly and yearly grants keep their period label; anything else is custom validity. */
export const billingPeriodFor = (validity: Validity): BillingPeriod =>
  validity.kind === 'monthly' || validity.kind === 'yearly' ? validity.kind : 'custom';

// ---------------------------------------------------------------------------------------------------------------
// Plan rules
// ---------------------------------------------------------------------------------------------------------------

export type PlanChangeDirection = 'upgrade' | 'downgrade';

/** Upgrade/downgrade is decided by tier rank, never by price or name. */
export function classifyPlanChange(from: SubscriptionPlan, to: SubscriptionPlan): PlanChangeDirection | 'same' {
  if (from.tierRank === to.tierRank) return 'same';
  return to.tierRank > from.tierRank ? 'upgrade' : 'downgrade';
}

/**
 * A plan a subscription may be created on: it exists, is on sale, and is not the default plan (members without a
 * subscription are already on the default plan; ending a subscription is a revocation, not a "downgrade to free").
 */
export function assertSubscribablePlan(plan: SubscriptionPlan | undefined, code: string): SubscriptionPlan {
  if (!plan) throw new AppError('not_found', 'NOT_FOUND', `Plan "${code}" does not exist.`, { planCode: code });
  if (!plan.isActive) {
    throw new AppError('unprocessable', 'INVALID_STATE_TRANSITION', `Plan "${code}" is not available.`, {
      planCode: code,
    });
  }
  if (plan.isDefault) {
    throw new AppError(
      'unprocessable',
      'INVALID_STATE_TRANSITION',
      `"${plan.name}" is the default plan. Revoke the subscription instead of moving a member to it.`,
      { planCode: code },
    );
  }
  return plan;
}

export const MAX_NOTE_LENGTH = 500;

/** Trims a free-text note or reason; empty becomes null unless required. */
export function normaliseNote(value: string | undefined | null, field: string, required = false): string | null {
  const trimmed = (value ?? '').trim();
  if (trimmed.length === 0) {
    if (required) throw validationError(`A ${field} is required.`, { field });
    return null;
  }
  if (trimmed.length > MAX_NOTE_LENGTH) {
    throw validationError(`The ${field} must be at most ${MAX_NOTE_LENGTH} characters.`, { field });
  }
  return trimmed;
}
