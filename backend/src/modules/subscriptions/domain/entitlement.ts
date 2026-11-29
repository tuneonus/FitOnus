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
   * The subscription that grants `plan`. On the default plan: the member's most relevant live subscription, if any,
   * even though it grants no access (on hold, paused, not started, or elapsed and awaiting the expiry sweep), so
   * callers can explain why.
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
 * Orders two access-granting candidates: higher tier first; on the same tier a store subscription before a
 * complimentary grant (it is the one the member pays for and manages, and the grant still backs it if it lapses);
 * then the later expiry.
 */
function better(
  a: { sub: Subscription; plan: SubscriptionPlan },
  b: { sub: Subscription; plan: SubscriptionPlan },
) {
  if (a.plan.tierRank !== b.plan.tierRank) return a.plan.tierRank > b.plan.tierRank;
  const aPaid = a.sub.provider !== 'manual';
  const bPaid = b.sub.provider !== 'manual';
  if (aPaid !== bPaid) return aPaid;
  return a.sub.expiresAt.getTime() > b.sub.expiresAt.getTime();
}

/**
 * Resolves the effective plan from every live subscription of the member. A member may hold a complimentary grant
 * and store subscriptions at the same time (migration 0040); the best plan among those that grant access wins, so
 * no valid entitlement is lost while another one exists. Expiry is decided here by comparing `expiresAt` with `now`,
 * so access never depends on the expiry sweep having run.
 */
export function resolveEntitlement(input: {
  userId: string;
  plans: readonly SubscriptionPlan[];
  liveSubscriptions: readonly Subscription[];
  now: Date;
}): Entitlement {
  const { userId, plans, liveSubscriptions, now } = input;
  const fallback = defaultPlanOf(plans);

  let best: { sub: Subscription; plan: SubscriptionPlan } | null = null;
  for (const sub of liveSubscriptions) {
    if (!grantsAccess(sub, now)) continue;
    // A plan that stops being sold keeps serving the members already on it; an unknown code grants nothing.
    const plan = plans.find((p) => p.code === sub.planCode);
    if (!plan) continue;
    const candidate = { sub, plan };
    if (!best || better(candidate, best)) best = candidate;
  }
  if (best) {
    return {
      userId,
      plan: best.plan,
      source: 'subscription',
      subscription: best.sub,
      accessExpiresAt: best.sub.expiresAt,
    };
  }

  // Nothing grants access. Explain with the newest live row, preferring a store subscription (on hold, paused or
  // awaiting renewal) because that is the one the member can act on.
  const explain = [...liveSubscriptions].sort(
    (a, b) =>
      Number(b.provider !== 'manual') - Number(a.provider !== 'manual') ||
      b.createdAt.getTime() - a.createdAt.getTime(),
  )[0];
  return { userId, plan: fallback, source: 'default', subscription: explain ?? null, accessExpiresAt: null };
}
