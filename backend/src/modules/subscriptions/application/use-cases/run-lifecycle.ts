import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { fallbackOnEnd } from '../services/subscription-lifecycle.js';
import type { AllowancePeriod } from '../../domain/allowance.js';
import {
  EXPIRY_REMINDER_LEAD_MS,
  expiringSoonNotice,
  usageWarningNotices,
  type RecordedThresholdCrossing,
} from '../../domain/lifecycle.js';
import type {
  Clock,
  SubscriptionLifecycleRepository,
  SubscriptionNoticePort,
  SubscriptionRepository,
} from '../ports.js';
import type { ExpireElapsedSubscriptionsUseCase } from './expire-subscriptions.js';

export interface LifecycleRunSummary {
  /** Subscriptions whose expiry this run recorded (each with an "ended" notice). */
  expired: number;
  /** "Ends soon" notices queued. */
  expiryReminders: number;
  /** Allowance threshold crossings handled (some are dropped as stale or superseded by a higher threshold). */
  warningsProcessed: number;
  /** Usage warning notices queued. */
  usageWarnings: number;
}

export const DEFAULT_LIFECYCLE_BATCH_SIZE = 100;

/** The member's current plan and the thresholds their usage reaches now, per allowance window of that plan. */
export type ReachedThresholds = (
  userId: string,
  now: Date,
) => Promise<{
  planCode: string;
  windows: readonly { period: AllowancePeriod; periodStart: string; thresholdsReached: readonly number[] }[];
}>;

/**
 * One scheduled pass over the subscription lifecycle (Monetization M07-A):
 *   1. record elapsed subscriptions as expired and tell their members;
 *   2. remind members whose non-renewing subscription ends within EXPIRY_REMINDER_LEAD_MS (once per expiry);
 *   3. turn recorded AI allowance threshold crossings (80/90/100% by default) into usage warnings.
 *
 * Each step is its own transaction over a bounded batch of row-locked (SKIP LOCKED) rows, and each notice is queued
 * in the transaction that records it as sent, so concurrent workers and retries never notify twice. Delivery is the
 * notification dispatcher's job; without push configured the notices wait in the queue.
 */
export class RunSubscriptionLifecycleUseCase {
  constructor(
    private readonly deps: {
      repo: SubscriptionRepository;
      lifecycle: SubscriptionLifecycleRepository;
      expireElapsed: ExpireElapsedSubscriptionsUseCase;
      notices: SubscriptionNoticePort;
      uow: UnitOfWork;
      clock?: Clock;
      batchSize?: number;
      /**
       * Re-checks each recorded crossing against the member's current plan before warning: a crossing recorded on
       * another plan (e.g. "all used" on Free, then upgraded to Pro), or no longer reached, is dropped, not sent.
       */
      reachedThresholds?: ReachedThresholds;
    },
  ) {}

  async execute(): Promise<LifecycleRunSummary> {
    const batch = this.deps.batchSize ?? DEFAULT_LIFECYCLE_BATCH_SIZE;
    const expired = await this.deps.expireElapsed.execute(batch);
    const expiryReminders = await this.remindExpiringSoon(batch);
    const { processed, queued } = await this.warnUsage(batch);
    return { expired, expiryReminders, warningsProcessed: processed, usageWarnings: queued };
  }

  private now(): Date {
    return (this.deps.clock ?? (() => new Date()))();
  }

  private remindExpiringSoon(batch: number): Promise<number> {
    return this.deps.uow.run(async () => {
      const now = this.now();
      const until = new Date(now.getTime() + EXPIRY_REMINDER_LEAD_MS);
      const due = await this.deps.lifecycle.claimExpiringSoon(now, until, EXPIRY_REMINDER_LEAD_MS, batch);
      if (due.length === 0) return 0;
      const plans = await this.deps.repo.listPlans();
      let queued = 0;
      for (const subscription of due) {
        if (!(await this.deps.lifecycle.recordExpiryReminder(subscription.id, subscription.expiresAt))) continue;
        // Recorded even when skipped, so it is not claimed again: another subscription that still covers the member
        // at this expiry (same or higher tier) means nothing ends for them.
        const defaultPlan = await fallbackOnEnd(this.deps.repo, plans, subscription, subscription.expiresAt);
        if (!defaultPlan) continue;
        const plan = plans.find((p) => p.code === subscription.planCode) ?? { name: subscription.planCode };
        await this.deps.notices.enqueue(
          expiringSoonNotice({ userId: subscription.userId, plan, defaultPlan, expiresAt: subscription.expiresAt, now }),
        );
        queued += 1;
      }
      return queued;
    });
  }

  private warnUsage(batch: number): Promise<{ processed: number; queued: number }> {
    return this.deps.uow.run(async () => {
      const crossings = await this.deps.lifecycle.claimPendingWarnings(batch);
      if (crossings.length === 0) return { processed: 0, queued: 0 };
      const now = this.now();
      const notices = usageWarningNotices(await this.stillReached(crossings, now), now);
      for (const notice of notices) await this.deps.notices.enqueue(notice);
      await this.deps.lifecycle.markWarningsNotified(crossings);
      return { processed: crossings.length, queued: notices.length };
    });
  }

  private async stillReached(
    crossings: readonly RecordedThresholdCrossing[],
    now: Date,
  ): Promise<RecordedThresholdCrossing[]> {
    const check = this.deps.reachedThresholds;
    if (!check) return [...crossings];
    const live: RecordedThresholdCrossing[] = [];
    for (const userId of new Set(crossings.map((c) => c.userId))) {
      const { planCode, windows } = await check(userId, now);
      for (const crossing of crossings) {
        if (crossing.userId !== userId || crossing.planCode !== planCode) continue;
        const window = windows.find((w) => w.period === crossing.period && w.periodStart === crossing.periodStart);
        if (window?.thresholdsReached.includes(crossing.threshold)) live.push(crossing);
      }
    }
    return live;
  }
}
