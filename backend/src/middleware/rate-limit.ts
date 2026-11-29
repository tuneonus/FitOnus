import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { AppConfig } from '../config/env.js';
import { AppError } from '../shared/errors/app-error.js';
import type { Logger } from '../shared/logging/logger.js';
import type { RedisGateway } from '../shared/redis/redis-gateway.js';
import type { RedisKeyspace } from '../shared/redis/redis-keyspace.js';
import type { RedisMetricsRegistry } from '../shared/redis/redis-metrics.js';
import { RedisRateLimitStore, type RateLimitFailureMode } from './redis-rate-limit-store.js';

const rejectWithAppError: RequestHandler = (req, res, next) => {
  const rateLimitInfo = (req as unknown as { rateLimit?: { resetTime?: Date } }).rateLimit;
  let retryAfterSeconds: number | undefined;
  if (rateLimitInfo?.resetTime instanceof Date) {
    retryAfterSeconds = Math.max(1, Math.ceil((rateLimitInfo.resetTime.getTime() - Date.now()) / 1000));
  } else {
    const existing = res.getHeader('Retry-After');
    if (existing) retryAfterSeconds = Number(existing);
  }

  if (retryAfterSeconds) {
    res.setHeader('Retry-After', String(retryAfterSeconds));
  }

  next(
    new AppError(
      'rate_limited',
      'RATE_LIMITED',
      'Too many requests. Try again later.',
      retryAfterSeconds ? { retryAfterSeconds } : undefined,
    ),
  );
};

const clientIp = (req: Request): string => ipKeyGenerator(req.ip ?? 'unknown');

const bodyEmail = (req: Request): string => {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? email.trim().toLowerCase().slice(0, 254) : '';
};

export interface RateLimiters {
  global: RequestHandler;
  login: RequestHandler;
  register: RequestHandler;
  refresh: RequestHandler;
  sensitive: RequestHandler;
  aiCoach: RequestHandler;
  notificationsMember: RequestHandler;
  notificationDevices: RequestHandler;
  notificationsAdmin: RequestHandler;
  /** Admin image uploads (exercises): CPU-heavy (decode and re-encode) and write to the public bucket. */
  adminImageUploads: RequestHandler;
  /** Member photo uploads (avatar, progress photos): each costs an image decode and encode and writes to the private bucket. */
  memberImageUploads: RequestHandler;
}

/**
 * What each limiter does if Redis is configured but cannot answer (see `RateLimitFailureMode`).
 *
 * Fail-closed: login, register and `sensitive` (change/forgot/reset password, admin password actions). These guard
 * credentials and the 6-digit reset code; a missing or per-instance budget there makes guessing cheaper, so they
 * answer 503 until Redis is back.
 *
 * Fail-open (per-instance counters): everything else. `refresh` guards a 256-bit random token that cannot be
 * guessed, so its limit is load protection; refusing it would sign every member out during an outage. The AI,
 * upload and notification limits protect capacity, and the AI daily quota (PostgreSQL) stays the hard cost cap.
 */
export const RATE_LIMIT_FAILURE_MODES: Readonly<Record<keyof RateLimiters, RateLimitFailureMode>> = {
  global: 'open',
  login: 'closed',
  register: 'closed',
  refresh: 'open',
  sensitive: 'closed',
  aiCoach: 'open',
  notificationsMember: 'open',
  notificationDevices: 'open',
  notificationsAdmin: 'open',
  adminImageUploads: 'open',
  memberImageUploads: 'open',
};

/** Shared counters for every limiter. Absent (REDIS_URL unset): each instance counts in its own memory. */
export interface RateLimitRedis {
  gateway: RedisGateway;
  keyspace: RedisKeyspace;
  metrics?: RedisMetricsRegistry;
  logger?: Logger;
}

const toScope = (name: string): string => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * Without `redis`, in-memory stores: correct for a single instance, but with several replicas each budget is
 * multiplied by the replica count. With `redis`, every limiter counts in Redis (atomic, shared by all instances,
 * window reset by key TTL) and applies its failure mode when Redis is unavailable.
 */
export function createRateLimiters(config: AppConfig['rateLimit'], redis?: RateLimitRedis): RateLimiters {
  const base = (name: keyof RateLimiters) =>
    ({
      windowMs: config.windowMs,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: rejectWithAppError,
      ...(redis
        ? {
            store: new RedisRateLimitStore({
              name: toScope(name),
              failureMode: RATE_LIMIT_FAILURE_MODES[name],
              gateway: redis.gateway,
              keyspace: redis.keyspace,
              ...(redis.metrics ? { metrics: redis.metrics } : {}),
              ...(redis.logger ? { logger: redis.logger } : {}),
            }),
          }
        : {}),
    }) as const;

  // Per-user budgets where a bearer token is present (limiters run before authentication), else per IP.
  const byBearerOrIp = (req: Request): string => {
    const auth = req.headers.authorization;
    return auth && auth.length > 20 ? auth.slice(-24) : clientIp(req);
  };

  return {
    global: rateLimit({
      ...base('global'),
      limit: config.max,
      skip: (req) => req.path.startsWith('/health'),
    }),
    // Keyed by IP + e-mail so one attacker cannot lock out an unrelated account from another network.
    login: rateLimit({
      ...base('login'),
      limit: config.authMax,
      keyGenerator: (req) => `${clientIp(req)}|${bodyEmail(req)}`,
    }),
    register: rateLimit({ ...base('register'), limit: config.authMax }),
    refresh: rateLimit({ ...base('refresh'), limit: config.authMax * 6 }),
    sensitive: rateLimit({ ...base('sensitive'), limit: config.authMax }),
    notificationsMember: rateLimit({
      ...base('notificationsMember'),
      limit: 300,
      keyGenerator: byBearerOrIp,
    }),
    // Registration runs at launch, on token rotation and on sign-in/out: generous for real use, tight for abuse.
    notificationDevices: rateLimit({ ...base('notificationDevices'), limit: 40, keyGenerator: byBearerOrIp }),
    // Sends are deliberate human actions; this stops a stolen or scripted admin session from fanning out freely.
    notificationsAdmin: rateLimit({ ...base('notificationsAdmin'), limit: 60, keyGenerator: byBearerOrIp }),
    // Uploads are deliberate human actions, and each one costs a full image decode and encode. Its own budget, so
    // uploading pictures never uses up the notification send budget (and the reverse).
    adminImageUploads: rateLimit({ ...base('adminImageUploads'), limit: 60, keyGenerator: byBearerOrIp }),
    // A member sets a profile picture or adds a progress photo a few times a day; 30 per window is generous for that
    // and keeps a scripted or stolen session from using the image pipeline as a free CPU (its own budget, per user).
    memberImageUploads: rateLimit({ ...base('memberImageUploads'), limit: 30, keyGenerator: byBearerOrIp }),
    aiCoach: rateLimit({
      ...base('aiCoach'),
      limit: 30, // 30 requests per 15-minute window
      keyGenerator: (req) => {
        const auth = req.headers.authorization;
        if (auth && auth.length > 20) return auth.slice(-24);
        return clientIp(req);
      },
    }),
  };
}
