import { hasElapsed, type Subscription } from '../../domain/subscription.js';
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
 * Locks the member and returns their live subscription, first recording the expiry of one that has elapsed (in
 * which case the member has none). Must run inside a unit of work.
 */
export async function lockLiveSubscription(
  repo: SubscriptionRepository,
  userId: string,
  now: Date,
): Promise<Subscription | null> {
  await repo.lockMember(userId);
  const live = await repo.findLiveSubscription(userId, { forUpdate: true });
  if (!live) return null;
  return (await expireIfElapsed(repo, live, now)) ? null : live;
}
