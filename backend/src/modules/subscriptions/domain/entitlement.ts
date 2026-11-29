import { AppError } from '../../../shared/errors/app-error.js';
import { grantsAccess, type Subscription, type SubscriptionPlan } from './subscription.js';

/** What a member is entitled to right now. Provider-independent: a manual grant and a store purchase look alike. */
export interface Entitlement {
  userId: string;
  /** The plan whose features and allowance apply now. */
  plan: SubscriptionPlan;
  /** 'subscription' when a live subscription grants `plan`; 'default' when the member is on the default plan. */
  source: 'subscription' | 'default';
  /**
   * The member's live subscription, if any, even when it grants no access (on hold, paused, not started, or elapsed
   * and awaiting the expiry sweep), so callers can explain why.
   */
  subscription: Subscription | null;
  /** When the current access ends; null on the default plan. */
  accessExpiresAt: Date | null;
}

export function defaultPlanOf(plans: readonly SubscriptionPlan[]): SubscriptionPlan {
  const plan = plans.find((p) => p.isDefault);
  if (!plan) throw new AppError('internal', 'INTERNAL_ERROR', 'No default subscription plan is configured.');
  return plan;
}

/**
 * Resolves the effective plan. Expiry is decided here by comparing `expiresAt` with `now`, so access never depends
 * on the expiry sweep having run.
 */
export function resolveEntitlement(input: {
  userId: string;
  plans: readonly SubscriptionPlan[];
  liveSubscription: Subscription | null;
  now: Date;
}): Entitlement {
  const { userId, plans, liveSubscription, now } = input;
  const fallback = defaultPlanOf(plans);

  if (liveSubscription && grantsAccess(liveSubscription, now)) {
    const plan = plans.find((p) => p.code === liveSubscription.planCode);
    // A plan that stops being sold keeps serving the members already on it.
    if (plan) {
      return {
        userId,
        plan,
        source: 'subscription',
        subscription: liveSubscription,
        accessExpiresAt: liveSubscription.expiresAt,
      };
    }
  }

  return { userId, plan: fallback, source: 'default', subscription: liveSubscription, accessExpiresAt: null };
}
