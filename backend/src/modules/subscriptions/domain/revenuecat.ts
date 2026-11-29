/**
 * RevenueCat webhook rules (Monetization M08-B). Pure: no I/O, no clock.
 *
 * RevenueCat delivers each event at least once and in no guaranteed order. Every event carries the state of the
 * store subscription at `eventAt` (product, period end, renewal intent), so the newest applied event wins: an event
 * older than the state already applied to a subscription is recorded as stale and changes nothing. Billing history
 * (payments, refunds) is recorded whatever the order, keyed by the store's transaction id.
 */
import type { SubscriptionEventType, SubscriptionStatus } from './subscription.js';

/** Where a store subscription lives, as stored in user_subscriptions.store / billing_records.store. */
export type SubscriptionStore = 'play_store' | 'app_store' | 'web' | 'test_store';

/** RevenueCat `store` values this backend can map. Others (Amazon, Roku, promotional grants) are ignored. */
export const REVENUECAT_STORES: Readonly<Record<string, SubscriptionStore>> = {
  TEST_STORE: 'test_store',
  PLAY_STORE: 'play_store',
  APP_STORE: 'app_store',
  MAC_APP_STORE: 'app_store',
  RC_BILLING: 'web',
  STRIPE: 'web',
  PADDLE: 'web',
};

/** The fields of a RevenueCat event this backend uses (see the interface schema for the wire names). */
export interface RevenueCatEvent {
  id: string;
  type: string;
  eventAt: Date;
  /** RevenueCat's public id of the dashboard app (store configuration) the event belongs to; absent on some events. */
  appId: string | null;
  appUserId: string | null;
  originalAppUserId: string | null;
  aliases: string[];
  productId: string | null;
  newProductId: string | null;
  periodType: string | null;
  purchasedAt: Date | null;
  expirationAt: Date | null;
  gracePeriodExpirationAt: Date | null;
  environment: string | null;
  store: string | null;
  transactionId: string | null;
  originalTransactionId: string | null;
  /** Price in the purchase currency (negative for a refund); null when RevenueCat does not know it. */
  priceInPurchasedCurrency: number | null;
  currency: string | null;
  cancelReason: string | null;
  expirationReason: string | null;
}

/**
 * Google Play subscriptions with base plans arrive as `<subscription id>:<base plan id>` (for example
 * `fitonus_plus:monthly`). Products set up in RevenueCat before base plans existed (February 2023) arrive as the bare
 * subscription id, which cannot say which base plan (period) was bought, so they are never mapped.
 */
export function parsePlayProductId(productId: string): { subscriptionId: string; basePlanId: string } | null {
  const match = /^([a-z0-9][a-z0-9_.]*):([a-z0-9][a-z0-9-]*)$/.exec(productId);
  return match ? { subscriptionId: match[1]!, basePlanId: match[2]! } : null;
}

/**
 * Event types that describe a store subscription's state. Anything else (TEST, TRANSFER, NON_RENEWING_PURCHASE,
 * TEMPORARY_ENTITLEMENT_GRANT, INVOICE_ISSUANCE, ...) is acknowledged and ignored.
 */
export type RevenueCatChange =
  'activate' | 'cancel' | 'refund' | 'billing_issue' | 'expire' | 'pause_scheduled' | 'product_change';

/** RevenueCat sends a refund as CANCELLATION with cancel_reason CUSTOMER_SUPPORT and a negative price. */
export const isRefund = (event: RevenueCatEvent): boolean =>
  event.type === 'CANCELLATION' &&
  (event.cancelReason === 'CUSTOMER_SUPPORT' || (event.priceInPurchasedCurrency ?? 0) < 0);

