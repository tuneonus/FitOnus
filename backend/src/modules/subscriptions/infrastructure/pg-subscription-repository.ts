import type { SqlExecutor } from '../../../database/transaction.js';
import type {
  BillingRecordView,
  NewComplimentaryBillingRecord,
  NewSubscription,
  NewSubscriptionEvent,
  SubscriptionPatch,
  SubscriptionRepository,
} from '../application/ports.js';
import {
  LIVE_STATUSES,
  type Subscription,
  type SubscriptionEvent,
  type SubscriptionPlan,
  type SubscriptionStatus,
} from '../domain/subscription.js';

interface PlanRow {
  code: string;
  name: string;
  description: string | null;
  tier_rank: number;
  is_default: boolean;
  is_active: boolean;
}

export interface SubscriptionRow {
  id: string;
  user_id: string;
  plan_code: string;
  price_id: string | null;
  billing_period: Subscription['billingPeriod'];
  grant_type: Subscription['grantType'];
  provider: Subscription['provider'];
  store: string | null;
  provider_subscription_id: string | null;
  status: SubscriptionStatus;
  starts_at: Date;
  expires_at: Date;
  auto_renew: boolean;
  cancelled_at: Date | null;
  ended_at: Date | null;
  revoked_at: Date | null;
  revoked_by: string | null;
  revoke_reason: string | null;
  granted_by: string | null;
  grant_note: string | null;
  replaces_subscription_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface EventRow {
  id: string;
  subscription_id: string;
  user_id: string;
  event_type: SubscriptionEvent['eventType'];
  actor_type: SubscriptionEvent['actorType'];
  actor_user_id: string | null;
  from_plan_code: string | null;
  to_plan_code: string | null;
  from_status: SubscriptionStatus | null;
  to_status: SubscriptionStatus | null;
  from_expires_at: Date | null;
  to_expires_at: Date | null;
  reason: string | null;
  occurred_at: Date;
}

interface BillingRow {
  id: string;
  subscription_id: string | null;
  plan_code: string | null;
  record_type: BillingRecordView['recordType'];
  status: string;
  provider: BillingRecordView['provider'];
  currency: string;
  amount_minor: string;
  tax_minor: string;
  refunded_minor: string;
  period_start: Date | null;
  period_end: Date | null;
  description: string | null;
  occurred_at: Date;
}

export const SUBSCRIPTION_COLUMNS = `id, user_id, plan_code, price_id, billing_period, grant_type, provider, store,
  provider_subscription_id, status, starts_at, expires_at, auto_renew, cancelled_at, ended_at, revoked_at, revoked_by,
  revoke_reason, granted_by, grant_note, replaces_subscription_id, created_at, updated_at`;

/** How long the expiry sweep waits for a store's renewal webhook after an auto-renewing period ends. */
export const PROVIDER_RENEWAL_WAIT_MS = 24 * 3_600_000;

const LIVE_STATUS_LIST = LIVE_STATUSES.map((s) => `'${s}'`).join(', ');

const toPlan = (row: PlanRow): SubscriptionPlan => ({
  code: row.code,
  name: row.name,
  description: row.description,
  tierRank: row.tier_rank,
  isDefault: row.is_default,
  isActive: row.is_active,
});

export const toSubscription = (row: SubscriptionRow): Subscription => ({
  id: row.id,
  userId: row.user_id,
  planCode: row.plan_code,
  priceId: row.price_id,
  billingPeriod: row.billing_period,
  grantType: row.grant_type,
  provider: row.provider,
  store: row.store,
  providerSubscriptionId: row.provider_subscription_id,
  status: row.status,
  startsAt: row.starts_at,
  expiresAt: row.expires_at,
  autoRenew: row.auto_renew,
  cancelledAt: row.cancelled_at,
  endedAt: row.ended_at,
  revokedAt: row.revoked_at,
  revokedBy: row.revoked_by,
  revokeReason: row.revoke_reason,
  grantedBy: row.granted_by,
  grantNote: row.grant_note,
  replacesSubscriptionId: row.replaces_subscription_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toEvent = (row: EventRow): SubscriptionEvent => ({
  id: row.id,
  subscriptionId: row.subscription_id,
  userId: row.user_id,
  eventType: row.event_type,
  actorType: row.actor_type,
  actorUserId: row.actor_user_id,
  fromPlanCode: row.from_plan_code,
  toPlanCode: row.to_plan_code,
  fromStatus: row.from_status,
  toStatus: row.to_status,
  fromExpiresAt: row.from_expires_at,
  toExpiresAt: row.to_expires_at,
  reason: row.reason,
  occurredAt: row.occurred_at,
});

// bigint columns arrive as strings; amounts in paise stay far below Number.MAX_SAFE_INTEGER.
const toBilling = (row: BillingRow): BillingRecordView => ({
  id: row.id,
  subscriptionId: row.subscription_id,
  planCode: row.plan_code,
  recordType: row.record_type,
  status: row.status,
  provider: row.provider,
  currency: row.currency,
  amountMinor: Number(row.amount_minor),
  taxMinor: Number(row.tax_minor),
  refundedMinor: Number(row.refunded_minor),
  periodStart: row.period_start,
  periodEnd: row.period_end,
  description: row.description,
  occurredAt: row.occurred_at,
});

export class PgSubscriptionRepository implements SubscriptionRepository {
  constructor(private readonly db: SqlExecutor) {}

  async listPlans(): Promise<SubscriptionPlan[]> {
    const { rows } = await this.db.query<PlanRow>(
      `SELECT code, name, description, tier_rank, is_default, is_active FROM subscription_plans ORDER BY tier_rank`,
    );
    return rows.map(toPlan);
  }

  async userExists(userId: string): Promise<boolean> {
    const { rows } = await this.db.query(`SELECT 1 FROM users WHERE id = $1`, [userId]);
    return rows.length > 0;
  }

  async lockMember(userId: string): Promise<void> {
    await this.db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`subscription:${userId}`]);
  }

  async findLiveSubscriptions(userId: string): Promise<Subscription[]> {
    const { rows } = await this.db.query<SubscriptionRow>(
      `SELECT ${SUBSCRIPTION_COLUMNS} FROM user_subscriptions
        WHERE user_id = $1 AND status IN (${LIVE_STATUS_LIST})
        ORDER BY created_at, id`,
      [userId],
    );
    return rows.map(toSubscription);
  }

  async findLiveManagedSubscription(
    userId: string,
    options: { forUpdate?: boolean } = {},
  ): Promise<Subscription | null> {
    const { rows } = await this.db.query<SubscriptionRow>(
      `SELECT ${SUBSCRIPTION_COLUMNS} FROM user_subscriptions
        WHERE user_id = $1 AND provider = 'manual' AND status IN (${LIVE_STATUS_LIST})
        ${options.forUpdate ? 'FOR UPDATE' : ''}`,
      [userId],
    );
    return rows[0] ? toSubscription(rows[0]) : null;
  }

  async insertSubscription(input: NewSubscription): Promise<Subscription> {
    const { rows } = await this.db.query<SubscriptionRow>(
      `INSERT INTO user_subscriptions
         (user_id, plan_code, billing_period, grant_type, provider, starts_at, expires_at, granted_by, grant_note,
          replaces_subscription_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING ${SUBSCRIPTION_COLUMNS}`,
      [
        input.userId,
        input.planCode,
        input.billingPeriod,
        input.grantType,
        input.provider,
        input.startsAt,
        input.expiresAt,
        input.grantedBy,
        input.grantNote,
        input.replacesSubscriptionId,
      ],
    );
    return toSubscription(rows[0]!);
  }

  async updateSubscription(
    id: string,
    expectedStatus: SubscriptionStatus,
    patch: SubscriptionPatch,
  ): Promise<Subscription | null> {
    const columns: Record<string, unknown> = {
      status: patch.status,
      expires_at: patch.expiresAt,
      ended_at: patch.endedAt,
      revoked_at: patch.revokedAt,
      revoked_by: patch.revokedBy,
      revoke_reason: patch.revokeReason,
    };
    const sets: string[] = [];
    const values: unknown[] = [id, expectedStatus];
    for (const [column, value] of Object.entries(columns)) {
      if (value === undefined) continue;
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    }
    sets.push('updated_at = now()');
    const { rows } = await this.db.query<SubscriptionRow>(
      `UPDATE user_subscriptions SET ${sets.join(', ')}
        WHERE id = $1 AND status = $2
        RETURNING ${SUBSCRIPTION_COLUMNS}`,
      values,
    );
    return rows[0] ? toSubscription(rows[0]) : null;
  }

  async appendEvent(event: NewSubscriptionEvent): Promise<void> {
    // created_at uses clock_timestamp(), not the column default now() (fixed for the whole transaction), so events
    // written by one operation (e.g. 'superseded' then 'upgraded') keep their order in history.
    await this.db.query(
      `INSERT INTO subscription_events
         (subscription_id, user_id, event_type, actor_type, actor_user_id, from_plan_code, to_plan_code, from_status,
          to_status, from_expires_at, to_expires_at, reason, details, occurred_at, provider, provider_event_id,
          created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, clock_timestamp())`,
      [
        event.subscriptionId,
        event.userId,
        event.eventType,
        event.actorType,
        event.actorUserId,
        event.fromPlanCode ?? null,
        event.toPlanCode ?? null,
        event.fromStatus ?? null,
        event.toStatus ?? null,
        event.fromExpiresAt ?? null,
        event.toExpiresAt ?? null,
        event.reason ?? null,
        JSON.stringify(event.details ?? {}),
        event.occurredAt,
        event.provider ?? null,
        event.providerEventId ?? null,
      ],
    );
  }

  async insertComplimentaryBillingRecord(record: NewComplimentaryBillingRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO billing_records
         (user_id, subscription_id, plan_code, record_type, status, provider, currency, amount_minor, period_start,
          period_end, description, recorded_by, occurred_at)
       VALUES ($1, $2, $3, 'complimentary', 'succeeded', 'manual', 'INR', 0, $4, $5, $6, $7, $8)`,
      [
        record.userId,
        record.subscriptionId,
        record.planCode,
        record.periodStart,
        record.periodEnd,
        record.description,
        record.recordedBy,
        record.occurredAt,
      ],
    );
  }

  async claimElapsed(now: Date, limit: number): Promise<Subscription[]> {
    // An auto-renewing store subscription is normally renewed (or expired) by its provider's webhook, which can
    // arrive after the period ends. Access already stops at expires_at, but the terminal 'expired' transition and the
    // member's "plan has ended" notice wait PROVIDER_RENEWAL_WAIT for that webhook, so a slightly late renewal does
    // not end and restart the subscription.
    const { rows } = await this.db.query<SubscriptionRow>(
      `SELECT ${SUBSCRIPTION_COLUMNS} FROM user_subscriptions
        WHERE status IN (${LIVE_STATUS_LIST}) AND expires_at <= $1
          AND (provider = 'manual' OR NOT auto_renew OR expires_at <= $1 - make_interval(secs => $3::double precision))
        ORDER BY expires_at
        LIMIT $2
        FOR UPDATE SKIP LOCKED`,
      [now, limit, PROVIDER_RENEWAL_WAIT_MS / 1000],
    );
    return rows.map(toSubscription);
  }

  async listSubscriptions(userId: string): Promise<Subscription[]> {
    const { rows } = await this.db.query<SubscriptionRow>(
      `SELECT ${SUBSCRIPTION_COLUMNS} FROM user_subscriptions WHERE user_id = $1 ORDER BY created_at DESC, id`,
      [userId],
    );
    return rows.map(toSubscription);
  }

  async listEvents(userId: string, limit: number): Promise<SubscriptionEvent[]> {
    const { rows } = await this.db.query<EventRow>(
      `SELECT id, subscription_id, user_id, event_type, actor_type, actor_user_id, from_plan_code, to_plan_code,
              from_status, to_status, from_expires_at, to_expires_at, reason, occurred_at
         FROM subscription_events
        WHERE user_id = $1
        ORDER BY occurred_at DESC, created_at DESC
        LIMIT $2`,
      [userId, limit],
    );
    return rows.map(toEvent);
  }

  async listBillingRecords(userId: string, limit: number): Promise<BillingRecordView[]> {
    const { rows } = await this.db.query<BillingRow>(
      `SELECT id, subscription_id, plan_code, record_type, status, provider, currency, amount_minor, tax_minor,
              refunded_minor, period_start, period_end, description, occurred_at
         FROM billing_records
        WHERE user_id = $1
        ORDER BY occurred_at DESC, id
        LIMIT $2`,
      [userId, limit],
    );
    return rows.map(toBilling);
  }

  async listBillingRecordsPage(
    userId: string,
    limit: number,
    afterId: string | null,
  ): Promise<(BillingRecordView & { planName: string | null })[] | null> {
    // The cursor row is looked up under the same user_id, so another member's record id is never a valid cursor.
    // Comparing against the stored occurred_at keeps microsecond precision, which a client timestamp would lose.
    if (afterId !== null) {
      const { rowCount } = await this.db.query(`SELECT 1 FROM billing_records WHERE id = $1 AND user_id = $2`, [
        afterId,
        userId,
      ]);
      if (!rowCount) return null;
    }
    const { rows } = await this.db.query<BillingRow & { plan_name: string | null }>(
      `SELECT b.id, b.subscription_id, b.plan_code, b.record_type, b.status, b.provider, b.currency, b.amount_minor,
              b.tax_minor, b.refunded_minor, b.period_start, b.period_end, b.description, b.occurred_at,
              p.name AS plan_name
         FROM billing_records b
         LEFT JOIN subscription_plans p ON p.code = b.plan_code
        WHERE b.user_id = $1
          AND ($3::uuid IS NULL OR EXISTS (
                SELECT 1 FROM billing_records c
                 WHERE c.id = $3::uuid AND c.user_id = $1
                   AND (b.occurred_at < c.occurred_at OR (b.occurred_at = c.occurred_at AND b.id > c.id))))
        ORDER BY b.occurred_at DESC, b.id
        LIMIT $2`,
      [userId, limit, afterId],
    );
    return rows.map((row) => ({ ...toBilling(row), planName: row.plan_name }));
  }
}
