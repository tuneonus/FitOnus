import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { conflict } from '../../../../shared/errors/app-error.js';
import { expiredNotice } from '../../domain/lifecycle.js';
import {
  REVENUECAT_STORES,
  classifyRevenueCatEvent,
  desiredState,
  isLiveState,
  parsePlayProductId,
  providerSubscriptionKey,
  toMinorUnits,
  userIdCandidates,
  type DesiredState,
  type RevenueCatChange,
  type RevenueCatEvent,
  type SubscriptionStore,
} from '../../domain/revenuecat.js';
import { classifyPlanChange, isLive, type Subscription } from '../../domain/subscription.js';
import type { Clock, SubscriptionNoticePort, SubscriptionRepository } from '../ports.js';
import type {
  ProviderProduct,
  ProviderSubscriptionPatch,
  RevenueCatSyncRepository,
  WebhookOutcome,
} from '../revenuecat-ports.js';
import { fallbackOnEnd } from '../services/subscription-lifecycle.js';

export interface RevenueCatWebhookLogger {
  warn(obj: object, msg: string): void;
}

export interface RevenueCatWebhookDeps {
  repo: SubscriptionRepository;
  sync: RevenueCatSyncRepository;
  uow: UnitOfWork;
  /** Upper-case RevenueCat environments accepted (development: SANDBOX). */
  environments: readonly string[];
  /** Upper-case RevenueCat stores accepted (development: TEST_STORE, PLAY_STORE). */
  stores: readonly string[];
  /**
   * RevenueCat app ids (event `app_id`) accepted. Empty: any app of the project. Set, an event from another app, or
   * one without an app id, is ignored, so a second app in the same project (another package) never changes members.
   */
  appIds?: readonly string[];
  clock?: Clock;
  notices?: SubscriptionNoticePort;
  logger?: RevenueCatWebhookLogger;
}

export interface RevenueCatWebhookResult {
  /** 'duplicate': this event id was already received; nothing was done again. */
  outcome: WebhookOutcome | 'duplicate';
  reason: string | null;
  subscriptionId: string | null;
}

interface Processed {
  outcome: WebhookOutcome;
  reason: string | null;
  userId: string | null;
  subscriptionId: string | null;
}

const ignored = (
  reason: string,
  userId: string | null = null,
  subscriptionId: string | null = null,
): Processed => ({
  outcome: 'ignored',
  reason,
  userId,
  subscriptionId,
});

/** Reasons that point at a configuration or identity problem someone should look at. */
const WARN_REASONS = new Set([
  'unknown_user',
  'unknown_product',
  'belongs_to_another_member',
  'transfer_not_supported',
  'app_not_accepted',
  'play_product_without_base_plan',
]);

/**
 * Applies one RevenueCat webhook event to the member's store subscription and billing history (Monetization M08-B).
 *
 * One transaction per event: the event id is claimed in the webhook ledger first (a redelivery is a no-op), the
 * member is locked (serialised with administrator changes and other events), the store subscription's newest row is
 * row-locked, and the change, its subscription event, billing records and any "plan has ended" notice are written
 * together. If anything fails the whole transaction rolls back, including the ledger row, and RevenueCat retries.
 *
 * Ordering: the newest provider event applied to a store subscription is kept on its row. An older event is
 * recorded as stale and changes no state, but its payment or refund is still written to billing history.
 *
 * Overlap: a store subscription is a row of its own next to any complimentary grant; nothing here changes the grant.
 * Entitlement resolves to the better of the two (domain/entitlement.ts), so a purchase never shortens a grant and a
 * lapsed purchase falls back to a grant that is still valid.
 */
export class ProcessRevenueCatEventUseCase {
  private readonly clock: Clock;

