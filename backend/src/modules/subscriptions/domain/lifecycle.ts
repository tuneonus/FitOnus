/**
 * Subscription lifecycle rules (Monetization M07-A): member upgrade access requests and the notices sent to members.
 * Pure: no I/O, no clock.
 */
import { AppError } from '../../../shared/errors/app-error.js';
import { utcPeriodBounds, type AllowancePeriod } from './allowance.js';
import type { SubscriptionPlan } from './subscription.js';

// ---------------------------------------------------------------------------------------------- access requests

export const ACCESS_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type AccessRequestStatus = (typeof ACCESS_REQUEST_STATUSES)[number];

export interface AccessRequest {
  id: string;
  userId: string;
  requestedPlanCode: string;
  currentPlanCode: string;
  message: string | null;
  status: AccessRequestStatus;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  subscriptionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The plan a member may ask for: active, not the default plan, and above the plan they have now. Throws otherwise.
 * `current` is the plan their entitlement resolves to at request time.
 */
export function assertRequestablePlan(
  target: SubscriptionPlan | undefined,
  code: string,
  current: SubscriptionPlan,
): SubscriptionPlan {
  if (!target || !target.isActive || target.isDefault) {
    throw new AppError('unprocessable', 'INVALID_STATE_TRANSITION', `Plan "${code}" cannot be requested.`, {
      reason: 'plan_not_requestable',
      planCode: code,
    });
  }
  if (target.tierRank <= current.tierRank) {
    throw new AppError('conflict', 'CONFLICT', `You already have ${current.name}; request a higher plan.`, {
      reason: 'not_an_upgrade',
      currentPlanCode: current.code,
      planCode: target.code,
    });
  }
  return target;
}

// ---------------------------------------------------------------------------------------------- notices

/** Where a notice's tap leads (keys of the notification destination allow-list). */
export type LifecycleNoticeDestination = 'subscription' | 'ai_usage';

export interface LifecycleNotice {
  userId: string;
  title: string;
  body: string;
  destination: LifecycleNoticeDestination;
}

/** A live subscription gets one "ends soon" notice when it is this close to its expiry. */
export const EXPIRY_REMINDER_LEAD_MS = 3 * 86_400_000;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "5 Dec 2026" in UTC. Notices carry no locale, so dates are unambiguous and labelled UTC where a time matters. */
export const utcDateLabel = (instant: Date): string =>
  `${instant.getUTCDate()} ${MONTHS[instant.getUTCMonth()]} ${instant.getUTCFullYear()}`;

export function expiringSoonNotice(input: {
  userId: string;
  plan: Pick<SubscriptionPlan, 'name'>;
  defaultPlan: Pick<SubscriptionPlan, 'name'>;
  expiresAt: Date;
  now: Date;
}): LifecycleNotice {
  const days = Math.max(1, Math.ceil((input.expiresAt.getTime() - input.now.getTime()) / 86_400_000));
  return {
    userId: input.userId,
    title: `Your ${input.plan.name} plan ends soon`,
    body:
      `Your ${input.plan.name} access ends on ${utcDateLabel(input.expiresAt)} (UTC), in ${days} ` +
      `${days === 1 ? 'day' : 'days'}. After that you will be on the ${input.defaultPlan.name} plan.`,
    destination: 'subscription',
  };
}

export function expiredNotice(input: {
  userId: string;
  plan: Pick<SubscriptionPlan, 'name'>;
  defaultPlan: Pick<SubscriptionPlan, 'name'>;
}): LifecycleNotice {
  return {
    userId: input.userId,
    title: `Your ${input.plan.name} plan has ended`,
    body: `You are now on the ${input.defaultPlan.name} plan. You can request an upgrade from the app.`,
    destination: 'subscription',
  };
}

export function accessRequestApprovedNotice(input: {
  userId: string;
  plan: Pick<SubscriptionPlan, 'name'>;
  expiresAt: Date;
}): LifecycleNotice {
  return {
    userId: input.userId,
    title: `Your ${input.plan.name} request was approved`,
    body: `${input.plan.name} is active until ${utcDateLabel(input.expiresAt)} (UTC).`,
    destination: 'subscription',
  };
}

export function accessRequestRejectedNotice(input: {
  userId: string;
  plan: Pick<SubscriptionPlan, 'name'>;
}): LifecycleNotice {
  // The reason is not put in the push: it may show on a lock screen. The app shows it with the request.
  return {
    userId: input.userId,
    title: `Your ${input.plan.name} request was declined`,
    body: 'Open your subscription screen in the app to see the details.',
    destination: 'subscription',
  };
}

export interface RecordedThresholdCrossing {
  userId: string;
  period: AllowancePeriod;
  /** YYYY-MM-DD. */
  periodStart: string;
  /** The plan whose limit was crossed. */
  planCode: string;
  threshold: number;
}

/**
 * Turns recorded threshold crossings into notices: one per member and window, for the highest threshold reached
 * (a single expensive request can cross 80 and 90 at once; the member gets one message). Crossings of a window that
 * has already reset are dropped: the warning would be stale. Every input crossing is handled either way.
 */
export function usageWarningNotices(crossings: readonly RecordedThresholdCrossing[], now: Date): LifecycleNotice[] {
  const highest = new Map<string, RecordedThresholdCrossing>();
  for (const crossing of crossings) {
    const key = `${crossing.userId}|${crossing.period}|${crossing.periodStart}`;
    const seen = highest.get(key);
    if (!seen || crossing.threshold > seen.threshold) highest.set(key, crossing);
  }

  const notices: LifecycleNotice[] = [];
  for (const crossing of highest.values()) {
    const { start, end } = utcPeriodBounds(crossing.period, now);
    if (start.toISOString().slice(0, 10) !== crossing.periodStart) continue;
    const label = crossing.period === 'weekly' ? 'weekly' : 'monthly';
    const resets = `${utcDateLabel(end)} at 00:00 UTC`;
    notices.push(
      crossing.threshold >= 100
        ? {
            userId: crossing.userId,
            title: `You have used all of your ${label} AI allowance`,
            body: `AI features that use the allowance are paused until it resets on ${resets}.`,
            destination: 'ai_usage',
          }
        : {
            userId: crossing.userId,
            title: `You have used ${crossing.threshold}% of your ${label} AI allowance`,
            body: `Your allowance resets on ${resets}.`,
            destination: 'ai_usage',
          },
    );
  }
  return notices;
}
