import type { SqlExecutor } from '../../../database/transaction.js';
import type {
  NewProviderPayment,
  NewProviderSubscription,
  ProviderProduct,
  ProviderRefund,
  ProviderSubscriptionPatch,
  RevenueCatSyncRepository,
  WebhookOutcome,
} from '../application/revenuecat-ports.js';
import type { SubscriptionStore } from '../domain/revenuecat.js';
import type { Subscription, SubscriptionStatus } from '../domain/subscription.js';
import { SUBSCRIPTION_COLUMNS, toSubscription, type SubscriptionRow } from './pg-subscription-repository.js';

const PROVIDER = 'revenuecat';
const clip = (value: string | null, max: number): string | null =>
  value === null ? null : value.slice(0, max);

export class PgRevenueCatSyncRepository implements RevenueCatSyncRepository {
  constructor(private readonly db: SqlExecutor) {}

  async claimEvent(input: {
    eventId: string;
    eventType: string;
    appId: string | null;
    providerUserId: string | null;
    environment: string | null;
    store: string | null;
    eventAt: Date;
  }): Promise<boolean> {
    // The primary key makes a concurrent duplicate wait for the first delivery's transaction; it then inserts
    // nothing. A failed delivery rolls this row back, so RevenueCat's retry is processed again.
    const { rowCount } = await this.db.query(
      `INSERT INTO subscription_provider_webhook_events
         (provider, event_id, event_type, provider_user_id, environment, store, event_at, app_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (provider, event_id) DO NOTHING`,
      [
        PROVIDER,
        input.eventId,
        clip(input.eventType, 100),
        clip(input.providerUserId, 200),
        clip(input.environment, 50),
        clip(input.store, 50),
        input.eventAt,
        clip(input.appId, 200),
      ],
    );
    return (rowCount ?? 0) > 0;
  }

  async finishEvent(
    eventId: string,
    result: {
      outcome: WebhookOutcome;
      reason: string | null;
      userId: string | null;
      subscriptionId: string | null;
    },
  ): Promise<void> {
    await this.db.query(
      `UPDATE subscription_provider_webhook_events
          SET outcome = $3, outcome_reason = $4, user_id = $5, subscription_id = $6, processed_at = now()
        WHERE provider = $1 AND event_id = $2`,
      [PROVIDER, eventId, result.outcome, clip(result.reason, 200), result.userId, result.subscriptionId],
    );
  }

