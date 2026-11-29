import { isUniqueViolation } from '../../../database/errors.js';
import type { SqlExecutor } from '../../../database/transaction.js';
import type {
  AccessRequestRecord,
  AccessRequestRepository,
  SubscriptionLifecycleRepository,
} from '../application/ports.js';
import type { AllowancePeriod } from '../domain/allowance.js';
import type { AccessRequestStatus, RecordedThresholdCrossing } from '../domain/lifecycle.js';
import type { Subscription } from '../domain/subscription.js';
import { SUBSCRIPTION_COLUMNS, toSubscription, type SubscriptionRow } from './pg-subscription-repository.js';

interface AccessRequestRow {
  id: string;
  user_id: string;
  requested_plan_code: string;
  requested_plan_name: string;
  current_plan_code: string;
  message: string | null;
  status: AccessRequestStatus;
  decided_by: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  subscription_id: string | null;
  created_at: Date;
  updated_at: Date;
  member_email: string;
  member_display_name: string;
}

const toAccessRequest = (row: AccessRequestRow): AccessRequestRecord => ({
  id: row.id,
  userId: row.user_id,
  requestedPlanCode: row.requested_plan_code,
  requestedPlanName: row.requested_plan_name,
  currentPlanCode: row.current_plan_code,
  message: row.message,
  status: row.status,
  decidedBy: row.decided_by,
  decidedAt: row.decided_at,
  decisionNote: row.decision_note,
  subscriptionId: row.subscription_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  member: { email: row.member_email, displayName: row.member_display_name },
});

const PENDING_INDEX = 'subscription_access_requests_one_pending_idx';

/** Selects one request (alias r) with its plan name and member; append WHERE/ORDER clauses. */
const SELECT_REQUEST = `
  SELECT r.id, r.user_id, r.requested_plan_code, p.name AS requested_plan_name, r.current_plan_code, r.message,
         r.status, r.decided_by, r.decided_at, r.decision_note, r.subscription_id, r.created_at, r.updated_at,
         u.email AS member_email, u.display_name AS member_display_name
    FROM subscription_access_requests r
    JOIN subscription_plans p ON p.code = r.requested_plan_code
    JOIN users u ON u.id = r.user_id`;

export class PgAccessRequestRepository implements AccessRequestRepository {
  constructor(private readonly db: SqlExecutor) {}

