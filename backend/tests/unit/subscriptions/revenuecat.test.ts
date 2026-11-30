import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/config/env.js';
import type { UnitOfWork } from '../../../src/shared/application/unit-of-work.js';
import type { SubscriptionRepository } from '../../../src/modules/subscriptions/application/ports.js';
import type { RevenueCatSyncRepository } from '../../../src/modules/subscriptions/application/revenuecat-ports.js';
import { ProcessRevenueCatEventUseCase } from '../../../src/modules/subscriptions/application/use-cases/revenuecat-webhook.js';
import {
  classifyRevenueCatEvent,
  desiredState,
  parsePlayProductId,
  providerSubscriptionKey,
  toMinorUnits,
  userIdCandidates,
  type RevenueCatEvent,
} from '../../../src/modules/subscriptions/domain/revenuecat.js';
import { verifyRevenueCatSignature } from '../../../src/modules/subscriptions/interface/revenuecat-webhook.routes.js';
import { TEST_ENV } from '../../helpers/test-app.js';

const T = new Date('2026-11-29T10:00:00Z');
const END = new Date('2026-12-29T10:00:00Z');
const USER = '0b7f4c2e-3b1a-4c55-9d8e-2f1a6b7c8d9e';

const event = (extra: Partial<RevenueCatEvent> = {}): RevenueCatEvent => ({
  id: 'evt',
  type: 'RENEWAL',
  eventAt: T,
  appId: 'app_test',
  appUserId: USER,
  originalAppUserId: USER,
  aliases: [USER],
  productId: 'fitonus_plus_monthly',
  newProductId: null,
  periodType: 'NORMAL',
  purchasedAt: new Date('2026-11-29T09:00:00Z'),
  expirationAt: END,
  gracePeriodExpirationAt: null,
  environment: 'SANDBOX',
  store: 'TEST_STORE',
  transactionId: 't2',
  originalTransactionId: 't1',
  priceInPurchasedCurrency: 99,
  currency: 'INR',
  cancelReason: null,
  expirationReason: null,
  ...extra,
});

describe('RevenueCat event rules', () => {
  it('classifies refunds apart from ordinary cancellations', () => {
    expect(classifyRevenueCatEvent(event({ type: 'CANCELLATION', cancelReason: 'UNSUBSCRIBE' }))).toBe(
      'cancel',
    );
    expect(classifyRevenueCatEvent(event({ type: 'CANCELLATION', cancelReason: 'CUSTOMER_SUPPORT' }))).toBe(
      'refund',
    );
    expect(classifyRevenueCatEvent(event({ type: 'CANCELLATION', priceInPurchasedCurrency: -99 }))).toBe(
      'refund',
    );
    expect(classifyRevenueCatEvent(event({ type: 'TRANSFER' }))).toBeNull();
    expect(classifyRevenueCatEvent(event({ type: 'TEMPORARY_ENTITLEMENT_GRANT' }))).toBeNull();
  });

  it('only takes UUID user ids, de-duplicated and in order', () => {
    const other = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
    expect(
      userIdCandidates(
        event({
          appUserId: '$RCAnonymousID:x',
          originalAppUserId: USER.toUpperCase(),
          aliases: [other, USER],
        }),
      ),
    ).toEqual([USER, other]);
    expect(userIdCandidates(event({ appUserId: null, originalAppUserId: null, aliases: ['bob'] }))).toEqual(
      [],
    );
  });

  it('keys a store subscription by its original transaction', () => {
    expect(providerSubscriptionKey(event())).toBe('t1');
    expect(providerSubscriptionKey(event({ originalTransactionId: null }))).toBe('t2');
    expect(providerSubscriptionKey(event({ originalTransactionId: null, transactionId: null }))).toBeNull();
  });

  it('converts prices to minor units by currency exponent', () => {
    expect(toMinorUnits(99, 'INR')).toBe(9900);
    expect(toMinorUnits(-1999.0, 'INR')).toBe(199900);
    expect(toMinorUnits(500, 'JPY')).toBe(500);
    expect(toMinorUnits(null, 'INR')).toBeNull();
    expect(toMinorUnits(1, 'not')).toBeNull();
  });

  it('derives the state each event describes', () => {
    const current = { status: 'active' as const, expiresAt: END, autoRenew: true, cancelledAt: null };
    expect(desiredState('cancel', event({ type: 'CANCELLATION' }), current)).toMatchObject({
      status: 'active',
      autoRenew: false,
      cancelledAt: T,
      eventType: 'cancelled',
    });
    const cancelled = { ...current, autoRenew: false, cancelledAt: T };
    expect(desiredState('activate', event({ type: 'UNCANCELLATION' }), cancelled)).toMatchObject({
      autoRenew: true,
      cancelledAt: null,
      eventType: 'uncancelled',
    });
    // An extension does not turn renewal back on.
    expect(desiredState('activate', event({ type: 'SUBSCRIPTION_EXTENDED' }), cancelled)).toMatchObject({
      autoRenew: false,
      eventType: 'extended',
    });
    const grace = new Date('2026-12-05T00:00:00Z');
    expect(
      desiredState(
        'billing_issue',
        event({ type: 'BILLING_ISSUE', expirationAt: T, gracePeriodExpirationAt: grace }),
        current,
      ),
    ).toMatchObject({ status: 'in_grace_period', expiresAt: grace, eventType: 'grace_period_started' });
    expect(desiredState('billing_issue', event({ type: 'BILLING_ISSUE' }), current)).toMatchObject({
      status: 'on_hold',
      eventType: 'on_hold',
    });
    expect(desiredState('refund', event({ type: 'CANCELLATION' }), current)).toMatchObject({
      status: 'revoked',
    });
    expect(desiredState('expire', event({ type: 'EXPIRATION' }), current)).toMatchObject({
      status: 'expired',
    });
    expect(desiredState('pause_scheduled', event({ type: 'SUBSCRIPTION_PAUSED' }), current)).toMatchObject({
      status: 'active',
      autoRenew: false,
    });
    expect(desiredState('product_change', event({ type: 'PRODUCT_CHANGE' }), current)).toBeNull();
    expect(desiredState('activate', event({ expirationAt: null }), null)).toBeNull();
  });
});

