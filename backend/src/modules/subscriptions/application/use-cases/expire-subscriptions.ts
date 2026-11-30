import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { expiredNotice } from '../../domain/lifecycle.js';
import type { Clock, SubscriptionNoticePort, SubscriptionRepository } from '../ports.js';
import { expireIfElapsed, fallbackOnEnd } from '../services/subscription-lifecycle.js';

export const DEFAULT_EXPIRY_BATCH_SIZE = 100;

/**
 * Records expiries for live subscriptions whose validity has run out. Access does not wait for this: entitlement
 * compares expiresAt with the clock. The sweep moves the status to 'expired', appends the history event and, when a
 * notice port is wired, queues the member's "plan has ended" notice in the same transaction (so it is sent exactly
 * once: the guarded update lets only one sweep expire a subscription). Safe to run concurrently (rows are claimed
 * with SKIP LOCKED) and to repeat. The lifecycle worker schedules it.
 *
 * An expiry recorded lazily by an administrator operation (which then grants or changes the plan) sends no notice.
 */
export class ExpireElapsedSubscriptionsUseCase {
  constructor(
    private readonly repo: SubscriptionRepository,
    private readonly uow: UnitOfWork,
    private readonly clock: Clock = () => new Date(),
    private readonly notices?: SubscriptionNoticePort,
  ) {}

  /** Expires up to `batchSize` subscriptions; returns how many it expired. */
  async execute(batchSize = DEFAULT_EXPIRY_BATCH_SIZE): Promise<number> {
    return this.uow.run(async () => {
      const now = this.clock();
      const claimed = await this.repo.claimElapsed(now, batchSize);
      if (claimed.length === 0) return 0;
      const plans = this.notices ? await this.repo.listPlans() : [];
      let expired = 0;
      for (const subscription of claimed) {
        if (!(await expireIfElapsed(this.repo, subscription, now))) continue;
        expired += 1;
        if (this.notices) {
          // A member who still holds another subscription on the same or a higher tier lost nothing; otherwise the
          // notice names the plan they are on now (the default plan, or a lower complimentary/store plan).
          const nowOn = await fallbackOnEnd(this.repo, plans, subscription, now);
          if (!nowOn) continue;
          const plan = plans.find((p) => p.code === subscription.planCode);
          await this.notices.enqueue(
            expiredNotice({ userId: subscription.userId, plan: plan ?? { name: subscription.planCode }, defaultPlan: nowOn }),
          );
        }
      }
      return expired;
    });
  }
}
