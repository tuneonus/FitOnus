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
  /** The member's single live subscription (any live status), or null. `forUpdate` row-locks it. */
  findLiveSubscription(userId: string, options?: { forUpdate?: boolean }): Promise<Subscription | null>;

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
  | 'subscription.allowance_adjustment_revoke';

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