describe('Google Play product ids (M08-C)', () => {
  it('splits `<subscription>:<base plan>` and rejects the pre-base-plan form', () => {
    expect(parsePlayProductId('fitonus_plus:monthly')).toEqual({
      subscriptionId: 'fitonus_plus',
      basePlanId: 'monthly',
    });
    expect(parsePlayProductId('fitonus.pro:p1y-intro')).toEqual({
      subscriptionId: 'fitonus.pro',
      basePlanId: 'p1y-intro',
    });
    for (const id of ['fitonus_plus', 'plus_monthly', 'a:b:c', ':monthly', 'fitonus_plus:', 'Fitonus:monthly']) {
      expect(parsePlayProductId(id), id).toBeNull();
    }
  });
});

describe('RevenueCat webhook filters (M08-C)', () => {
  /** A use case whose repositories fail on any call past the filters, so an ignored event provably touches nothing. */
  const run = async (appIds: string[], e: RevenueCatEvent) => {
    const finished: unknown[] = [];
    const untouched = new Proxy({}, {
      get: (_t, name) => () => {
        throw new Error(`unexpected call ${String(name)}`);
      },
    });
    const sync = new Proxy({} as RevenueCatSyncRepository, {
      get: (_t, name) => {
        if (name === 'claimEvent') return async () => true;
        if (name === 'finishEvent') return async (_id: string, r: unknown) => void finished.push(r);
        return () => {
          throw new Error(`unexpected call ${String(name)}`);
        };
      },
    });
    const uow: UnitOfWork = { run: (work) => work() };
    const useCase = new ProcessRevenueCatEventUseCase({
      repo: untouched as SubscriptionRepository,
      sync,
      uow,
      environments: ['SANDBOX'],
      stores: ['TEST_STORE', 'PLAY_STORE'],
      appIds,
    });
    return { result: await useCase.execute(e), finished };
  };

  it('ignores events from apps outside the allowlist, and events without an app id', async () => {
    for (const appId of ['app_production', null]) {
      const { result, finished } = await run(['app_test'], event({ appId, store: 'PLAY_STORE' }));
      expect(result).toEqual({ outcome: 'ignored', reason: 'app_not_accepted', subscriptionId: null });
      expect(finished).toEqual([{ outcome: 'ignored', reason: 'app_not_accepted', userId: null, subscriptionId: null }]);
    }
  });

  it('ignores production purchases on a sandbox deployment before looking anything up', async () => {
    const { result } = await run([], event({ environment: 'PRODUCTION', store: 'PLAY_STORE' }));
    expect(result.reason).toBe('environment_not_accepted');
  });
});

describe('RevenueCat webhook signature', () => {
  const secret = 'signing-secret-0123456789';
  const raw = Buffer.from('{"event":{"id":"e"}}');
  const header = (t: number, body = raw) =>
    `t=${t},v1=${createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex')}`;
  const now = 1_800_000_000;

  it('accepts a fresh signature over the exact bytes and nothing else', () => {
    expect(verifyRevenueCatSignature({ header: header(now), rawBody: raw, secret, nowSeconds: now })).toBe(
      true,
    );
    expect(
      verifyRevenueCatSignature({
        header: header(now),
        rawBody: Buffer.concat([raw, Buffer.from(" ")]),
        secret,
        nowSeconds: now,
      }),
    ).toBe(false);
    expect(
      verifyRevenueCatSignature({ header: header(now - 301), rawBody: raw, secret, nowSeconds: now }),
    ).toBe(false);
    expect(
      verifyRevenueCatSignature({ header: header(now), rawBody: raw, secret: `${secret}x`, nowSeconds: now }),
    ).toBe(false);
    expect(verifyRevenueCatSignature({ header: 't=1,v1=zz', rawBody: raw, secret, nowSeconds: now })).toBe(
      false,
    );
    expect(verifyRevenueCatSignature({ header: undefined, rawBody: raw, secret, nowSeconds: now })).toBe(
      false,
    );
  });
});