  async findFirstExistingUser(candidates: readonly string[]): Promise<string | null> {
    if (candidates.length === 0) return null;
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT u.id FROM unnest($1::uuid[]) WITH ORDINALITY AS c(id, ord)
         JOIN users u ON u.id = c.id
        ORDER BY c.ord
        LIMIT 1`,
      [candidates],
    );
    return rows[0]?.id ?? null;
  }

  async findProduct(store: SubscriptionStore, productId: string): Promise<ProviderProduct | null> {
    const { rows } = await this.db.query<{
      price_id: string;
      plan_code: string;
      plan_name: string;
      billing_period: ProviderProduct['billingPeriod'];
      currency: string;
      amount_minor: string;
    }>(
      `SELECT pr.id AS price_id, pr.plan_code, pl.name AS plan_name, pr.billing_period, pr.currency, pr.amount_minor
         FROM subscription_price_provider_products m
         JOIN subscription_plan_prices pr ON pr.id = m.price_id
         JOIN subscription_plans pl ON pl.code = pr.plan_code
        WHERE m.provider = $1 AND COALESCE(m.store, '') = $2 AND m.provider_product_id = $3`,
      [PROVIDER, store, productId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      priceId: row.price_id,
      planCode: row.plan_code,
      planName: row.plan_name,
      billingPeriod: row.billing_period,
      currency: row.currency,
      amountMinor: Number(row.amount_minor),
    };
  }

  async findLatestByProviderId(
    providerSubscriptionId: string,
  ): Promise<{ subscription: Subscription; providerEventAt: Date | null } | null> {
    const { rows } = await this.db.query<SubscriptionRow & { provider_event_at: Date | null }>(
      `SELECT ${SUBSCRIPTION_COLUMNS}, provider_event_at FROM user_subscriptions
        WHERE provider = $1 AND provider_subscription_id = $2
        ORDER BY created_at DESC, id
        LIMIT 1
        FOR UPDATE`,
      [PROVIDER, providerSubscriptionId],
    );
    const row = rows[0];
    return row ? { subscription: toSubscription(row), providerEventAt: row.provider_event_at } : null;
  }

  async insertSubscription(input: NewProviderSubscription): Promise<Subscription> {
    const { rows } = await this.db.query<SubscriptionRow>(
      `INSERT INTO user_subscriptions
         (user_id, plan_code, price_id, billing_period, grant_type, provider, store, provider_subscription_id,
          provider_customer_id, status, starts_at, expires_at, auto_renew, cancelled_at, ended_at, revoked_at,
          revoke_reason, replaces_subscription_id, provider_event_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       RETURNING ${SUBSCRIPTION_COLUMNS}`,
      [
        input.userId,
        input.planCode,
        input.priceId,
        input.billingPeriod,
        input.grantType,
        PROVIDER,
        input.store,
        input.providerSubscriptionId,
        clip(input.providerCustomerId, 200),
        input.status,
        input.startsAt,
        input.expiresAt,
        input.autoRenew,
        input.cancelledAt,
        input.endedAt,
        input.revokedAt,
        input.revokeReason,
        input.replacesSubscriptionId,
        input.providerEventAt,
      ],
    );
    return toSubscription(rows[0]!);
  }

  async updateSubscription(
    id: string,
    expectedStatus: SubscriptionStatus,
    patch: ProviderSubscriptionPatch,
  ): Promise<Subscription | null> {
    const { rows } = await this.db.query<SubscriptionRow>(
      `UPDATE user_subscriptions
          SET status = $3, expires_at = $4, auto_renew = $5, cancelled_at = $6, ended_at = $7, revoked_at = $8,
              revoke_reason = $9, provider_event_at = $10, updated_at = now()
        WHERE id = $1 AND status = $2
        RETURNING ${SUBSCRIPTION_COLUMNS}`,
      [
        id,
        expectedStatus,
        patch.status,
        patch.expiresAt,
        patch.autoRenew,
        patch.cancelledAt,
        patch.endedAt,
        patch.revokedAt,
        patch.revokeReason,
        patch.providerEventAt,
      ],
    );
    return rows[0] ? toSubscription(rows[0]) : null;
  }

  async markProviderEvent(id: string, at: Date): Promise<void> {
    await this.db.query(
      `UPDATE user_subscriptions SET provider_event_at = GREATEST(COALESCE(provider_event_at, $2), $2), updated_at = now()
        WHERE id = $1`,
      [id, at],
    );
  }

  async insertPayment(payment: NewProviderPayment): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `INSERT INTO billing_records
         (user_id, subscription_id, plan_code, price_id, record_type, status, provider, store, provider_transaction_id,
          currency, amount_minor, period_start, period_end, description, metadata, occurred_at)
       VALUES ($1, $2, $3, $4, 'payment', 'succeeded', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (provider, provider_transaction_id) WHERE provider_transaction_id IS NOT NULL DO NOTHING`,
      [
        payment.userId,
        payment.subscriptionId,
        payment.planCode,
        payment.priceId,
        PROVIDER,
        payment.store,
        clip(payment.transactionId, 200),
        payment.currency,
        payment.amountMinor,
        payment.periodStart,
        payment.periodEnd,
        payment.description,
        JSON.stringify(payment.metadata),
        payment.occurredAt,
      ],
    );
    return (rowCount ?? 0) > 0;
  }

  async recordRefund(refund: ProviderRefund): Promise<void> {
    // The refunded payment, when it is on record. Its refunded amount never exceeds what was paid.
    const payment = refund.transactionId
      ? (
          await this.db.query<{ id: string; amount_minor: string; refunded_minor: string; currency: string }>(
            `SELECT id, amount_minor, refunded_minor, currency FROM billing_records
              WHERE provider = $1 AND provider_transaction_id = $2 AND record_type = 'payment'
              FOR UPDATE`,
            [PROVIDER, refund.transactionId],
          )
        ).rows[0]
      : undefined;
    const remaining = payment ? Number(payment.amount_minor) - Number(payment.refunded_minor) : null;
    let amount = refund.amountMinor ?? remaining ?? 0;
    if (remaining !== null) amount = Math.min(amount, remaining);
    const currency = refund.currency ?? payment?.currency ?? 'INR';

    await this.db.query(
      `INSERT INTO billing_records
         (user_id, subscription_id, plan_code, price_id, related_record_id, record_type, status, provider, store,
          currency, amount_minor, description, metadata, occurred_at)
       VALUES ($1, $2, $3, $4, $5, 'refund', 'succeeded', $6, $7, $8, $9, $10, $11, $12)`,
      [
        refund.userId,
        refund.subscriptionId,
        refund.planCode,
        refund.priceId,
        payment?.id ?? null,
        PROVIDER,
        refund.store,
        currency,
        amount,
        refund.description,
        JSON.stringify(refund.metadata),
        refund.occurredAt,
      ],
    );
    if (payment && amount > 0) {
      await this.db.query(
        `UPDATE billing_records
            SET refunded_minor = refunded_minor + $2,
                status = CASE WHEN refunded_minor + $2 >= amount_minor THEN 'refunded' ELSE 'partially_refunded' END,
                updated_at = now()
          WHERE id = $1`,
        [payment.id, amount],
      );
    }
  }

  async reverseRefund(input: { transactionId: string }): Promise<boolean> {
    // The newest refund of the payment is voided and the payment's refunded amount recomputed from the refunds that
    // still stand, so history shows the refund was undone rather than a second payment.
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT id FROM billing_records
        WHERE provider = $1 AND provider_transaction_id = $2 AND record_type = 'payment'
        FOR UPDATE`,
      [PROVIDER, input.transactionId],
    );
    const paymentId = rows[0]?.id;
    if (!paymentId) return false;
    const { rowCount } = await this.db.query(
      `UPDATE billing_records SET status = 'void', updated_at = now()
        WHERE id = (SELECT id FROM billing_records
                     WHERE related_record_id = $1 AND record_type = 'refund' AND status <> 'void'
                     ORDER BY occurred_at DESC, created_at DESC LIMIT 1)`,
      [paymentId],
    );
    if (!rowCount) return false;
    await this.db.query(
      `UPDATE billing_records p
          SET refunded_minor = LEAST(p.amount_minor, r.total),
              status = CASE WHEN r.total = 0 THEN 'succeeded'
                            WHEN r.total >= p.amount_minor THEN 'refunded' ELSE 'partially_refunded' END,
              updated_at = now()
         FROM (SELECT COALESCE(sum(amount_minor), 0) AS total FROM billing_records
                WHERE related_record_id = $1 AND record_type = 'refund' AND status <> 'void') r
        WHERE p.id = $1`,
      [paymentId],
    );
    return true;
  }
}
