import { assertPermission, type Actor } from '../../../../shared/auth/actor.js';
import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AppError, conflict, notFound } from '../../../../shared/errors/app-error.js';
import {
  assertSubscribablePlan,
  billingPeriodFor,
  classifyPlanChange,
  endOfValidity,
  isAdminManaged,
  normaliseNote,
  type Subscription,
  type Validity,
} from '../../domain/subscription.js';
import type {
  Clock,
  RequestMeta,
  SubscriptionAuditAction,
  SubscriptionAuditPort,
  SubscriptionRepository,
} from '../ports.js';
import { lockLiveSubscription } from '../services/subscription-lifecycle.js';

/**
 * Administrator operations on complimentary subscriptions: grant, extend, change plan (upgrade/downgrade), revoke.
 *
 * Every operation runs in one transaction that locks the member, records the expiry of an elapsed subscription
 * first, writes the change, appends a subscription event and (for grants, extensions and plan changes) a ₹0
 * complimentary billing record. Provider-managed subscriptions are never changed here: their lifecycle belongs to
 * the provider. When an audit port is wired, the admin_audit_logs row is written in the same transaction.
 */

interface Dependencies {
  repo: SubscriptionRepository;
  uow: UnitOfWork;
  clock?: Clock;
  audit?: SubscriptionAuditPort;
}

abstract class AdminSubscriptionUseCase {
  protected readonly repo: SubscriptionRepository;
  protected readonly uow: UnitOfWork;
  protected readonly clock: Clock;
  protected readonly audit: SubscriptionAuditPort | undefined;

  constructor(deps: Dependencies) {
    this.repo = deps.repo;
    this.uow = deps.uow;
    this.clock = deps.clock ?? (() => new Date());
    this.audit = deps.audit;
  }

  /** Must be called inside the use case's unit of work. */
  protected async recordAudit(
    actor: Actor,
    action: SubscriptionAuditAction,
    targetUserId: string,
    details: Record<string, unknown>,
    meta: RequestMeta,
  ): Promise<void> {
    await this.audit?.recordAuditLog({
      adminId: actor.userId,
      action,
      targetUserId,
      details,
      ipAddress: meta.ip ?? null,
      userAgent: meta.userAgent ?? null,
    });
  }

  protected async assertMember(userId: string): Promise<void> {
    if (!(await this.repo.userExists(userId))) throw notFound('USER_NOT_FOUND', 'User not found.');
  }

  /** The member's live, admin-managed subscription; throws when there is none or a provider manages it. */
  protected async requireManagedSubscription(userId: string, now: Date): Promise<Subscription> {
    const live = await lockLiveSubscription(this.repo, userId, now);
    if (!live) {
      throw notFound('NOT_FOUND', 'This member has no active subscription.');
    }
    assertAdminManaged(live);
    return live;
  }

  /** Re-checked inside the transaction (a guarded update returns null when another one won). */
  protected changed(subscription: Subscription | null): Subscription {
    if (!subscription) {
      throw conflict('CONFLICT', 'The subscription changed while this request was running. Please retry.');
    }
    return subscription;
  }
}

function assertAdminManaged(subscription: Subscription): void {
  if (!isAdminManaged(subscription)) {
    throw new AppError(
      'conflict',
      'INVALID_STATE_TRANSITION',
      `This subscription is managed by ${subscription.provider}; it changes only through that provider.`,
      { reason: 'provider_managed', provider: subscription.provider },
    );
  }
}

export interface GrantSubscriptionInput {
  userId: string;
  planCode: string;
  validity: Validity;
  note?: string | null;
}

