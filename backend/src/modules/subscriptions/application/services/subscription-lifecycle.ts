import { resolveEntitlement } from '../../domain/entitlement.js';
import { hasElapsed, type Subscription, type SubscriptionPlan } from '../../domain/subscription.js';
import type { SubscriptionRepository } from '../ports.js';

/**
 * Records the expiry of a live subscription whose validity has run out. Returns true when this call expired it,
 * false when it had not elapsed or another transaction already changed it. Must run inside a unit of work.
 */
export async function expireIfElapsed(
  repo: SubscriptionRepository,
  subscription: Subscription,
  now: Date,
): Promise<boolean> {
  if (!hasElapsed(subscription, now)) return false;
  const expired = await repo.updateSubscription(subscription.id, subscription.status, {
    status: 'expired',
    endedAt: subscription.expiresAt,
  });
  if (!expired) return false;
  await repo.appendEvent({
    subscriptionId: subscription.id,
    userId: subscription.userId,
    eventType: 'expired',
    actorType: 'system',
    actorUserId: null,
    fromPlanCode: subscription.planCode,
    fromStatus: subscription.status,
    toStatus: 'expired',
    fromExpiresAt: subscription.expiresAt,
    occurredAt: subscription.expiresAt,
  });
  return true;
}

/**
 * Locks the member and returns their live complimentary (administrator-managed) subscription, first recording the
 * expiry of one that has elapsed (in which case the member has none). Store subscriptions the member may also hold
 * are not returned: only their provider changes them. Must run inside a unit of work.
 */
export async function lockLiveSubscription(
  repo: SubscriptionRepository,
  userId: string,
  now: Date,
): Promise<Subscription | null> {
  await repo.lockMember(userId);
  const live = await repo.findLiveManagedSubscription(userId, { forUpdate: true });
  if (!live) return null;
  return (await expireIfElapsed(repo, live, now)) ? null : live;
}

/**
 * The plan the member is on at `at` without the subscription `endingId`: what they fall back to when it ends. A
 * member may hold a complimentary grant and store subscriptions at once, so this is not always the default plan.
 */
export async function planWithout(
  repo: SubscriptionRepository,
  plans: readonly SubscriptionPlan[],
  userId: string,
  endingId: string,
  at: Date,
): Promise<SubscriptionPlan> {
  const others = (await repo.findLiveSubscriptions(userId)).filter((s) => s.id !== endingId);
  return resolveEntitlement({ userId, plans, liveSubscriptions: others, now: at }).plan;
}

/**
 * Whether ending `subscription` at `at` changes anything for the member. When another subscription keeps them on the
 * same or a higher tier, no "ends soon" or "has ended" notice is sent. Returns the plan they move to otherwise.
 */
export async function fallbackOnEnd(
  repo: SubscriptionRepository,
  plans: readonly SubscriptionPlan[],
  subscription: Subscription,
  at: Date,
): Promise<SubscriptionPlan | null> {
  const ending = plans.find((p) => p.code === subscription.planCode);
  const next = await planWithout(repo, plans, subscription.userId, subscription.id, at);
  return ending && next.tierRank >= ending.tierRank ? null : next;
}
