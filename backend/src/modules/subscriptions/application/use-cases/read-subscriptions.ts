import { assertSelfOrPermission, type Actor } from '../../../../shared/auth/actor.js';
import { notFound } from '../../../../shared/errors/app-error.js';
import { resolveEntitlement, type Entitlement } from '../../domain/entitlement.js';
import type { Subscription, SubscriptionEvent, SubscriptionPlan } from '../../domain/subscription.js';
import type { BillingRecordView, Clock, SubscriptionRepository } from '../ports.js';

/**
 * Resolves a member's effective plan. This is the single entry point other modules (the AI quota in M03) use, so
 * it takes a user id rather than an actor: authorisation belongs to the caller.
 */
export class SubscriptionEntitlementService {
  constructor(
    private readonly repo: SubscriptionRepository,
    private readonly clock: Clock = () => new Date(),
  ) {}

  /** `now` lets a caller that already fixed the request's instant (the AI quota) resolve at that same instant. */
  async resolve(userId: string, now: Date = this.clock()): Promise<Entitlement> {
    const [plans, liveSubscriptions] = await Promise.all([
      this.repo.listPlans(),
      this.repo.findLiveSubscriptions(userId),
    ]);
    return resolveEntitlement({ userId, plans, liveSubscriptions, now });
  }
}

/** A member reads their own entitlement; an administrator with `subscriptions:read` reads anyone's. */
export class GetEntitlementUseCase {
  constructor(
    private readonly repo: SubscriptionRepository,
    private readonly entitlements: SubscriptionEntitlementService,
  ) {}

  async execute(actor: Actor, userId: string): Promise<Entitlement> {
    assertSelfOrPermission(actor, userId, 'subscriptions:read');
    if (actor.userId !== userId && !(await this.repo.userExists(userId))) {
      throw notFound('USER_NOT_FOUND', 'User not found.');
    }
    return this.entitlements.resolve(userId);
  }
}

export interface SubscriptionHistory {
  subscriptions: Subscription[];
  events: SubscriptionEvent[];
  billingRecords: BillingRecordView[];
}

export const HISTORY_LIMIT = 100;

export class GetSubscriptionHistoryUseCase {
  constructor(private readonly repo: SubscriptionRepository) {}

  async execute(actor: Actor, userId: string): Promise<SubscriptionHistory> {
    assertSelfOrPermission(actor, userId, 'subscriptions:read');
    if (actor.userId !== userId && !(await this.repo.userExists(userId))) {
      throw notFound('USER_NOT_FOUND', 'User not found.');
    }
    const [subscriptions, events, billingRecords] = await Promise.all([
      this.repo.listSubscriptions(userId),
      this.repo.listEvents(userId, HISTORY_LIMIT),
      this.repo.listBillingRecords(userId, HISTORY_LIMIT),
    ]);
    return { subscriptions, events, billingRecords };
  }
}

/** The plan catalogue (prices come with the pricing API later). */
export class ListPlansUseCase {
  constructor(private readonly repo: SubscriptionRepository) {}

  async execute(): Promise<SubscriptionPlan[]> {
    return (await this.repo.listPlans()).filter((plan) => plan.isActive);
  }
}
