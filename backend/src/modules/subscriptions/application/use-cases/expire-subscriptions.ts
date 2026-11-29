import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import type { Clock, SubscriptionRepository } from '../ports.js';
import { expireIfElapsed } from '../services/subscription-lifecycle.js';

export const DEFAULT_EXPIRY_BATCH_SIZE = 100;

/**
 * Records expiries for live subscriptions whose validity has run out. Access does not wait for this: entitlement
 * compares expiresAt with the clock. The sweep only moves the status to 'expired' and appends the history event.
 * Safe to run concurrently (rows are claimed with SKIP LOCKED) and to repeat. Scheduling it is the composition
 * root's job (wired with the admin/member APIs).
 */
export class ExpireElapsedSubscriptionsUseCase {
  constructor(
    private readonly repo: SubscriptionRepository,
    private readonly uow: UnitOfWork,
    private readonly clock: Clock = () => new Date(),
  ) {}

  /** Expires up to `batchSize` subscriptions; returns how many it expired. */
  async execute(batchSize = DEFAULT_EXPIRY_BATCH_SIZE): Promise<number> {
    return this.uow.run(async () => {
      const now = this.clock();
      let expired = 0;
      for (const subscription of await this.repo.claimElapsed(now, batchSize)) {
        if (await expireIfElapsed(this.repo, subscription, now)) expired += 1;
      }
      return expired;
    });
  }
}
