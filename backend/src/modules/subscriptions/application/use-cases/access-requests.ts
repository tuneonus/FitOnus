import { assertPermission, type Actor } from '../../../../shared/auth/actor.js';
import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AppError, conflict, notFound } from '../../../../shared/errors/app-error.js';
import type {
  CompleteIdempotentWork,
  IdempotencyService,
  IdempotentResult,
} from '../../../../shared/idempotency/idempotency.js';
import {
  accessRequestApprovedNotice,
  accessRequestRejectedNotice,
  assertRequestablePlan,
  type AccessRequestStatus,
} from '../../domain/lifecycle.js';
import {
  assertSubscribablePlan,
  isAdminManaged,
  normaliseNote,
  type Subscription,
  type Validity,
} from '../../domain/subscription.js';
import type {
  AccessRequestRecord,
  AccessRequestRepository,
  Clock,
  RequestMeta,
  SubscriptionAuditPort,
  SubscriptionNoticePort,
  SubscriptionRepository,
} from '../ports.js';
import { lockLiveSubscription } from '../services/subscription-lifecycle.js';
import type {
  ChangeSubscriptionPlanUseCase,
  GrantComplimentarySubscriptionUseCase,
} from './manage-subscriptions.js';
import type { SubscriptionEntitlementService } from './read-subscriptions.js';

/**
 * Upgrade access requests (Monetization M07-A). A member asks for a higher plan; an administrator approves it (a
 * complimentary grant, or a plan change when the member already has a complimentary subscription) or rejects it.
 *
 * - One pending request per member: checked under the member's subscription lock and enforced by a partial unique
 *   index, so concurrent requests cannot both succeed.
 * - Approval runs the M04 grant/change-plan use case inside the same transaction, so the subscription, its event and
 *   billing record, both audit rows, the request's decision and the member's notice commit together or not at all.
 * - Writes accept an Idempotency-Key: a retried request replays the first response instead of failing on state.
 */

export const MEMBER_REQUEST_HISTORY_LIMIT = 50;

export interface AccessRequestDeps {
  repo: SubscriptionRepository;
  requests: AccessRequestRepository;
  uow: UnitOfWork;
  entitlements: SubscriptionEntitlementService;
  grant: GrantComplimentarySubscriptionUseCase;
  changePlan: ChangeSubscriptionPlanUseCase;
  clock?: Clock;
  audit?: SubscriptionAuditPort;
  notices?: SubscriptionNoticePort;
  idempotency?: IdempotencyService;
}

// ---------------------------------------------------------------------------------------------- views