  async insert(input: {
    userId: string;
    requestedPlanCode: string;
    currentPlanCode: string;
    message: string | null;
  }): Promise<AccessRequestRecord | null> {
    // ON CONFLICT cannot target a partial index by name, and a failed INSERT would abort the surrounding transaction,
    // so a savepoint keeps the caller's transaction usable when the duplicate is detected.
    await this.db.query('SAVEPOINT access_request_insert');
    try {
      const { rows } = await this.db.query<{ id: string }>(
        `INSERT INTO subscription_access_requests (user_id, requested_plan_code, current_plan_code, message)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [input.userId, input.requestedPlanCode, input.currentPlanCode, input.message],
      );
      await this.db.query('RELEASE SAVEPOINT access_request_insert');
      return this.findById(rows[0]!.id);
    } catch (error) {
      await this.db.query('ROLLBACK TO SAVEPOINT access_request_insert');
      if (isUniqueViolation(error, PENDING_INDEX)) return null;
      throw error;
    }
  }

  async findPending(userId: string): Promise<AccessRequestRecord | null> {
    const { rows } = await this.db.query<AccessRequestRow>(
      `${SELECT_REQUEST} WHERE r.user_id = $1 AND r.status = 'pending'`,
      [userId],
    );
    return rows[0] ? toAccessRequest(rows[0]) : null;
  }

  async findById(id: string, options: { forUpdate?: boolean } = {}): Promise<AccessRequestRecord | null> {
    const { rows } = await this.db.query<AccessRequestRow>(
      `${SELECT_REQUEST} WHERE r.id = $1${options.forUpdate ? ' FOR UPDATE OF r' : ''}`,
      [id],
    );
    return rows[0] ? toAccessRequest(rows[0]) : null;
  }

  async listForMember(userId: string, limit: number): Promise<AccessRequestRecord[]> {
    const { rows } = await this.db.query<AccessRequestRow>(
      `${SELECT_REQUEST} WHERE r.user_id = $1 ORDER BY r.created_at DESC, r.id DESC LIMIT $2`,
      [userId, limit],
    );
    return rows.map(toAccessRequest);
  }

  async list(query: {
    status: AccessRequestStatus | null;
    limit: number;
    afterId: string | null;
  }): Promise<AccessRequestRecord[] | null> {
    if (query.afterId !== null) {
      const { rowCount } = await this.db.query(`SELECT 1 FROM subscription_access_requests WHERE id = $1`, [
        query.afterId,
      ]);
      if (!rowCount) return null;
    }
    // Comparing against the stored created_at keeps microsecond precision, which a client timestamp would lose.
    const { rows } = await this.db.query<AccessRequestRow>(
      `${SELECT_REQUEST}
        WHERE ($1::text IS NULL OR r.status = $1::text)
          AND ($3::uuid IS NULL OR EXISTS (
                SELECT 1 FROM subscription_access_requests c
                 WHERE c.id = $3::uuid
                   AND (r.created_at < c.created_at OR (r.created_at = c.created_at AND r.id < c.id))))
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT $2`,
      [query.status, query.limit, query.afterId],
    );
    return rows.map(toAccessRequest);
  }

  async decide(
    id: string,
    patch: {
      status: Exclude<AccessRequestStatus, 'pending'>;
      decidedBy: string | null;
      decisionNote: string | null;
      subscriptionId: string | null;
      userId?: string;
    },
  ): Promise<AccessRequestRecord | null> {
    const { rowCount } = await this.db.query(
      `UPDATE subscription_access_requests
          SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, subscription_id = $5,
              updated_at = now()
        WHERE id = $1 AND status = 'pending' AND ($6::uuid IS NULL OR user_id = $6::uuid)`,
      [id, patch.status, patch.decidedBy, patch.decisionNote, patch.subscriptionId, patch.userId ?? null],
    );
    return rowCount ? this.findById(id) : null;
  }
}

export class PgSubscriptionLifecycleRepository implements SubscriptionLifecycleRepository {
  constructor(private readonly db: SqlExecutor) {}

  async claimExpiringSoon(now: Date, until: Date, leadMs: number, limit: number): Promise<Subscription[]> {
    const { rows } = await this.db.query<SubscriptionRow>(
      `SELECT ${SUBSCRIPTION_COLUMNS} FROM user_subscriptions s
        WHERE s.status = 'active' AND NOT s.auto_renew
          AND s.expires_at > $1 AND s.expires_at <= $2
          AND s.expires_at - s.starts_at > make_interval(secs => $3::double precision)
          AND NOT EXISTS (
                SELECT 1 FROM subscription_expiry_reminders x
                 WHERE x.subscription_id = s.id AND x.expires_at = s.expires_at)
        ORDER BY s.expires_at
        LIMIT $4
        FOR UPDATE SKIP LOCKED`,
      [now, until, leadMs / 1000, limit],
    );
    return rows.map(toSubscription);
  }

  async recordExpiryReminder(subscriptionId: string, expiresAt: Date): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `INSERT INTO subscription_expiry_reminders (subscription_id, expires_at) VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [subscriptionId, expiresAt],
    );
    return (rowCount ?? 0) > 0;
  }

  async claimPendingWarnings(limit: number): Promise<RecordedThresholdCrossing[]> {
    const { rows } = await this.db.query<{
      user_id: string;
      period: AllowancePeriod;
      period_start: string;
      plan_code: string;
      threshold: number;
    }>(
      `SELECT user_id, period, to_char(period_start, 'YYYY-MM-DD') AS period_start, plan_code, threshold
         FROM ai_allowance_warning_deliveries
        WHERE notified_at IS NULL
        ORDER BY delivered_at
        LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    return rows.map((r) => ({
      userId: r.user_id,
      period: r.period,
      periodStart: r.period_start,
      planCode: r.plan_code,
      threshold: r.threshold,
    }));
  }

  async markWarningsNotified(crossings: readonly RecordedThresholdCrossing[]): Promise<void> {
    if (crossings.length === 0) return;
    await this.db.query(
      `UPDATE ai_allowance_warning_deliveries w SET notified_at = now()
         FROM unnest($1::uuid[], $2::text[], $3::date[], $4::smallint[], $5::text[])
              AS c(user_id, period, period_start, threshold, plan_code)
        WHERE w.user_id = c.user_id AND w.period = c.period AND w.period_start = c.period_start
          AND w.plan_code = c.plan_code AND w.threshold = c.threshold AND w.notified_at IS NULL`,
      [
        crossings.map((c) => c.userId),
        crossings.map((c) => c.period),
        crossings.map((c) => c.periodStart),
        crossings.map((c) => c.threshold),
        crossings.map((c) => c.planCode),
      ],
    );
  }
}