export class GrantComplimentarySubscriptionUseCase extends AdminSubscriptionUseCase {
  async execute(actor: Actor, input: GrantSubscriptionInput, meta: RequestMeta = {}): Promise<Subscription> {
    assertPermission(actor, 'subscriptions:manage');
    const note = normaliseNote(input.note, 'note');
    await this.assertMember(input.userId);
    const plan = assertSubscribablePlan(
      (await this.repo.listPlans()).find((p) => p.code === input.planCode),
      input.planCode,
    );

    return this.uow.run(async () => {
      const now = this.clock();
      const expiresAt = endOfValidity(now, input.validity, now);
      const live = await lockLiveSubscription(this.repo, input.userId, now);
      if (live) {
        assertAdminManaged(live);
        throw conflict(
          'CONFLICT',
          'This member already has a complimentary subscription. Extend it or change its plan instead.',
          { reason: 'live_subscription_exists', subscriptionId: live.id },
        );
      }

      const subscription = await this.repo.insertSubscription({
        userId: input.userId,
        planCode: plan.code,
        billingPeriod: billingPeriodFor(input.validity),
        grantType: 'complimentary',
        provider: 'manual',
        startsAt: now,
        expiresAt,
        grantedBy: actor.userId,
        grantNote: note,
        replacesSubscriptionId: null,
      });
      await this.repo.appendEvent({
        subscriptionId: subscription.id,
        userId: input.userId,
        eventType: 'granted',
        actorType: 'admin',
        actorUserId: actor.userId,
        toPlanCode: plan.code,
        toStatus: 'active',
        toExpiresAt: expiresAt,
        reason: note,
        details: { validity: input.validity.kind },
        occurredAt: now,
      });
      await this.repo.insertComplimentaryBillingRecord({
        userId: input.userId,
        subscriptionId: subscription.id,
        planCode: plan.code,
        periodStart: now,
        periodEnd: expiresAt,
        description: `Complimentary ${plan.name} subscription`,
        recordedBy: actor.userId,
        occurredAt: now,
      });
      await this.recordAudit(
        actor,
        'subscription.grant',
        input.userId,
        {
          subscriptionId: subscription.id,
          planCode: plan.code,
          validity: input.validity.kind,
          expiresAt: expiresAt.toISOString(),
          note,
        },
        meta,
      );
      return subscription;
    });
  }
}

export interface ExtendSubscriptionInput {
  userId: string;
  /** Added to the current expiry ('until' sets the new expiry directly; it must be later). */
  validity: Validity;
  reason?: string | null;
}

export class ExtendSubscriptionUseCase extends AdminSubscriptionUseCase {
  async execute(actor: Actor, input: ExtendSubscriptionInput, meta: RequestMeta = {}): Promise<Subscription> {
    assertPermission(actor, 'subscriptions:manage');
    const reason = normaliseNote(input.reason, 'reason');
    await this.assertMember(input.userId);

    return this.uow.run(async () => {
      const now = this.clock();
      const current = await this.requireManagedSubscription(input.userId, now);
      const expiresAt = endOfValidity(current.expiresAt, input.validity, now);

      const extended = this.changed(
        await this.repo.updateSubscription(current.id, current.status, { expiresAt }),
      );
      await this.repo.appendEvent({
        subscriptionId: current.id,
        userId: input.userId,
        eventType: 'extended',
        actorType: 'admin',
        actorUserId: actor.userId,
        fromPlanCode: current.planCode,
        toPlanCode: current.planCode,
        fromStatus: current.status,
        toStatus: extended.status,
        fromExpiresAt: current.expiresAt,
        toExpiresAt: expiresAt,
        reason,
        details: { validity: input.validity.kind },
        occurredAt: now,
      });
      const plan = (await this.repo.listPlans()).find((p) => p.code === current.planCode);
      await this.repo.insertComplimentaryBillingRecord({
        userId: input.userId,
        subscriptionId: current.id,
        planCode: current.planCode,
        periodStart: current.expiresAt,
        periodEnd: expiresAt,
        description: `Complimentary ${plan?.name ?? current.planCode} extension`,
        recordedBy: actor.userId,
        occurredAt: now,
      });
      await this.recordAudit(
        actor,
        'subscription.extend',
        input.userId,
        {
          subscriptionId: current.id,
          planCode: current.planCode,
          validity: input.validity.kind,
          fromExpiresAt: current.expiresAt.toISOString(),
          toExpiresAt: expiresAt.toISOString(),
          reason,
        },
        meta,
      );
      return extended;
    });
  }
}

export interface ChangePlanInput {
  userId: string;
  planCode: string;
  /** Validity of the new plan from now; omitted keeps the current expiry (the remaining time carries over). */
  validity?: Validity;
  reason?: string | null;
}

export interface PlanChangeResult {
  direction: 'upgrade' | 'downgrade';
  previous: Subscription;
  subscription: Subscription;
}

/**
 * Upgrade or downgrade. The current subscription is superseded and a new one on the target plan replaces it, so
 * each subscription row keeps a single plan for its whole life and history stays exact.
 */
