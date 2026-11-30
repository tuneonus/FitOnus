import type {
  BillingPeriod,
  GrantType,
  Subscription,
  SubscriptionActorType,
  SubscriptionEvent,
  SubscriptionEventType,
  SubscriptionPlan,
  SubscriptionProvider,
  SubscriptionStatus,
} from '../domain/subscription.js';
import type {
  AccessRequest,
  AccessRequestStatus,
  LifecycleNotice,
  RecordedThresholdCrossing,
} from '../domain/lifecycle.js';

export type Clock = () => Date;

export interface NewSubscription {
  userId: string;
  planCode: string;
  billingPeriod: BillingPeriod;
  grantType: GrantType;
  provider: SubscriptionProvider;
  startsAt: Date;
  expiresAt: Date;
  grantedBy: string | null;
  grantNote: string | null;
  replacesSubscriptionId: string | null;
}

/** Fields a status/validity transition may change. Omitted fields keep their value. */
export interface SubscriptionPatch {
  status?: SubscriptionStatus;
  expiresAt?: Date;
  endedAt?: Date;
  revokedAt?: Date;
  revokedBy?: string | null;
  revokeReason?: string | null;
}

export interface NewSubscriptionEvent {
  subscriptionId: string;
  userId: string;
  eventType: SubscriptionEventType;
  actorType: SubscriptionActorType;
  actorUserId: string | null;
  fromPlanCode?: string | null;
  toPlanCode?: string | null;
  fromStatus?: SubscriptionStatus | null;
  toStatus?: SubscriptionStatus | null;
  fromExpiresAt?: Date | null;
  toExpiresAt?: Date | null;
  reason?: string | null;
  details?: Record<string, unknown>;
  occurredAt: Date;
  /** Set for events caused by a provider webhook; (provider, providerEventId) is unique, so it is recorded once. */
  provider?: 'revenuecat' | 'razorpay';
  providerEventId?: string;
}

/** A ₹0 billing record documenting a complimentary grant, extension or plan change. */
export interface NewComplimentaryBillingRecord {
  userId: string;
  subscriptionId: string;
  planCode: string;
  periodStart: Date;
  periodEnd: Date;
  description: string;
  recordedBy: string | null;
  occurredAt: Date;
}

export interface BillingRecordView {
  id: string;
  subscriptionId: string | null;
  planCode: string | null;
  recordType: 'payment' | 'refund' | 'complimentary' | 'adjustment';
  status: string;
  provider: SubscriptionProvider;
  currency: string;
  amountMinor: number;
  taxMinor: number;
  refundedMinor: number;
  periodStart: Date | null;
  periodEnd: Date | null;
  description: string | null;
  occurredAt: Date;
}

export interface SubscriptionRepository {
  listPlans(): Promise<SubscriptionPlan[]>;
  userExists(userId: string): Promise<boolean>;

  /**
   * Serialises every change to one member's subscriptions until the surrounding transaction ends. Must be called
   * inside a unit of work, before reading the live subscription.
   */
  lockMember(userId: string): Promise<void>;
  /**
   * Every live subscription of the member (any live status, any provider), oldest first. A member may hold one
   * complimentary grant and store subscriptions at the same time; entitlement picks the best (migration 0040).
   */
  findLiveSubscriptions(userId: string): Promise<Subscription[]>;
  /**
   * The member's live administrator-managed (complimentary, provider 'manual') subscription, or null. There is at
   * most one. `forUpdate` row-locks it.
   */
  findLiveManagedSubscription(userId: string, options?: { forUpdate?: boolean }): Promise<Subscription | null>;

  insertSubscription(input: NewSubscription): Promise<Subscription>;
  /**
   * Applies `patch` only while the row is still in `expectedStatus`; returns null when it no longer is (another
   * transaction got there first), so callers never overwrite a concurrent transition.
   */
  updateSubscription(
    id: string,
    expectedStatus: SubscriptionStatus,
    patch: SubscriptionPatch,
  ): Promise<Subscription | null>;
  appendEvent(event: NewSubscriptionEvent): Promise<void>;
  insertComplimentaryBillingRecord(record: NewComplimentaryBillingRecord): Promise<void>;

  /** Live subscriptions with expiresAt <= now, oldest first, row-locked and skipping rows another transaction holds. */
  claimElapsed(now: Date, limit: number): Promise<Subscription[]>;