/** What a member sees. Times are ISO strings so an idempotent replay returns exactly the first response. */
export interface MemberAccessRequestView {
  id: string;
  status: AccessRequestStatus;
  requestedPlan: { code: string; name: string };
  currentPlanCode: string;
  message: string | null;
  /** The administrator's reason, only for a rejected request. */
  rejectionReason: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface AdminAccessRequestView extends Omit<MemberAccessRequestView, 'rejectionReason'> {
  userId: string;
  member: { email: string; displayName: string };
  decidedBy: string | null;
  decisionNote: string | null;
  /** The subscription the approval granted. */
  subscriptionId: string | null;
  updatedAt: string;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export const toMemberView = (r: AccessRequestRecord): MemberAccessRequestView => ({
  id: r.id,
  status: r.status,
  requestedPlan: { code: r.requestedPlanCode, name: r.requestedPlanName },
  currentPlanCode: r.currentPlanCode,
  message: r.message,
  rejectionReason: r.status === 'rejected' ? r.decisionNote : null,
  createdAt: r.createdAt.toISOString(),
  decidedAt: iso(r.decidedAt),
});

export const toAdminView = (r: AccessRequestRecord): AdminAccessRequestView => ({
  id: r.id,
  userId: r.userId,
  member: r.member,
  status: r.status,
  requestedPlan: { code: r.requestedPlanCode, name: r.requestedPlanName },
  currentPlanCode: r.currentPlanCode,
  message: r.message,
  decidedBy: r.decidedBy,
  decisionNote: r.decisionNote,
  subscriptionId: r.subscriptionId,
  createdAt: r.createdAt.toISOString(),
  decidedAt: iso(r.decidedAt),
  updatedAt: r.updatedAt.toISOString(),
});

abstract class AccessRequestUseCase {
  protected readonly clock: Clock;
  constructor(protected readonly deps: AccessRequestDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  /** Runs `work` once per Idempotency-Key when a key is given and the service is wired. */
  protected idempotent<T>(
    ref: { scope: string; operation: string; key: string | undefined },
    payload: unknown,
    work: (complete?: CompleteIdempotentWork<T>) => Promise<T>,
  ): Promise<IdempotentResult<T>> {
    const { idempotency } = this.deps;
    if (!ref.key || !idempotency) return work().then((value) => ({ value, replayed: false }));
    return idempotency.execute({ scope: ref.scope, operation: ref.operation, key: ref.key }, payload, work);
  }

  protected async requireRequest(id: string): Promise<AccessRequestRecord> {
    const request = await this.deps.requests.findById(id, { forUpdate: true });
    if (!request) throw notFound('NOT_FOUND', 'Access request not found.');
    return request;
  }
}

const notPending = (request: AccessRequestRecord): AppError =>
  new AppError('conflict', 'INVALID_STATE_TRANSITION', `This request is already ${request.status}.`, {
    reason: 'not_pending',
    status: request.status,
  });

const pendingExists = (requestId: string | null): AppError =>
  conflict('CONFLICT', 'You already have a pending access request.', {
    reason: 'request_pending',
    ...(requestId ? { requestId } : {}),
  });

// ---------------------------------------------------------------------------------------------- member

export interface CreateAccessRequestInput {
  planCode: string;
  message?: string | null;
}

export class CreateMyAccessRequestUseCase extends AccessRequestUseCase {
  async execute(
    actor: Actor,
    input: CreateAccessRequestInput,
    idempotencyKey?: string,
  ): Promise<IdempotentResult<MemberAccessRequestView>> {
    const message = normaliseNote(input.message, 'message');
    const create = (complete?: CompleteIdempotentWork<MemberAccessRequestView>) =>
      this.deps.uow.run(async () => {
        const now = this.clock();
        // The member lock serialises this with grants, plan changes and other requests by the same member.
        await this.deps.repo.lockMember(actor.userId);
        const [plans, entitlement] = await Promise.all([
          this.deps.repo.listPlans(),
          this.deps.entitlements.resolve(actor.userId, now),
        ]);
        const target = assertRequestablePlan(
          plans.find((p) => p.code === input.planCode),
          input.planCode,
          entitlement.plan,
        );
        const live = entitlement.subscription;
        if (live && entitlement.source === 'subscription' && !isAdminManaged(live)) {
          // A store subscription changes only through its store; an administrator could not fulfil the request.
          throw new AppError(
            'conflict',
            'INVALID_STATE_TRANSITION',
            `Your plan is managed by ${live.provider}; change it there.`,
            { reason: 'provider_managed', provider: live.provider },
          );
        }
        const pending = await this.deps.requests.findPending(actor.userId);
        if (pending) throw pendingExists(pending.id);

        const created = await this.deps.requests.insert({
          userId: actor.userId,
          requestedPlanCode: target.code,
          currentPlanCode: entitlement.plan.code,
          message,
        });
        if (!created) throw pendingExists(null);
        const view = toMemberView(created);
        await complete?.(view);
        return view;
      });

    return this.idempotent(
      { scope: actor.userId, operation: 'subscriptions.access_request.create', key: idempotencyKey },
      { planCode: input.planCode, message },
      create,
    );
  }
}

export class ListMyAccessRequestsUseCase extends AccessRequestUseCase {
  async execute(actor: Actor): Promise<MemberAccessRequestView[]> {
    const requests = await this.deps.requests.listForMember(actor.userId, MEMBER_REQUEST_HISTORY_LIMIT);
    return requests.map(toMemberView);
  }
}

export class CancelMyAccessRequestUseCase extends AccessRequestUseCase {
  async execute(actor: Actor, requestId: string): Promise<MemberAccessRequestView> {
    return this.deps.uow.run(async () => {
      const request = await this.deps.requests.findById(requestId, { forUpdate: true });
      // Another member's request is reported exactly like a missing one.
      if (!request || request.userId !== actor.userId) throw notFound('NOT_FOUND', 'Access request not found.');
      if (request.status !== 'pending') throw notPending(request);
      const cancelled = await this.deps.requests.decide(requestId, {
        status: 'cancelled',
        decidedBy: null,
        decisionNote: null,
        subscriptionId: null,
        userId: actor.userId,
      });
      if (!cancelled) throw notPending(request);
      return toMemberView(cancelled);
    });
  }
}

// ---------------------------------------------------------------------------------------------- administrator

export const DEFAULT_ADMIN_PAGE_SIZE = 20;

export interface AccessRequestPage {
  items: AdminAccessRequestView[];
  nextCursor: string | null;
}

export class ListAccessRequestsUseCase extends AccessRequestUseCase {
  async execute(
    actor: Actor,
    query: { status?: AccessRequestStatus | 'all'; cursor?: string; limit?: number },
  ): Promise<AccessRequestPage> {
    assertPermission(actor, 'subscriptions:read');
    const limit = query.limit ?? DEFAULT_ADMIN_PAGE_SIZE;
    const status = query.status === 'all' ? null : (query.status ?? 'pending');
    const rows = await this.deps.requests.list({ status, limit: limit + 1, afterId: query.cursor ?? null });
    if (!rows) {
      throw new AppError('validation', 'VALIDATION_FAILED', 'The cursor is not valid.', { field: 'cursor' });
    }
    const items = rows.slice(0, limit);
    return {
      items: items.map(toAdminView),
      nextCursor: rows.length > limit ? (items[items.length - 1]?.id ?? null) : null,
    };
  }
}

export interface ApproveAccessRequestInput {
  /** How long the granted plan lasts, from now. */
  validity: Validity;
  /** Internal note: stored as the grant note and decision note, never shown to the member. */
  note?: string | null;
}

export interface AccessRequestDecision {
  request: AdminAccessRequestView;
  /** The granted subscription (approvals only). */
  subscription: { id: string; planCode: string; startsAt: string; expiresAt: string } | null;
}

const subscriptionSummary = (s: Subscription): NonNullable<AccessRequestDecision['subscription']> => ({
  id: s.id,
  planCode: s.planCode,
  startsAt: s.startsAt.toISOString(),
  expiresAt: s.expiresAt.toISOString(),
});

const validityFingerprint = (v: Validity) => (v.kind === 'until' ? { ...v, expiresAt: v.expiresAt.toISOString() } : v);

export class ApproveAccessRequestUseCase extends AccessRequestUseCase {
  async execute(
    actor: Actor,
    requestId: string,
    input: ApproveAccessRequestInput,
    meta: RequestMeta = {},
    idempotencyKey?: string,
  ): Promise<IdempotentResult<AccessRequestDecision>> {
    assertPermission(actor, 'subscriptions:manage');
    const note = normaliseNote(input.note, 'note');

    const approve = (complete?: CompleteIdempotentWork<AccessRequestDecision>) =>
      this.deps.uow.run(async () => {
        const now = this.clock();
        const request = await this.requireRequest(requestId);
        if (request.status !== 'pending') throw notPending(request);
        const plans = await this.deps.repo.listPlans();
        const target = assertSubscribablePlan(
          plans.find((p) => p.code === request.requestedPlanCode),
          request.requestedPlanCode,
        );

        // Grant when the member has no complimentary subscription; otherwise upgrade the one they have. The M04 use
        // cases join this transaction and write their own event, billing record and audit row. The member's
        // effective plan (which may come from a store purchase made since the request) must still be below the
        // target.
        const live = await lockLiveSubscription(this.deps.repo, request.userId, now);
        const current = await this.deps.entitlements.resolve(request.userId, now);
        if (current.source === 'subscription' && current.plan.tierRank >= target.tierRank) {
          throw conflict('CONFLICT', `This member already has ${current.plan.name}. Reject the request instead.`, {
            reason: 'already_on_plan',
            planCode: current.plan.code,
          });
        }
        let subscription: Subscription;
        if (!live) {
          subscription = await this.deps.grant.execute(
            actor,
            { userId: request.userId, planCode: target.code, validity: input.validity, note },
            meta,
          );
        } else {
          const changed = await this.deps.changePlan.execute(
            actor,
            { userId: request.userId, planCode: target.code, validity: input.validity, reason: note },
            meta,
          );
          subscription = changed.subscription;
        }

        const decided = await this.deps.requests.decide(requestId, {
          status: 'approved',
          decidedBy: actor.userId,
          decisionNote: note,
          subscriptionId: subscription.id,
        });
        if (!decided) throw notPending(request);
        await this.deps.audit?.recordAuditLog({
          adminId: actor.userId,
          action: 'subscription.access_request_approve',
          targetUserId: request.userId,
          details: {
            requestId,
            planCode: target.code,
            subscriptionId: subscription.id,
            validity: input.validity.kind,
            expiresAt: subscription.expiresAt.toISOString(),
            note,
          },
          ipAddress: meta.ip ?? null,
          userAgent: meta.userAgent ?? null,
        });
        await this.deps.notices?.enqueue(
          accessRequestApprovedNotice({ userId: request.userId, plan: target, expiresAt: subscription.expiresAt }),
        );
        const result = { request: toAdminView(decided), subscription: subscriptionSummary(subscription) };
        await complete?.(result);
        return result;
      });

    return this.idempotent(
      { scope: actor.userId, operation: `subscriptions.access_request.approve.${requestId}`, key: idempotencyKey },
      { validity: validityFingerprint(input.validity), note },
      approve,
    );
  }
}

export interface RejectAccessRequestInput {
  /** Shown to the member with the request (not in the push notification). */
  reason: string;
}

export class RejectAccessRequestUseCase extends AccessRequestUseCase {
  async execute(
    actor: Actor,
    requestId: string,
    input: RejectAccessRequestInput,
    meta: RequestMeta = {},
    idempotencyKey?: string,
  ): Promise<IdempotentResult<AccessRequestDecision>> {
    assertPermission(actor, 'subscriptions:manage');
    const reason = normaliseNote(input.reason, 'reason', true);

    const reject = (complete?: CompleteIdempotentWork<AccessRequestDecision>) =>
      this.deps.uow.run(async () => {
        const request = await this.requireRequest(requestId);
        if (request.status !== 'pending') throw notPending(request);
        const decided = await this.deps.requests.decide(requestId, {
          status: 'rejected',
          decidedBy: actor.userId,
          decisionNote: reason,
          subscriptionId: null,
        });
        if (!decided) throw notPending(request);
        await this.deps.audit?.recordAuditLog({
          adminId: actor.userId,
          action: 'subscription.access_request_reject',
          targetUserId: request.userId,
          details: { requestId, planCode: request.requestedPlanCode, reason },
          ipAddress: meta.ip ?? null,
          userAgent: meta.userAgent ?? null,
        });
        await this.deps.notices?.enqueue(
          accessRequestRejectedNotice({ userId: request.userId, plan: { name: request.requestedPlanName } }),
        );
        const result = { request: toAdminView(decided), subscription: null };
        await complete?.(result);
        return result;
      });

    return this.idempotent(
      { scope: actor.userId, operation: `subscriptions.access_request.reject.${requestId}`, key: idempotencyKey },
      { reason },
      reject,
    );
  }
}