  constructor(private readonly deps: RevenueCatWebhookDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  execute(event: RevenueCatEvent): Promise<RevenueCatWebhookResult> {
    return this.deps.uow.run(async () => {
      const claimed = await this.deps.sync.claimEvent({
        eventId: event.id,
        eventType: event.type,
        appId: event.appId,
        providerUserId: event.appUserId,
        environment: event.environment,
        store: event.store,
        eventAt: event.eventAt,
      });
      if (!claimed) return { outcome: 'duplicate', reason: null, subscriptionId: null };

      const result = await this.process(event);
      await this.deps.sync.finishEvent(event.id, result);
      if (result.reason && WARN_REASONS.has(result.reason)) {
        this.deps.logger?.warn(
          { eventId: event.id, eventType: event.type, reason: result.reason, productId: event.productId },
          'RevenueCat event could not be applied',
        );
      }
      return { outcome: result.outcome, reason: result.reason, subscriptionId: result.subscriptionId };
    });
  }

  private async process(event: RevenueCatEvent): Promise<Processed> {
    if (event.type === 'TEST') return ignored('test_event');
    const appIds = this.deps.appIds ?? [];
    if (appIds.length > 0 && (!event.appId || !appIds.includes(event.appId))) return ignored('app_not_accepted');
    if (!this.deps.environments.includes((event.environment ?? '').toUpperCase())) {
      return ignored('environment_not_accepted');
    }
    const rawStore = (event.store ?? '').toUpperCase();
    if (!this.deps.stores.includes(rawStore)) return ignored('store_not_accepted');
    const store = REVENUECAT_STORES[rawStore];
    if (!store) return ignored('store_not_supported');

    const change = classifyRevenueCatEvent(event);
    if (!change)
      return ignored(event.type === 'TRANSFER' ? 'transfer_not_supported' : 'unsupported_event_type');

    const userId = await this.deps.sync.findFirstExistingUser(userIdCandidates(event));
    if (!userId) return ignored('unknown_user');
    const key = providerSubscriptionKey(event);
    if (!key) return ignored('missing_transaction_id', userId);
    const product = event.productId ? await this.deps.sync.findProduct(store, event.productId) : null;
    if (!product) {
      // A Play product without a base plan was set up the pre-2023 way; only `<subscription>:<base plan>` is mapped.
      const legacyPlay = store === 'play_store' && !!event.productId && !parsePlayProductId(event.productId);
      return ignored(legacyPlay ? 'play_product_without_base_plan' : 'unknown_product', userId);
    }

    await this.deps.repo.lockMember(userId);
    const latest = await this.deps.sync.findLatestByProviderId(key);
    if (latest && latest.subscription.userId !== userId) {
      // The store subscription is already another member's. RevenueCat is set to keep purchases with their original
      // app user id, so this is a transfer this backend does not perform.
      return ignored('belongs_to_another_member', userId, null);
    }

    const ctx: Context = { event, change, userId, key, product, store };
    if (latest?.providerEventAt && event.eventAt.getTime() < latest.providerEventAt.getTime()) {
      await this.recordBilling(ctx, latest.subscription.id);
      return {
        outcome: 'stale',
        reason: 'older_than_applied_state',
        userId,
        subscriptionId: latest.subscription.id,
      };
    }

    const current = latest && isLive(latest.subscription.status) ? latest.subscription : null;
    const desired = desiredState(change, event, current);
    if (!desired) {
      return ignored(
        change === 'product_change' ? 'product_change_pending' : 'missing_expiration',
        userId,
        current?.id,
      );
    }

    let subscriptionId: string | null;
    if (current) {
      subscriptionId = await this.applyToLive(ctx, current, desired);
    } else {
      subscriptionId = await this.applyWithoutLive(ctx, latest?.subscription ?? null, desired);
    }
    await this.recordBilling(ctx, subscriptionId ?? latest?.subscription.id ?? null);
    if (!subscriptionId) return ignored('invalid_period', userId);
    return { outcome: 'applied', reason: null, userId, subscriptionId };
  }

  /** The store subscription has a live row: update it, or replace it when the event reports another product. */
  private async applyToLive(ctx: Context, current: Subscription, desired: DesiredState): Promise<string> {
    const { event, product } = ctx;
    const productChanged = current.planCode !== product.planCode || current.priceId !== product.priceId;

    if (productChanged && isLiveState(desired.status)) {
      const startsAt = this.startOf(event, desired.expiresAt);
      if (!startsAt) return current.id;
      const superseded = this.changed(
        await this.deps.sync.updateSubscription(current.id, current.status, {
          ...this.keep(current),
          status: 'superseded',
          endedAt: event.eventAt,
          providerEventAt: event.eventAt,
        }),
      );
      const next = await this.insert(ctx, desired, startsAt, superseded.id);
      const plans = await this.deps.repo.listPlans();
      const from = plans.find((p) => p.code === current.planCode);
      const to = plans.find((p) => p.code === product.planCode);
      const direction = from && to ? classifyPlanChange(from, to) : 'same';
      await this.deps.repo.appendEvent({
        ...this.eventBase(ctx, current.id),
        eventType: 'superseded',
        fromPlanCode: current.planCode,
        toPlanCode: product.planCode,
        fromStatus: current.status,
        toStatus: 'superseded',
        fromExpiresAt: current.expiresAt,
        details: { replacedBy: next.id, productId: event.productId },
      });
      await this.deps.repo.appendEvent({
        ...this.eventBase(ctx, next.id),
        eventType:
          direction === 'upgrade' ? 'upgraded' : direction === 'downgrade' ? 'downgraded' : desired.eventType,
        fromPlanCode: current.planCode,
        toPlanCode: product.planCode,
        toStatus: next.status,
        fromExpiresAt: current.expiresAt,
        toExpiresAt: next.expiresAt,
        reason: desired.reason,
        details: { replaces: current.id, productId: event.productId, billingPeriod: product.billingPeriod },
        provider: 'revenuecat',
        providerEventId: event.id,
      });
      return next.id;
    }

    const expiresAt =
      desired.expiresAt.getTime() > current.startsAt.getTime() ? desired.expiresAt : current.expiresAt;
    const updated = this.changed(
      await this.deps.sync.updateSubscription(
        current.id,
        current.status,
        this.patch(event, { ...desired, expiresAt }),
      ),
    );
    await this.deps.repo.appendEvent({
      ...this.eventBase(ctx, current.id),
      eventType: desired.eventType,
      fromPlanCode: current.planCode,
      toPlanCode: updated.planCode,
      fromStatus: current.status,
      toStatus: updated.status,
      fromExpiresAt: current.expiresAt,
      toExpiresAt: updated.expiresAt,
      reason: desired.reason,
      details: { productId: event.productId, autoRenew: updated.autoRenew },
      provider: 'revenuecat',
      providerEventId: event.id,
    });
    if (!isLive(updated.status)) await this.noticeEnded(current);
    return updated.id;
  }

  /**
   * No live row: the first event of a new store subscription, an event that arrived before its purchase, or a
   * subscription that lapsed (expired by the sweep or the store) and is now renewed again. Terminal rows are never
   * rewritten: a renewal of a lapsed subscription creates a new row that replaces it.
   */
  private async applyWithoutLive(
    ctx: Context,
    previous: Subscription | null,
    desired: DesiredState,
  ): Promise<string | null> {
    const { event } = ctx;
    if (!isLiveState(desired.status) && previous) {
      // Already ended (for example expired by the sweep, then the store's EXPIRATION arrives). Only the ordering
      // marker moves forward, so older events stay stale.
      await this.deps.sync.markProviderEvent(previous.id, event.eventAt);
      return previous.id;
    }
    const startsAt = this.startOf(event, desired.expiresAt);
    if (!startsAt) return null;
    // An event that ends a subscription this backend never saw (its purchase event is still on the way) is stored
    // as an ended row, so the late purchase event is recognised as older and does not grant access.
    const created = await this.insert(ctx, desired, startsAt, previous?.id ?? null);
    await this.deps.repo.appendEvent({
      ...this.eventBase(ctx, created.id),
      eventType: desired.eventType,
      fromPlanCode: previous?.planCode ?? null,
      toPlanCode: created.planCode,
      fromStatus: previous?.status ?? null,
      toStatus: created.status,
      fromExpiresAt: previous?.expiresAt ?? null,
      toExpiresAt: created.expiresAt,
      reason: desired.reason,
      details: {
        productId: event.productId,
        billingPeriod: ctx.product.billingPeriod,
        ...(previous ? { replaces: previous.id } : {}),
      },
      provider: 'revenuecat',
      providerEventId: event.id,
    });
    return created.id;
  }

  private insert(ctx: Context, desired: DesiredState, startsAt: Date, replaces: string | null) {
    const { event, product } = ctx;
    const patch = this.patch(event, desired);
    return this.deps.sync.insertSubscription({
      userId: ctx.userId,
      planCode: product.planCode,
      priceId: product.priceId,
      billingPeriod: product.billingPeriod,
      grantType: event.periodType === 'TRIAL' ? 'trial' : 'paid',
      store: ctx.store,
      providerSubscriptionId: ctx.key,
      providerCustomerId: event.appUserId,
      startsAt,
      replacesSubscriptionId: replaces,
      ...patch,
    });
  }

  /** Columns for a desired state. Ended rows get their end; a revoked (refunded) row its revocation. */
  private patch(event: RevenueCatEvent, desired: DesiredState): ProviderSubscriptionPatch {
    const live = isLiveState(desired.status);
    const revoked = desired.status === 'revoked';
    const endedAt = live
      ? null
      : revoked || desired.expiresAt.getTime() > event.eventAt.getTime()
        ? event.eventAt
        : desired.expiresAt;
    return {
      status: desired.status,
      expiresAt: desired.expiresAt,
      autoRenew: desired.autoRenew,
      cancelledAt: desired.cancelledAt,
      endedAt,
      revokedAt: revoked ? event.eventAt : null,
      revokeReason: revoked ? `Refunded by the store (${desired.reason ?? 'refund'})`.slice(0, 500) : null,
      providerEventAt: event.eventAt,
    };
  }

  private keep(current: Subscription): Omit<ProviderSubscriptionPatch, 'providerEventAt'> {
    return {
      status: current.status,
      expiresAt: current.expiresAt,
      autoRenew: current.autoRenew,
      cancelledAt: current.cancelledAt,
      endedAt: current.endedAt,
      revokedAt: current.revokedAt,
      revokeReason: current.revokeReason,
    };
  }

  /** When a new row's validity starts; null when the event's period is not a valid window. */
  private startOf(event: RevenueCatEvent, expiresAt: Date): Date | null {
    const startsAt = event.purchasedAt ?? event.eventAt;
    return startsAt.getTime() < expiresAt.getTime() ? startsAt : null;
  }

  private eventBase(ctx: Context, subscriptionId: string) {
    return {
      subscriptionId,
      userId: ctx.userId,
      actorType: 'provider' as const,
      actorUserId: null,
      occurredAt: ctx.event.eventAt,
    };
  }

  private changed(subscription: Subscription | null): Subscription {
    // The member lock and the row lock make this unreachable; failing rolls back and RevenueCat retries.
    if (!subscription) throw conflict('CONFLICT', 'The subscription changed while this event was applied.');
    return subscription;
  }

  /** "Your plan has ended" when a store event ends access and nothing else keeps the member on that tier. */
  private async noticeEnded(subscription: Subscription): Promise<void> {
    if (!this.deps.notices) return;
    const plans = await this.deps.repo.listPlans();
    const nowOn = await fallbackOnEnd(this.deps.repo, plans, subscription, this.clock());
    if (!nowOn) return;
    const plan = plans.find((p) => p.code === subscription.planCode) ?? { name: subscription.planCode };
    await this.deps.notices.enqueue(expiredNotice({ userId: subscription.userId, plan, defaultPlan: nowOn }));
  }

  /**
   * Payments (purchase, renewal), refunds and refund reversals, whatever order they arrive in. Payments are unique
   * by the store's transaction id; refunds are recorded once because the event itself is recorded once.
   */
  private async recordBilling(ctx: Context, subscriptionId: string | null): Promise<void> {
    const { event, product, store, userId } = ctx;
    const currency = event.currency?.toUpperCase() ?? null;
    const base = {
      userId,
      subscriptionId,
      planCode: product.planCode,
      priceId: product.priceId,
      store,
      occurredAt: event.eventAt,
    };
    const metadata = {
      revenuecatEventId: event.id,
      eventType: event.type,
      productId: event.productId,
      environment: event.environment,
      ...(event.transactionId ? { transactionId: event.transactionId } : {}),
    };

    if (ctx.change === 'activate' && (event.type === 'INITIAL_PURCHASE' || event.type === 'RENEWAL')) {
      if (!event.transactionId) return;
      const fromEvent = toMinorUnits(event.priceInPurchasedCurrency, currency);
      // An unknown price is recorded at the catalogue price, and marked so.
      const amountMinor = fromEvent ?? product.amountMinor;
      if (amountMinor <= 0) return; // free trial or introductory period: nothing was paid
      await this.deps.sync.insertPayment({
        ...base,
        transactionId: event.transactionId,
        currency: fromEvent !== null && currency ? currency : product.currency,
        amountMinor,
        periodStart: event.purchasedAt,
        periodEnd:
          event.expirationAt && event.purchasedAt && event.expirationAt > event.purchasedAt
            ? event.expirationAt
            : null,
        description: `${product.planName} ${product.billingPeriod} subscription`,
        metadata: { ...metadata, priceSource: fromEvent !== null ? 'event' : 'catalogue' },
      });
    } else if (ctx.change === 'refund') {
      await this.deps.sync.recordRefund({
        ...base,
        transactionId: event.transactionId,
        currency,
        amountMinor: toMinorUnits(event.priceInPurchasedCurrency, currency),
        description: `Refund: ${product.planName} ${product.billingPeriod} subscription`,
        metadata,
      });
    } else if (event.type === 'REFUND_REVERSED' && event.transactionId) {
      await this.deps.sync.reverseRefund({ transactionId: event.transactionId });
    }
  }
}

interface Context {
  event: RevenueCatEvent;
  change: RevenueCatChange;
  userId: string;
  key: string;
  product: ProviderProduct;
  store: SubscriptionStore;
}