  listSubscriptions(userId: string): Promise<Subscription[]>;
  listEvents(userId: string, limit: number): Promise<SubscriptionEvent[]>;
  listBillingRecords(userId: string, limit: number): Promise<BillingRecordView[]>;
  /**
   * One member's billing records, newest first (occurredAt DESC, id), with the plan's name, after the record
   * `afterId`. Returns null when `afterId` is not one of this member's records.
   */
  listBillingRecordsPage(
    userId: string,
    limit: number,
    afterId: string | null,
  ): Promise<(BillingRecordView & { planName: string | null })[] | null>;
}

export type SubscriptionAuditAction =
  | 'subscription.grant'
  | 'subscription.extend'
  | 'subscription.change_plan'
  | 'subscription.revoke'
  | 'subscription.allowance_policy_set'
  | 'subscription.allowance_policy_remove'
  | 'subscription.feature_weight_set'
  | 'subscription.allowance_adjustment_create'
  | 'subscription.allowance_adjustment_revoke'
  | 'subscription.access_request_approve'
  | 'subscription.access_request_reject';

/** Where the admin request came from, for the audit log. */
export interface RequestMeta {
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * admin_audit_logs writer (the admin module's repository, wired in the composition root). Called inside the same
 * unit of work as the change it records, so a change is never committed without its audit row, or vice versa.
 */
export interface SubscriptionAuditPort {
  recordAuditLog(entry: {
    adminId: string;
    action: SubscriptionAuditAction;
    targetUserId?: string | null;
    details?: Record<string, unknown>;
    ipAddress?: string | null;
    userAgent?: string | null;
  }): Promise<unknown>;
}

// ---------------------------------------------------------------------------------------------------------------
// Lifecycle (Monetization M07-A)
// ---------------------------------------------------------------------------------------------------------------

export interface AccessRequestRecord extends AccessRequest {
  requestedPlanName: string;
  member: { email: string; displayName: string };
}

export interface AccessRequestRepository {
  /** Returns null when the member already has a pending request (partial unique index). Inside a unit of work only. */
  insert(input: {
    userId: string;
    requestedPlanCode: string;
    currentPlanCode: string;
    message: string | null;
  }): Promise<AccessRequestRecord | null>;
  findPending(userId: string): Promise<AccessRequestRecord | null>;
  /** `forUpdate` row-locks the request until the transaction ends. */
  findById(id: string, options?: { forUpdate?: boolean }): Promise<AccessRequestRecord | null>;
  /** The member's requests, newest first. */
  listForMember(userId: string, limit: number): Promise<AccessRequestRecord[]>;
  /**
   * Requests newest first (createdAt DESC, id DESC), optionally of one status, after the request `afterId`.
   * Returns null when `afterId` does not exist.
   */
  list(query: { status: AccessRequestStatus | null; limit: number; afterId: string | null }): Promise<
    AccessRequestRecord[] | null
  >;
  /** Moves a pending request to a final status; null when it is no longer pending (or not the member's). */
  decide(
    id: string,
    patch: {
      status: Exclude<AccessRequestStatus, 'pending'>;
      decidedBy: string | null;
      decisionNote: string | null;
      subscriptionId: string | null;
      /** Restricts the change to this member's request (member cancellation). */
      userId?: string;
    },
  ): Promise<AccessRequestRecord | null>;
}

/** Reads and markers for the scheduled lifecycle run. Claims row-lock and skip rows another worker holds. */
export interface SubscriptionLifecycleRepository {
  /**
   * Active, non-renewing subscriptions expiring in (now, until] that have no reminder for their current expiry and
   * lasted longer than the reminder lead (a short grant is not told at once that it ends soon).
   */
  claimExpiringSoon(now: Date, until: Date, leadMs: number, limit: number): Promise<Subscription[]>;
  /** Returns false when this subscription and expiry already had a reminder. */
  recordExpiryReminder(subscriptionId: string, expiresAt: Date): Promise<boolean>;
  /** Recorded allowance threshold crossings not yet handed to notifications, oldest first. */
  claimPendingWarnings(limit: number): Promise<RecordedThresholdCrossing[]>;
  markWarningsNotified(crossings: readonly RecordedThresholdCrossing[]): Promise<void>;
}

/** Queues a member notice in the caller's transaction (the notifications module's system outbox). */
export interface SubscriptionNoticePort {
  enqueue(notice: LifecycleNotice): Promise<void>;
}