describe('RevenueCat webhook configuration', () => {
  const AUTH = 'Bearer test-only-revenuecat-webhook-authorization-0123456789';
  const base = { ...TEST_ENV, DATABASE_URL: 'postgres://u:p@localhost:5432/db' };
  const issues = (env: Record<string, string>): string[] => {
    try {
      loadConfig({ ...base, ...env });
      return [];
    } catch (error) {
      return (error as { issues: string[] }).issues;
    }
  };

  it('is off unless the authorization value is set, and defaults to the Test Store sandbox', () => {
    expect(loadConfig(base).subscriptions.revenueCat).toBeNull();
    expect(loadConfig({ ...base, REVENUECAT_WEBHOOK_AUTHORIZATION: AUTH }).subscriptions.revenueCat).toEqual({
      authorization: AUTH,
      signingSecret: null,
      environments: ['SANDBOX'],
      stores: ['TEST_STORE'],
      appIds: [],
    });
    expect(
      loadConfig({
        ...base,
        REVENUECAT_WEBHOOK_AUTHORIZATION: AUTH,
        REVENUECAT_WEBHOOK_STORES: 'test_store, play_store',
        REVENUECAT_WEBHOOK_APP_IDS: ' goog_Dev , app_test,goog_Dev',
      }).subscriptions.revenueCat,
    ).toMatchObject({ stores: ['TEST_STORE', 'PLAY_STORE'], appIds: ['goog_Dev', 'app_test'] });
  });

  it('never lets one deployment take both sandbox and production purchases', () => {
    const withAuth = (env: Record<string, string>) => issues({ REVENUECAT_WEBHOOK_AUTHORIZATION: AUTH, ...env });
    expect(withAuth({ REVENUECAT_WEBHOOK_ENVIRONMENTS: 'SANDBOX,PRODUCTION' })).toContain(
      'REVENUECAT_WEBHOOK_ENVIRONMENTS: SANDBOX and PRODUCTION cannot be accepted by the same deployment',
    );
    expect(withAuth({ REVENUECAT_WEBHOOK_ENVIRONMENTS: 'STAGING' })).toContain(
      'REVENUECAT_WEBHOOK_ENVIRONMENTS: unknown value STAGING (use SANDBOX or PRODUCTION)',
    );
    expect(withAuth({ REVENUECAT_WEBHOOK_ENVIRONMENTS: 'PRODUCTION', REVENUECAT_WEBHOOK_STORES: 'TEST_STORE' })).toContain(
      'REVENUECAT_WEBHOOK_STORES: TEST_STORE is only for SANDBOX deployments',
    );
    expect(withAuth({ REVENUECAT_WEBHOOK_ENVIRONMENTS: 'SANDBOX', REVENUECAT_WEBHOOK_STORES: 'TEST_STORE,PLAY_STORE' })).toEqual([]);
  });

  it('requires production to accept only PRODUCTION Play purchases from named apps', () => {
    const prod = (env: Record<string, string>) =>
      issues({ NODE_ENV: 'production', REVENUECAT_WEBHOOK_AUTHORIZATION: AUTH, ...env }).filter((i) =>
        i.startsWith('REVENUECAT_'),
      );
    expect(prod({ REVENUECAT_WEBHOOK_ENVIRONMENTS: 'PRODUCTION', REVENUECAT_WEBHOOK_STORES: 'PLAY_STORE' })).toEqual([
      'REVENUECAT_WEBHOOK_APP_IDS: required in production',
    ]);
    expect(
      prod({
        REVENUECAT_WEBHOOK_ENVIRONMENTS: 'PRODUCTION',
        REVENUECAT_WEBHOOK_STORES: 'PLAY_STORE',
        REVENUECAT_WEBHOOK_APP_IDS: 'goog_prod',
      }),
    ).toEqual([]);
  });

  it('rejects weak or inconsistent settings, and the Test Store in production', () => {
    expect(issues({ REVENUECAT_WEBHOOK_AUTHORIZATION: 'short' })).toContain(
      'REVENUECAT_WEBHOOK_AUTHORIZATION: must be at least 32 characters',
    );
    expect(issues({ REVENUECAT_WEBHOOK_SIGNING_SECRET: 'signing-secret-0123456789' })).toContain(
      'REVENUECAT_WEBHOOK_SIGNING_SECRET: requires REVENUECAT_WEBHOOK_AUTHORIZATION',
    );
    const prod = issues({ NODE_ENV: 'production', REVENUECAT_WEBHOOK_AUTHORIZATION: AUTH });
    expect(prod).toContain('REVENUECAT_WEBHOOK_ENVIRONMENTS: SANDBOX is not allowed in production');
    expect(prod).toContain('REVENUECAT_WEBHOOK_STORES: TEST_STORE is not allowed in production');
  });
});