export function classifyRevenueCatEvent(event: RevenueCatEvent): RevenueCatChange | null {
  switch (event.type) {
    case 'INITIAL_PURCHASE':
    case 'RENEWAL':
    case 'UNCANCELLATION':
    case 'SUBSCRIPTION_EXTENDED':
    case 'REFUND_REVERSED':
      return 'activate';
    case 'CANCELLATION':
      return isRefund(event) ? 'refund' : 'cancel';
    case 'BILLING_ISSUE':
      return 'billing_issue';
    case 'EXPIRATION':
      return 'expire';
    case 'SUBSCRIPTION_PAUSED':
      return 'pause_scheduled';
    case 'PRODUCT_CHANGE':
      return 'product_change';
    default:
      return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * FitOnus user ids the event may belong to, most specific first. The app configures RevenueCat with users.id and
 * never anonymously, so app_user_id is normally the member; original_app_user_id and aliases cover an id RevenueCat
 * merged. Anonymous ids ($RCAnonymousID:...) and anything that is not a UUID are never candidates.
 */
export function userIdCandidates(event: RevenueCatEvent): string[] {
  const ids = [event.appUserId, event.originalAppUserId, ...event.aliases];
  const out: string[] = [];
  for (const id of ids) {
    if (!id || !UUID.test(id)) continue;
    const normalised = id.toLowerCase();
    if (!out.includes(normalised)) out.push(normalised);
  }
  return out;
}

/** The store subscription's stable id: original_transaction_id (kept across renewals), else transaction_id. */
export const providerSubscriptionKey = (event: RevenueCatEvent): string | null =>
  event.originalTransactionId || event.transactionId || null;

/**
 * Converts a decimal amount in `currency` to integer minor units (paise for INR) using the currency's ISO 4217
 * exponent. Null when the amount or currency is unknown or invalid.
 */
export function toMinorUnits(amount: number | null, currency: string | null): number | null {
  if (amount === null || !Number.isFinite(amount) || !currency || !/^[A-Z]{3}$/.test(currency)) return null;
  let digits: number;
  try {
    digits =
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ??
      2;
  } catch {
    return null;
  }
  return Math.round(Math.abs(amount) * 10 ** digits);
}

/** The parts of a store subscription's state an event can change. */
export interface ProviderState {
  status: SubscriptionStatus;
  expiresAt: Date;
  autoRenew: boolean;
  cancelledAt: Date | null;
}

export interface DesiredState extends ProviderState {
  /** The subscription_events type recorded for this change. */
  eventType: SubscriptionEventType;
  reason: string | null;
}

const LIVE: readonly SubscriptionStatus[] = ['active', 'in_grace_period', 'on_hold', 'paused'];

/**
 * The state the event says the store subscription is in. `current` is the live row for the same store
 * subscription, if any (fields the event does not carry are kept from it). Returns null when the event cannot be
 * applied: product changes are informational (the plan moves when the store reports the new product), and an event
 * without a period end has nothing to apply to a subscription this backend has never seen.
 */
export function desiredState(
  change: RevenueCatChange,
  event: RevenueCatEvent,
  current: ProviderState | null,
): DesiredState | null {
  if (change === 'product_change') return null;
  const expiresAt = event.expirationAt ?? current?.expiresAt ?? null;
  if (!expiresAt) return null;
  const liveStatus = current && LIVE.includes(current.status) ? current.status : 'active';

  switch (change) {
    case 'activate': {
      // Extensions and refund reversals do not change the member's renewal choice; a purchase or renewal means the
      // subscription renews, and an uncancellation turns renewal back on.
      const keep = event.type === 'SUBSCRIPTION_EXTENDED' || event.type === 'REFUND_REVERSED';
      const autoRenew = keep ? (current?.autoRenew ?? true) : true;
      return {
        status: 'active',
        expiresAt,
        autoRenew,
        cancelledAt: autoRenew ? null : (current?.cancelledAt ?? null),
        eventType: ACTIVATE_EVENT_TYPES[event.type] ?? 'renewed',
        reason: null,
      };
    }
    case 'cancel':
      // Renewal is off; access continues until the period (or grace period) ends.
      return {
        status: liveStatus,
        expiresAt,
        autoRenew: false,
        cancelledAt: event.eventAt,
        eventType: 'cancelled',
        reason: event.cancelReason,
      };
    case 'refund':
      // A refunded period grants no access: the subscription is revoked now. A later renewal or a reversal starts
      // access again.
      return {
        status: 'revoked',
        expiresAt: current?.expiresAt ?? expiresAt,
        autoRenew: false,
        cancelledAt: current?.cancelledAt ?? event.eventAt,
        eventType: 'refunded',
        reason: event.cancelReason ?? 'Refunded',
      };
    case 'billing_issue': {
      // With a store grace period access continues until it ends; without one the subscription is on hold (no
      // access) until the store recovers the payment (RENEWAL) or gives up (EXPIRATION).
      const grace = event.gracePeriodExpirationAt;
      const inGrace = grace !== null && grace.getTime() > event.eventAt.getTime();
      const autoRenew = current ? current.autoRenew : true;
      return {
        status: inGrace ? 'in_grace_period' : 'on_hold',
        expiresAt: inGrace && grace.getTime() > expiresAt.getTime() ? grace : expiresAt,
        autoRenew,
        cancelledAt: autoRenew ? null : (current?.cancelledAt ?? null),
        eventType: inGrace ? 'grace_period_started' : 'on_hold',
        reason: 'Billing issue',
      };
    }
    case 'expire':
      return {
        status: 'expired',
        expiresAt,
        autoRenew: false,
        cancelledAt: current?.cancelledAt ?? null,
        eventType: 'expired',
        reason: event.expirationReason,
      };
    case 'pause_scheduled':
      // Google Play: the pause starts when the current period ends. Access is kept until then; the subscription
      // does not renew (EXPIRATION, then RENEWAL when it resumes).
      return {
        status: liveStatus,
        expiresAt,
        autoRenew: false,
        cancelledAt: current?.cancelledAt ?? null,
        eventType: 'paused',
        reason: 'Pause scheduled for the end of the current period',
      };
  }
}

const ACTIVATE_EVENT_TYPES: Readonly<Record<string, SubscriptionEventType>> = {
  INITIAL_PURCHASE: 'purchased',
  RENEWAL: 'renewed',
  UNCANCELLATION: 'uncancelled',
  SUBSCRIPTION_EXTENDED: 'extended',
  REFUND_REVERSED: 'resumed',
};

/** Live statuses an event leaves the subscription in grant or keep it live; the rest end it. */
export const isLiveState = (status: SubscriptionStatus): boolean => LIVE.includes(status);