export class ChangeSubscriptionPlanUseCase extends AdminSubscriptionUseCase {
  async execute(actor: Actor, input: ChangePlanInput, meta: RequestMeta = {}): Promise<PlanChangeResult> {
    assertPermission(actor, 'subscriptions:manage');
    const reason = normaliseNote(input.reason, 'reason');
    await this.assertMember(input.userId);
    const plans = await this.repo.listPlans();
    const target = assertSubscribablePlan(
      plans.find((p) => p.code === input.planCode),
      input.planCode,
    );

    return this.uow.run(async () => {
      const now = this.clock();
      const current = await this.requireManagedSubscription(input.userId, now);
      const currentPlan = plans.find((p) => p.code === current.planCode);
      const direction = currentPlan ? classifyPlanChange(currentPlan, target) : 'upgrade';
      if (direction === 'same') {
        throw conflict('CONFLICT', `This member is already on ${target.name}.`, { reason: 'same_plan' });
      }
      const expiresAt = input.validity ? endOfValidity(now, input.validity, now) : current.expiresAt;

      // Supersede first: the unique index allows one live subscription per member.
      const previous = this.changed(
        await this.repo.updateSubscription(current.id, current.status, { status: 'superseded', endedAt: now }),
      );
      const subscription = await this.repo.insertSubscription({
        userId: input.userId,
        planCode: target.code,
        billingPeriod: input.validity ? billingPeriodFor(input.validity) : current.billingPeriod,
        grantType: 'complimentary',
        provider: 'manual',
        startsAt: now,
        expiresAt,
        grantedBy: actor.userId,
        grantNote: reason ?? current.grantNote,
        replacesSubscriptionId: current.id,
      });

      await this.repo.appendEvent({
        subscriptionId: current.id,
        userId: input.userId,
        eventType: 'superseded',
        actorType: 'admin',
        actorUserId: actor.userId,
        fromPlanCode: current.planCode,
        toPlanCode: target.code,
        fromStatus: current.status,
        toStatus: 'superseded',
        fromExpiresAt: current.expiresAt,
        reason,
        details: { replacedBy: subscription.id },
        occurredAt: now,
      });
      await this.repo.appendEvent({
        subscriptionId: subscription.id,
        userId: input.userId,
        eventType: direction === 'upgrade' ? 'upgraded' : 'downgraded',
        actorType: 'admin',
        actorUserId: actor.userId,
        fromPlanCode: current.planCode,
        toPlanCode: target.code,
        toStatus: 'active',
        fromExpiresAt: current.expiresAt,
        toExpiresAt: expiresAt,
        reason,
        details: { replaces: current.id, validity: input.validity?.kind ?? 'carried_over' },
        occurredAt: now,
      });
      await this.repo.insertComplimentaryBillingRecord({
        userId: input.userId,
        subscriptionId: subscription.id,
        planCode: target.code,
        periodStart: now,
        periodEnd: expiresAt,
        description: `Complimentary ${direction} to ${target.name}`,
        recordedBy: actor.userId,
        occurredAt: now,
      });
      await this.recordAudit(
        actor,
        'subscription.change_plan',
        input.userId,
        {
          direction,
          fromSubscriptionId: current.id,
          toSubscriptionId: subscription.id,
          fromPlanCode: current.planCode,
          toPlanCode: target.code,
          expiresAt: expiresAt.toISOString(),
          reason,
        },
        meta,
      );
      return { direction, previous, subscription };
    });
  }
}

export interface RevokeSubscriptionInput {
  userId: string;
  reason: string;
}

/** Ends access immediately. The member returns to the default plan. */
export class RevokeSubscriptionUseCase extends AdminSubscriptionUseCase {
  async execute(actor: Actor, input: RevokeSubscriptionInput, meta: RequestMeta = {}): Promise<Subscription> {
    assertPermission(actor, 'subscriptions:manage');
    const reason = normaliseNote(input.reason, 'reason', true);
    await this.assertMember(input.userId);

    return this.uow.run(async () => {
      const now = this.clock();
      const current = await this.requireManagedSubscription(input.userId, now);
      const revoked = this.changed(
        await this.repo.updateSubscription(current.id, current.status, {
          status: 'revoked',
          revokedAt: now,
          endedAt: now,
          revokedBy: actor.userId,
          revokeReason: reason,
        }),
      );
      await this.repo.appendEvent({
        subscriptionId: current.id,
        userId: input.userId,
        eventType: 'revoked',
        actorType: 'admin',
        actorUserId: actor.userId,
        fromPlanCode: current.planCode,
        fromStatus: current.status,
        toStatus: 'revoked',
        fromExpiresAt: current.expiresAt,
        reason,
        occurredAt: now,
      });
      await this.recordAudit(
        actor,
        'subscription.revoke',
        input.userId,
        { subscriptionId: current.id, planCode: current.planCode, reason },
        meta,
      );
      return revoked;
    });
  }
}
