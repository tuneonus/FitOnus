import type { SubscriptionStore } from '../domain/revenuecat.js';
import type { BillingPeriod, GrantType, Subscription, SubscriptionStatus } from '../domain/subscription.js';

export type WebhookOutcome = 'applied' | 'stale' | 'ignored';

/** A store product mapped to a FitOnus plan price (subscription_price_provider_products). */
export interface ProviderProduct {
  priceId: string;
  planCode: string;
  planName: string;
  billingPeriod: Exclude<BillingPeriod, 'custom'>;
  currency: string;
  amountMinor: number;
}

export interface NewProviderSubscription {
  userId: string;
  planCode: string;
  priceId: string;
  billingPeriod: Exclude<BillingPeriod, 'custom'>;
  grantType: Exclude<GrantType, 'complimentary'>;
  store: SubscriptionStore;
  providerSubscriptionId: string;
  providerCustomerId: string | null;
  status: SubscriptionStatus;
  startsAt: Date;
  expiresAt: Date;
  autoRenew: boolean;
  cancelledAt: Date | null;
  endedAt: Date | null;
  revokedAt: Date | null;
  revokeReason: string | null;
  replacesSubscriptionId: string | null;
  providerEventAt: Date;
}

export interface ProviderSubscriptionPatch {
  status: SubscriptionStatus;
  expiresAt: Date;
  autoRenew: boolean;
  cancelledAt: Date | null;
  endedAt: Date | null;
  revokedAt: Date | null;
  revokeReason: string | null;
  providerEventAt: Date;
}

export interface NewProviderPayment {
  userId: string;
  subscriptionId: string | null;
  planCode: string;
  priceId: string;
  store: SubscriptionStore;
  transactionId: string;
  currency: string;
  amountMinor: number;
  periodStart: Date | null;
  periodEnd: Date | null;
  description: string;
  metadata: Record<string, unknown>;
  occurredAt: Date;
}

export interface ProviderRefund {
  userId: string;
  subscriptionId: string | null;
  planCode: string;
  priceId: string;
  store: SubscriptionStore;
  /** The refunded payment's transaction id. */
  transactionId: string | null;
  currency: string | null;
  /** Null: refund the whole remaining amount of the payment. */
  amountMinor: number | null;
  description: string;
  metadata: Record<string, unknown>;
  occurredAt: Date;
}

/** Persistence for RevenueCat synchronisation. Every method runs inside the caller's unit of work. */
export interface RevenueCatSyncRepository {
  /**
   * Records a received webhook event as 'processing'. Returns false when it was already received (redelivery); a
   * concurrent delivery of the same event waits for the first transaction and then gets false.
   */
  claimEvent(input: {
    eventId: string;
    eventType: string;
    appId: string | null;
    providerUserId: string | null;
    environment: string | null;
    store: string | null;
    eventAt: Date;
  }): Promise<boolean>;
  finishEvent(
    eventId: string,
    result: {
      outcome: WebhookOutcome;
      reason: string | null;
      userId: string | null;
      subscriptionId: string | null;
    },
  ): Promise<void>;
  /** The first of `candidates` (in order) that is an existing user. */
  findFirstExistingUser(candidates: readonly string[]): Promise<string | null>;
  findProduct(store: SubscriptionStore, productId: string): Promise<ProviderProduct | null>;
  /** The newest row (any status) for this store subscription, with the time of the last provider event applied. */
  findLatestByProviderId(
    providerSubscriptionId: string,
  ): Promise<{ subscription: Subscription; providerEventAt: Date | null } | null>;
  insertSubscription(input: NewProviderSubscription): Promise<Subscription>;
  /** Applies the patch only while the row is still in `expectedStatus`; null when another transaction changed it. */
  updateSubscription(
    id: string,
    expectedStatus: SubscriptionStatus,
    patch: ProviderSubscriptionPatch,
  ): Promise<Subscription | null>;
  /** Moves the ordering marker of a terminal row forward (its state is never rewritten). */
  markProviderEvent(id: string, at: Date): Promise<void>;
  /** Inserts a payment; false when this transaction id is already recorded. */
  insertPayment(payment: NewProviderPayment): Promise<boolean>;
  /** Records a refund against its payment (when known) and updates the payment's refunded amount and status. */
  recordRefund(refund: ProviderRefund): Promise<void>;
  /** Voids the payment's newest refund after the store reversed it; false when there is none on record. */
  reverseRefund(input: { transactionId: string }): Promise<boolean>;
}
