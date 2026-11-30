import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { AppError, unauthorized } from '../../../shared/errors/app-error.js';
import { defineRoute, type RouteGroup, type RouteResult } from '../../../shared/http/route.js';
import type { RevenueCatEvent } from '../domain/revenuecat.js';
import type { ProcessRevenueCatEventUseCase } from '../application/use-cases/revenuecat-webhook.js';

export interface RevenueCatWebhookAuth {
  /** The exact Authorization header value configured on the RevenueCat webhook. */
  authorization: string;
  /** RevenueCat's HMAC signing secret; when set, every request must carry a valid signature. */
  signingSecret: string | null;
}

/** A signature older or newer than this (seconds) is refused; RevenueCat signs every attempt afresh. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const digest = (value: string | Buffer): Buffer => createHash('sha256').update(value).digest();
/** Constant-time comparison of two strings of any length (compared as SHA-256 digests). */
const sameSecret = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b));

const deny = () => unauthorized('UNAUTHENTICATED', 'Webhook authentication failed.');

/** Checked before the body is read, so an unauthenticated caller never makes the server parse anything. */
export const requireWebhookAuthorization =
  (expected: string): RequestHandler =>
  (req, _res, next) => {
    const header = req.get('authorization');
    if (!header || !sameSecret(header, expected)) throw deny();
    next();
  };

/**
 * Verifies `X-RevenueCat-Webhook-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`.
 * Exported for tests.
 */
export function verifyRevenueCatSignature(input: {
  header: string | undefined;
  rawBody: Buffer | undefined;
  secret: string;
  nowSeconds: number;
}): boolean {
  if (!input.header || !input.rawBody) return false;
  const parts = new Map<string, string>();
  for (const part of input.header.split(',')) {
    const at = part.indexOf('=');
    if (at > 0) parts.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  const t = parts.get('t');
  const v1 = parts.get('v1');
  if (!t || !/^\d{1,12}$/.test(t) || !v1 || !/^[0-9a-f]{64}$/i.test(v1)) return false;
  if (Math.abs(input.nowSeconds - Number(t)) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = createHmac('sha256', input.secret)
    .update(Buffer.concat([Buffer.from(`${t}.`), input.rawBody]))
    .digest();
  return timingSafeEqual(expected, Buffer.from(v1, 'hex'));
}

const id = z.string().min(1).max(200);
const optionalText = (max: number) => z.string().max(max).nullish();
const epochMs = z.number().int().nonnegative().nullish();

/**
 * The RevenueCat webhook envelope ({ api_version, event }). Only the fields this backend uses are declared; unknown
 * fields and event types are accepted (RevenueCat adds them over time).
 */
export const revenueCatWebhookSchema = z.object({
  api_version: z.string().max(20).optional(),
  event: z.object({
    id,
    type: z.string().min(1).max(100),
    event_timestamp_ms: z.number().int().nonnegative(),
    app_id: optionalText(200),
    app_user_id: optionalText(200),
    original_app_user_id: optionalText(200),
    aliases: z.array(z.string().max(200)).max(100).nullish(),
    product_id: optionalText(200),
    new_product_id: optionalText(200),
    period_type: optionalText(50),
    purchased_at_ms: epochMs,
    expiration_at_ms: epochMs,
    grace_period_expiration_at_ms: epochMs,
    environment: optionalText(50),
    store: optionalText(50),
    transaction_id: optionalText(200),
    original_transaction_id: optionalText(200),
    price_in_purchased_currency: z.number().nullish(),
    currency: optionalText(10),
    cancel_reason: optionalText(100),
    expiration_reason: optionalText(100),
  }),
});

const toDate = (ms: number | null | undefined): Date | null =>
  ms === null || ms === undefined ? null : new Date(ms);
const text = (value: string | null | undefined): string | null => (value ? value : null);

export function toRevenueCatEvent(body: z.output<typeof revenueCatWebhookSchema>): RevenueCatEvent {
  const e = body.event;
  return {
    id: e.id,
    type: e.type.toUpperCase(),
    eventAt: new Date(e.event_timestamp_ms),
    appId: text(e.app_id),
    appUserId: text(e.app_user_id),
    originalAppUserId: text(e.original_app_user_id),
    aliases: e.aliases ?? [],
    productId: text(e.product_id),
    newProductId: text(e.new_product_id),
    periodType: text(e.period_type)?.toUpperCase() ?? null,
    purchasedAt: toDate(e.purchased_at_ms),
    expirationAt: toDate(e.expiration_at_ms),
    gracePeriodExpirationAt: toDate(e.grace_period_expiration_at_ms),
    environment: text(e.environment),
    store: text(e.store),
    transactionId: text(e.transaction_id),
    originalTransactionId: text(e.original_transaction_id),
    priceInPurchasedCurrency: e.price_in_purchased_currency ?? null,
    currency: text(e.currency),
    cancelReason: text(e.cancel_reason),
    expirationReason: text(e.expiration_reason),
  };
}

const resultSchema = z.object({
  outcome: z.enum(['applied', 'stale', 'ignored', 'duplicate']),
  reason: z.string().nullable(),
});

/**
 * POST <basePath> — RevenueCat webhook (Monetization M08-B). Public route authenticated by the shared
 * Authorization header value (and the HMAC signature when a signing secret is configured). Answers 200 for every
 * event it has recorded, including ignored and duplicate ones, so RevenueCat stops retrying; 401 for bad
 * credentials, 400 for a malformed payload, and 5xx (retried by RevenueCat) when processing fails.
 */
export function createRevenueCatWebhookRoutes(
  basePath: string,
  auth: RevenueCatWebhookAuth,
  processEvent: ProcessRevenueCatEventUseCase,
  now: () => Date = () => new Date(),
): RouteGroup {
  return {
    basePath,
    routes: [
      defineRoute({
        method: 'post',
        path: '/',
        summary: 'RevenueCat webhook',
        description:
          'Receives RevenueCat subscription events. Authenticated by the configured Authorization header value and, ' +
          'when enabled, the X-RevenueCat-Webhook-Signature HMAC. Idempotent per event id.',
        tags: ['Webhooks'],
        access: { kind: 'public' },
        middleware: [requireWebhookAuthorization(auth.authorization)],
        bodyLimit: '256kb',
        rawBody: true,
        errorStatuses: [401],
        response: {
          status: 200,
          description: 'Event recorded',
          message: 'Event received',
          schema: resultSchema,
        },
        handler: async (req: Request): Promise<RouteResult<z.output<typeof resultSchema>>> => {
          if (
            auth.signingSecret &&
            !verifyRevenueCatSignature({
              header: req.get('x-revenuecat-webhook-signature'),
              rawBody: req.rawBody,
              secret: auth.signingSecret,
              nowSeconds: Math.floor(now().getTime() / 1000),
            })
          ) {
            throw deny();
          }
          const parsed = revenueCatWebhookSchema.safeParse(req.body);
          if (!parsed.success) {
            throw new AppError(
              'validation',
              'VALIDATION_FAILED',
              'The webhook payload is not a RevenueCat event.',
              {
                issues: parsed.error.issues
                  .slice(0, 5)
                  .map((i) => ({ path: i.path.join('.'), message: i.message })),
              },
            );
          }
          const result = await processEvent.execute(toRevenueCatEvent(parsed.data));
          return { data: { outcome: result.outcome, reason: result.reason }, message: 'Event received' };
        },
      }),
    ],
  };
}
