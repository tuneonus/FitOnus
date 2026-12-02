import { z } from 'zod';
import {
  parsePrivateMediaConfig,
  type PrivateMediaConfig,
} from '../shared/private-media/private-media-config.js';
import { parseRedisConfig, type RedisConfig } from '../shared/redis/redis-config.js';
import {
  parseSemanticCacheConfig,
  type SemanticCacheConfig,
} from '../shared/ai/semantic-cache/semantic-cache-config.js';

/** Thrown when configuration is invalid. `issues` name keys and rules, never values. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  constructor(readonly issues: readonly string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
  }
}

const booleanString = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((value) => value === 'true');

const integer = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const secret = z.string().min(32, 'must be at least 32 characters');

const databaseSchema = z.object({
  DATABASE_URL: z
    .string()
    .min(1)
    .refine((value) => /^postgres(ql)?:\/\//.test(value), 'must be a postgres:// connection string'),
  DATABASE_POOL_MAX: integer(10, 1, 100),
  DATABASE_CONNECTION_TIMEOUT_MS: integer(5_000, 100, 60_000),
  DATABASE_IDLE_TIMEOUT_MS: integer(30_000, 1_000, 600_000),
  DATABASE_STATEMENT_TIMEOUT_MS: integer(10_000, 100, 600_000),
  DATABASE_SSL: z.enum(['disable', 'require', 'verify-full']).default('disable'),
});

const appSchema = databaseSchema.extend({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: integer(3000, 1, 65_535),
  TRUST_PROXY: integer(0, 0, 10),
  BODY_LIMIT: z
    .string()
    .regex(/^\d+(kb|mb)$/, 'must look like "100kb" or "1mb"')
    .default('100kb'),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  SHUTDOWN_TIMEOUT_MS: integer(10_000, 1_000, 120_000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  LOG_PRETTY: booleanString('false'),
  JWT_ACCESS_SECRET: secret,
  JWT_ISSUER: z.string().min(1),
  JWT_AUDIENCE: z.string().min(1),
  ACCESS_TOKEN_TTL_SECONDS: integer(900, 60, 3_600),
  REFRESH_TOKEN_TTL_DAYS: integer(30, 1, 90),
  HMAC_SECRET: secret,
  AUTH_PUBLIC_REGISTRATION: booleanString('false'),
  // Minimum member age in whole years, enforced on every date of birth the API accepts. 18 is the DEV/internal-testing
  // policy; production must state its own value. 13 is the floor the user_profiles_dob_valid CHECK already enforces.
  MEMBER_MIN_AGE: integer(18, 13, 100),
  RATE_LIMIT_WINDOW_MS: integer(900_000, 1_000, 86_400_000),
  RATE_LIMIT_MAX: integer(300, 1, 100_000),
  AUTH_RATE_LIMIT_MAX: integer(10, 1, 10_000),
  IDEMPOTENCY_TTL_HOURS: integer(24, 1, 720),
  IDEMPOTENCY_LEASE_SECONDS: integer(60, 5, 3_600),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  GEMINI_FALLBACK_MODEL: z.string().default('gemini-3.1-flash-lite'),
  GEMINI_PROXY_SECRET: z.string().optional(),
  // Internal Python AI backend (ai-backend/): the only implementation of AI Coach chat generation.
  // Optional when merely loading config (db scripts); the server and container require both (see
  // `assertAiBackendConfigured`).
  AI_BACKEND_URL: z.string().optional(),
  AI_BACKEND_SERVICE_SECRET: z.string().optional(),
  // HTTP timeout for one call to Python (mobile gives up at 30 s; Python's Gemini deadline is derived from this).
  AI_BACKEND_TIMEOUT_MS: integer(25_000, 1_000, 28_000),
  AI_COACH_STREAMING_ENABLED: booleanString('false'),
  // Transactional e-mail (password reset). Unset/empty/"none" keeps the feature off (the endpoints answer 503).
  EMAIL_PROVIDER: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim().toLowerCase() || undefined : value),
    z.enum(['none', 'resend']).default('none'),
  ),
  EMAIL_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  EMAIL_TIMEOUT_MS: integer(5_000, 500, 30_000),
  // Push notifications (FCM HTTP v1). Credentials are a Google service-account key, supplied either as the raw JSON
  // or base64 of it (base64 survives dashboards that mangle newlines). Both unset keeps push delivery off.
  FCM_SERVICE_ACCOUNT_JSON: z.string().optional(),
  FCM_SERVICE_ACCOUNT_BASE64: z.string().optional(),
  FCM_PROJECT_ID: z.string().optional(),
  // Provider validates every message but delivers nothing. For wiring checks on DEV.
  FCM_DRY_RUN: booleanString('false'),
  FCM_REQUEST_TIMEOUT_MS: integer(10_000, 1_000, 60_000),
  // Runs the scheduler inside this process. Turn off when a separate worker or external cron drives dispatch.
  NOTIFICATIONS_DISPATCHER_ENABLED: booleanString('true'),
  NOTIFICATIONS_POLL_INTERVAL_MS: integer(10_000, 1_000, 3_600_000),
  NOTIFICATIONS_MAX_ATTEMPTS: integer(4, 1, 10),
  // Enables POST /api/v1/internal/notifications/dispatch for an external scheduler. Unset = endpoint disabled.
  NOTIFICATIONS_DISPATCH_SECRET: z.string().optional(),
  // Subscription lifecycle pass (M07-A): expiry sweep, "ends soon" reminders and AI allowance usage warnings.
  SUBSCRIPTION_LIFECYCLE_ENABLED: booleanString('true'),
  SUBSCRIPTION_LIFECYCLE_INTERVAL_MS: integer(60_000, 10_000, 3_600_000),
  // RevenueCat webhook (M08-B). Unset = the webhook route is not mounted. The authorization value is the exact
  // Authorization header configured on the RevenueCat webhook (>= 32 chars). The signing secret, when set, also
  // requires a valid X-RevenueCat-Webhook-Signature. Events from other environments, stores or apps are acknowledged
  // and ignored; the defaults accept only RevenueCat's Test Store. A deployment takes sandbox or production purchases,
  // never both; production takes PRODUCTION only and must name its RevenueCat app ids (M08-C).
  REVENUECAT_WEBHOOK_AUTHORIZATION: z.string().optional(),
  REVENUECAT_WEBHOOK_SIGNING_SECRET: z.string().optional(),
  REVENUECAT_WEBHOOK_ENVIRONMENTS: z.string().default('SANDBOX'),
  REVENUECAT_WEBHOOK_STORES: z.string().default('TEST_STORE'),
  REVENUECAT_WEBHOOK_APP_IDS: z.string().default(''),
  // Cloudflare R2 public media bucket (notification images). All five must be set together, or none: unset keeps
  // image uploads off and notifications work exactly as before (text only).
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  R2_PUBLIC_BASE_URL: z.string().optional(),
  R2_REQUEST_TIMEOUT_MS: integer(10_000, 1_000, 60_000),
  // HEIC photos (iPhones) are decoded with libheif compiled to WebAssembly, because Sharp's prebuilt binaries cannot
  // decode HEVC. libheif-js is LGPL-3.0 and decoding HEVC can carry patent-licensing obligations for a commercial
  // service, so it can be switched off: HEIC uploads are then refused and JPEG, PNG and WebP still work.
  IMAGE_HEIC_ENABLED: booleanString('true'),
});

export type DatabaseConfig = {
  url: string;
  poolMax: number;
  connectionTimeoutMs: number;
  idleTimeoutMs: number;
  statementTimeoutMs: number;
  ssl: 'disable' | 'require' | 'verify-full';
};

export type EmailConfig =
  { provider: 'none' } | { provider: 'resend'; apiKey: string; from: string; timeoutMs: number };

export type NotificationsConfig = {
  /** Null when no service account is configured: campaigns cannot be sent, the inbox still works. */
  fcm: {
    projectId: string;
    clientEmail: string;
    privateKey: string;
    tokenUri: string;
    dryRun: boolean;
    timeoutMs: number;
  } | null;
  dispatcher: { enabled: boolean; pollIntervalMs: number; maxAttempts: number };
  dispatchSecret: string | undefined;
};

export type MediaConfig = {
  /** Whether HEIC uploads are decoded. JPEG, PNG and WebP are always accepted. */
  heicEnabled: boolean;
  /** Null when R2 is not configured: notification images cannot be uploaded, text notifications are unaffected. */
  r2: {
    accountId: string;
    accessKeyId: string;
    /** Never logged, never returned from any endpoint, never exposed to the admin front end. */
    secretAccessKey: string;
    bucket: string;
    /** Trusted public origin (no trailing slash) that serves the bucket, e.g. https://media.example.org. */
    publicBaseUrl: string;
    timeoutMs: number;
  } | null;
  /**
   * Null when the private member-photo bucket is not configured: avatar and progress-photo routes answer 503 and
   * nothing else is affected. Parsed from the `R2_PRIVATE_*` variables (see shared/private-media/private-media-config.ts).
   */
  privateMedia: PrivateMediaConfig | null;
};

/** RevenueCat webhook settings; null when REVENUECAT_WEBHOOK_AUTHORIZATION is unset (route not mounted). */
export type RevenueCatWebhookConfig = {
  authorization: string;
  signingSecret: string | null;
  /** Upper-case RevenueCat `environment` values accepted, e.g. ["SANDBOX"]. */
  environments: string[];
  /** Upper-case RevenueCat `store` values accepted, e.g. ["TEST_STORE", "PLAY_STORE"]. */
  stores: string[];
  /** RevenueCat app ids (event `app_id`, case kept) accepted; empty = any app of the project. */
  appIds: string[];
};

const REVENUECAT_ENVIRONMENTS = ['SANDBOX', 'PRODUCTION'];

const upperList = (value: string): string[] =>
  value
    .split(',')
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);

function parseRevenueCat(parsed: z.output<typeof appSchema>, issues: string[]): RevenueCatWebhookConfig | null {
  const authorization = parsed.REVENUECAT_WEBHOOK_AUTHORIZATION?.trim();
  const signingSecret = parsed.REVENUECAT_WEBHOOK_SIGNING_SECRET?.trim() || null;
  if (!authorization) {
    if (signingSecret) issues.push('REVENUECAT_WEBHOOK_SIGNING_SECRET: requires REVENUECAT_WEBHOOK_AUTHORIZATION');
    return null;
  }
  if (authorization.length < 32) issues.push('REVENUECAT_WEBHOOK_AUTHORIZATION: must be at least 32 characters');
  if (signingSecret && signingSecret.length < 16) {
    issues.push('REVENUECAT_WEBHOOK_SIGNING_SECRET: must be at least 16 characters');
  }
  const environments = upperList(parsed.REVENUECAT_WEBHOOK_ENVIRONMENTS);
  const stores = upperList(parsed.REVENUECAT_WEBHOOK_STORES);
  if (environments.length === 0) issues.push('REVENUECAT_WEBHOOK_ENVIRONMENTS: must name at least one environment');
  if (stores.length === 0) issues.push('REVENUECAT_WEBHOOK_STORES: must name at least one store');
  const unknown = environments.filter((e) => !REVENUECAT_ENVIRONMENTS.includes(e));
  if (unknown.length > 0) {
    issues.push(`REVENUECAT_WEBHOOK_ENVIRONMENTS: unknown value ${unknown.join(', ')} (use SANDBOX or PRODUCTION)`);
  }
  // Sandbox and real purchases never share a database: one deployment takes one of them.
  if (environments.includes('SANDBOX') && environments.includes('PRODUCTION')) {
    issues.push('REVENUECAT_WEBHOOK_ENVIRONMENTS: SANDBOX and PRODUCTION cannot be accepted by the same deployment');
  }
  if (stores.includes('TEST_STORE') && environments.includes('PRODUCTION')) {
    issues.push('REVENUECAT_WEBHOOK_STORES: TEST_STORE is only for SANDBOX deployments');
  }
  const appIds = [...new Set(parsed.REVENUECAT_WEBHOOK_APP_IDS.split(',').map((id) => id.trim()).filter(Boolean))];
  // A production server never takes sandbox or Test Store purchases, and only the production app's purchases.
  if (parsed.NODE_ENV === 'production') {
    if (environments.includes('SANDBOX')) issues.push('REVENUECAT_WEBHOOK_ENVIRONMENTS: SANDBOX is not allowed in production');
    if (stores.includes('TEST_STORE')) issues.push('REVENUECAT_WEBHOOK_STORES: TEST_STORE is not allowed in production');
    if (appIds.length === 0) issues.push('REVENUECAT_WEBHOOK_APP_IDS: required in production');
  }
  return { authorization, signingSecret, environments, stores, appIds };
}

export type AppConfig = {
  env: 'development' | 'test' | 'production';
  isProduction: boolean;
  http: {
    host: string;
    port: number;
    trustProxy: number;
    bodyLimit: string;
    corsOrigins: string[];
    shutdownTimeoutMs: number;
  };
  log: { level: string; pretty: boolean };
  database: DatabaseConfig;
  auth: {
    accessTokenSecret: string;
    issuer: string;
    audience: string;
    accessTokenTtlSeconds: number;
    refreshTokenTtlDays: number;
    publicRegistration: boolean;
  };
  /** Member eligibility policy (MEMBER_MIN_AGE). */
  members: { minimumAge: number };
  security: { hmacSecret: string };
  gemini: { apiKey?: string; model: string; fallbackModel: string; proxySecret?: string };
  /** Internal Python AI backend (serves AI Coach chat). url/serviceSecret are required to start the server. */
  aiBackend: {
    url?: string;
    serviceSecret?: string;
    timeoutMs: number;
    streamingEnabled?: boolean;
  };
  /** Outbound e-mail. `none` means no delivery channel is configured, so password reset stays disabled. */
  email: EmailConfig;
  notifications: NotificationsConfig;
  /** Runs the subscription lifecycle pass in this process every `intervalMs` when enabled. */
  subscriptions: { lifecycle: { enabled: boolean; intervalMs: number }; revenueCat: RevenueCatWebhookConfig | null };
  media: MediaConfig;
  rateLimit: { windowMs: number; max: number; authMax: number };
  idempotency: { ttlSeconds: number; leaseSeconds: number };
  /**
   * Shared state for running several API instances (rate-limit counters, locks, stream idempotency, token replay).
   * Null when REDIS_URL is unset: everything stays in process memory, exact for a single instance.
   * PostgreSQL remains the system of record; nothing in Redis is needed to rebuild application data.
   */
  redis: RedisConfig | null;
  /**
   * Semantic response cache for eligible AI Coach answers (AI_SEMANTIC_CACHE_*). Disabled by default; requires
   * Redis (answers) and the pgvector index from migration 0034. See docs/semantic-cache.md.
   */
  aiSemanticCache: SemanticCacheConfig;
};

type Env = Record<string, string | undefined>;

const PLACEHOLDER = /change[-_ ]?me|placeholder|example|secret123/i;

const formatIssues = (error: z.ZodError): string[] =>
  error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);

function productionIssues(parsed: z.output<typeof appSchema>, env: Env): string[] {
  const issues: string[] = [];
  for (const key of ['JWT_ACCESS_SECRET', 'HMAC_SECRET'] as const) {
    if (PLACEHOLDER.test(parsed[key]))
      issues.push(`${key}: placeholder values are not allowed in production`);
  }
  if (parsed.JWT_ACCESS_SECRET === parsed.HMAC_SECRET) {
    issues.push('HMAC_SECRET: must differ from JWT_ACCESS_SECRET');
  }
  if (parsed.CORS_ORIGINS.some((origin) => !origin.startsWith('https://'))) {
    issues.push('CORS_ORIGINS: production origins must use https');
  }
  if (parsed.LOG_PRETTY) issues.push('LOG_PRETTY: must be false in production');
  if (env.AUTH_PUBLIC_REGISTRATION === undefined) {
    issues.push('AUTH_PUBLIC_REGISTRATION: must be set explicitly in production');
  }
  if (env.MEMBER_MIN_AGE === undefined) {
    issues.push('MEMBER_MIN_AGE: must be set explicitly in production (the member age eligibility policy)');
  }
  return issues;
}

function corsIssues(origins: readonly string[]): string[] {
  return origins.flatMap((origin) => {
    if (origin === '*') return ['CORS_ORIGINS: wildcard "*" is not allowed; list origins explicitly'];
    try {
      return new URL(origin).origin === origin ? [] : [`CORS_ORIGINS: "${origin}" is not a bare origin`];
    } catch {
      return [`CORS_ORIGINS: "${origin}" is not a valid URL`];
    }
  });
}

/** `addr@host.tld` or `Display Name <addr@host.tld>`; no control characters, so it is safe in a header-like field. */
const EMAIL_ADDRESS = '[^\\s<>@,;"]+@[^\\s<>@,;"]+\\.[^\\s<>@,;"]+';
const EMAIL_FROM_PATTERN = new RegExp(`^(?:[^<>\\r\\n]*[^<>\\s]\\s*<${EMAIL_ADDRESS}>|${EMAIL_ADDRESS})$`);

/** Issues name keys and rules only. The API key and sender are never echoed. */
function emailIssues(parsed: z.output<typeof appSchema>): string[] {
  if (parsed.EMAIL_PROVIDER !== 'resend') return [];
  const issues: string[] = [];
  if (!parsed.EMAIL_API_KEY?.trim()) issues.push('EMAIL_API_KEY: required when EMAIL_PROVIDER=resend');
  const from = parsed.EMAIL_FROM?.trim();
  if (!from) issues.push('EMAIL_FROM: required when EMAIL_PROVIDER=resend');
  else if (!EMAIL_FROM_PATTERN.test(from)) {
    issues.push('EMAIL_FROM: must look like "noreply@example.org" or "Name <noreply@example.org>"');
  }
  return issues;
}

const MIN_AI_BACKEND_SECRET_LENGTH = 32;

/** Format checks for values that are present. Issues name keys and rules only; the secret is never echoed. */
function aiBackendIssues(parsed: z.output<typeof appSchema>): string[] {
  const issues: string[] = [];
  const url = parsed.AI_BACKEND_URL?.trim();
  if (url && !/^https?:\/\/[^\s/]+/i.test(url))
    issues.push('AI_BACKEND_URL: must start with http:// or https://');
  const secret = parsed.AI_BACKEND_SERVICE_SECRET?.trim();
  if (secret && secret.length < MIN_AI_BACKEND_SECRET_LENGTH) {
    issues.push(`AI_BACKEND_SERVICE_SECRET: must be at least ${MIN_AI_BACKEND_SECRET_LENGTH} characters`);
  }
  return issues;
}

/**
 * The AI Coach is served only by the Python AI backend, so the server cannot start without it.
 * Returns the config with `url` and `serviceSecret` narrowed to strings, or throws a `ConfigError`
 * naming the missing keys (never values).
 */
export function assertAiBackendConfigured(config: AppConfig): AppConfig & {
  aiBackend: { url: string; serviceSecret: string; timeoutMs: number; streamingEnabled: boolean };
} {
  const { url, serviceSecret, timeoutMs } = config.aiBackend;
  const streamingEnabled = Boolean(config.aiBackend.streamingEnabled);
  const issues: string[] = [];
  if (!url)
    issues.push(
      'AI_BACKEND_URL: required (AI Coach chat is served by the Python AI backend, see ai-backend/README.md)',
    );
  if (!serviceSecret)
    issues.push(
      'AI_BACKEND_SERVICE_SECRET: required (>= 32 characters; must equal AI_SERVICE_JWT_SECRET in ai-backend)',
    );
  if (issues.length > 0 || !url || !serviceSecret) throw new ConfigError(issues);
  return { ...config, aiBackend: { url, serviceSecret, timeoutMs, streamingEnabled } };
}

function toEmailConfig(parsed: z.output<typeof appSchema>): EmailConfig {
  if (parsed.EMAIL_PROVIDER !== 'resend') return { provider: 'none' };
  return {
    provider: 'resend',
    apiKey: parsed.EMAIL_API_KEY!.trim(),
    from: parsed.EMAIL_FROM!.trim(),
    timeoutMs: parsed.EMAIL_TIMEOUT_MS,
  };
}

interface ParsedServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  tokenUri: string | undefined;
}

/**
 * Reads the service-account key. Issues name the variable and the rule only: neither the key material nor any
 * fragment of the parse error (which can quote the input) is ever echoed.
 */
function parseServiceAccount(
  parsed: z.output<typeof appSchema>,
  issues: string[],
): ParsedServiceAccount | null {
  const raw = parsed.FCM_SERVICE_ACCOUNT_JSON?.trim();
  const encoded = parsed.FCM_SERVICE_ACCOUNT_BASE64?.trim();
  if (!raw && !encoded) return null;

  let source = raw;
  let key = 'FCM_SERVICE_ACCOUNT_JSON';
  if (!source) {
    key = 'FCM_SERVICE_ACCOUNT_BASE64';
    source = Buffer.from(encoded!, 'base64').toString('utf8');
  }

  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    issues.push(`${key}: must be a service-account JSON document`);
    return null;
  }
  const record = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const text = (name: string): string => {
    const value = record[name];
    return typeof value === 'string' ? value.trim() : '';
  };
  const clientEmail = text('client_email');
  const privateKey = text('private_key');
  const projectId = parsed.FCM_PROJECT_ID?.trim() || text('project_id');
  if (!clientEmail) issues.push(`${key}: missing client_email`);
  if (!/-----BEGIN PRIVATE KEY-----/.test(privateKey))
    issues.push(`${key}: missing or malformed private_key`);
  if (!projectId) issues.push(`${key}: missing project_id (or set FCM_PROJECT_ID)`);
  if (issues.length > 0 && (!clientEmail || !privateKey || !projectId)) return null;
  return { projectId, clientEmail, privateKey, tokenUri: text('token_uri') || undefined };
}

const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';

/** Only Google token endpoints are trusted, so a tampered key file cannot redirect the signed assertion. */
function trustedTokenUri(candidate: string | undefined): string {
  try {
    const url = new URL(candidate ?? GOOGLE_TOKEN_URI);
    return url.protocol === 'https:' && url.hostname.endsWith('.googleapis.com')
      ? url.toString()
      : GOOGLE_TOKEN_URI;
  } catch {
    return GOOGLE_TOKEN_URI;
  }
}

function toNotificationsConfig(
  parsed: z.output<typeof appSchema>,
  account: ParsedServiceAccount | null,
): NotificationsConfig {
  return {
    fcm: account
      ? {
          projectId: account.projectId,
          clientEmail: account.clientEmail,
          privateKey: account.privateKey,
          tokenUri: trustedTokenUri(account.tokenUri),
          dryRun: parsed.FCM_DRY_RUN,
          timeoutMs: parsed.FCM_REQUEST_TIMEOUT_MS,
        }
      : null,
    dispatcher: {
      enabled: parsed.NOTIFICATIONS_DISPATCHER_ENABLED,
      pollIntervalMs: parsed.NOTIFICATIONS_POLL_INTERVAL_MS,
      maxAttempts: parsed.NOTIFICATIONS_MAX_ATTEMPTS,
    },
    dispatchSecret: parsed.NOTIFICATIONS_DISPATCH_SECRET?.trim() || undefined,
  };
}

const R2_KEYS = [
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET',
  'R2_PUBLIC_BASE_URL',
] as const;

/**
 * The origin to build public image URLs from, or null when `raw` is not acceptable. https only (FCM refuses
 * plain-http images); a bare origin, so a URL is always `<origin>/<object key>`; and not the private S3 API host,
 * which needs signed requests and cannot be opened by a phone.
 */
function publicMediaOrigin(raw: string): string | null {
  try {
    const url = new URL(raw);
    const bareOrigin =
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash &&
      !url.hostname.endsWith('.r2.cloudflarestorage.com');
    return bareOrigin ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Reads the R2 settings. Either none of the four public-bucket variables are set (feature off; the account id is
 * shared with the private bucket and does not count) or all five are, and valid. Issues name
 * the variable and the rule only: the access key, the secret and the URL are never echoed.
 */
function parseR2Config(parsed: z.output<typeof appSchema>, issues: string[]): MediaConfig['r2'] {
  const value = (key: (typeof R2_KEYS)[number]): string => parsed[key]?.trim() ?? '';
  // R2_ACCOUNT_ID is shared with the private member-photo bucket (R2_PRIVATE_*), so on its own it does not mean the
  // public bucket is being set up: a deployment may configure only private media. Any of the other four does.
  if (R2_KEYS.every((key) => key === 'R2_ACCOUNT_ID' || !value(key))) return null;

  const missing = R2_KEYS.filter((key) => !value(key));
  if (missing.length > 0) {
    for (const key of missing) {
      issues.push(`${key}: required when any R2_* variable is set (set all five together, or none)`);
    }
    return null;
  }

  const before = issues.length;
  if (!/^[0-9a-f]{32}$/i.test(value('R2_ACCOUNT_ID'))) {
    issues.push('R2_ACCOUNT_ID: must be the 32-character Cloudflare account id');
  }
  for (const key of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const) {
    if (/\s/.test(value(key))) issues.push(`${key}: must not contain whitespace`);
  }
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(value('R2_BUCKET'))) {
    issues.push('R2_BUCKET: must be a bucket name (3-63 lowercase letters, digits or hyphens)');
  }

  const origin = publicMediaOrigin(value('R2_PUBLIC_BASE_URL'));
  if (!origin) {
    issues.push(
      'R2_PUBLIC_BASE_URL: must be the public https origin of the bucket, e.g. https://media.example.org ' +
        '(no path, query or credentials, and not the r2.cloudflarestorage.com API host)',
    );
  }
  if (issues.length > before || !origin) return null;

  return {
    accountId: value('R2_ACCOUNT_ID'),
    accessKeyId: value('R2_ACCESS_KEY_ID'),
    secretAccessKey: value('R2_SECRET_ACCESS_KEY'),
    bucket: value('R2_BUCKET'),
    publicBaseUrl: origin,
    timeoutMs: parsed.R2_REQUEST_TIMEOUT_MS,
  };
}

const toDatabaseConfig = (parsed: z.output<typeof databaseSchema>): DatabaseConfig => ({
  url: parsed.DATABASE_URL,
  poolMax: parsed.DATABASE_POOL_MAX,
  connectionTimeoutMs: parsed.DATABASE_CONNECTION_TIMEOUT_MS,
  idleTimeoutMs: parsed.DATABASE_IDLE_TIMEOUT_MS,
  statementTimeoutMs: parsed.DATABASE_STATEMENT_TIMEOUT_MS,
  ssl: parsed.DATABASE_SSL,
});

/** Database-only configuration, so migration/seed scripts don't need app secrets. */
export function loadDatabaseConfig(env: Env = process.env): DatabaseConfig {
  const result = databaseSchema.safeParse(env);
  if (!result.success) throw new ConfigError(formatIssues(result.error));
  return toDatabaseConfig(result.data);
}

export function loadConfig(env: Env = process.env): AppConfig {
  const result = appSchema.safeParse(env);
  if (!result.success) throw new ConfigError(formatIssues(result.error));
  const parsed = result.data;

  const issues = [...corsIssues(parsed.CORS_ORIGINS), ...emailIssues(parsed), ...aiBackendIssues(parsed)];
  const serviceAccount = parseServiceAccount(parsed, issues);
  const r2 = parseR2Config(parsed, issues);
  // The private member-photo bucket reads its own R2_PRIVATE_* variables and is checked against the public bucket's
  // settings so the two can never be the same bucket or the same token. Its issues name variables, never values.
  const privateMedia = parsePrivateMediaConfig(env, {
    timeoutMs: parsed.R2_REQUEST_TIMEOUT_MS,
    publicBucket: r2 ? { bucket: r2.bucket, accessKeyId: r2.accessKeyId } : null,
  });
  issues.push(...privateMedia.issues);
  // REDIS_* is read by its own parser; issues name variables and rules, never the URL (it carries the password).
  const redis = parseRedisConfig(env, {
    isProduction: parsed.NODE_ENV === 'production',
    nodeEnv: parsed.NODE_ENV,
  });
  issues.push(...redis.issues);
  // AI_SEMANTIC_CACHE_* has its own parser too; enabling it without Redis is reported here, never silently ignored.
  const semanticCache = parseSemanticCacheConfig(env, { redisConfigured: redis.config !== null });
  issues.push(...semanticCache.issues);
  const dispatchSecret = parsed.NOTIFICATIONS_DISPATCH_SECRET?.trim();
  if (dispatchSecret && dispatchSecret.length < 32) {
    issues.push('NOTIFICATIONS_DISPATCH_SECRET: must be at least 32 characters');
  }
  const revenueCat = parseRevenueCat(parsed, issues);
  if (parsed.NODE_ENV === 'production') issues.push(...productionIssues(parsed, env));
  if (issues.length > 0) throw new ConfigError(issues);

  return {
    env: parsed.NODE_ENV,
    isProduction: parsed.NODE_ENV === 'production',
    http: {
      host: parsed.HOST,
      port: parsed.PORT,
      trustProxy: parsed.TRUST_PROXY,
      bodyLimit: parsed.BODY_LIMIT,
      corsOrigins: parsed.CORS_ORIGINS,
      shutdownTimeoutMs: parsed.SHUTDOWN_TIMEOUT_MS,
    },
    log: { level: parsed.LOG_LEVEL, pretty: parsed.LOG_PRETTY },
    database: toDatabaseConfig(parsed),
    auth: {
      accessTokenSecret: parsed.JWT_ACCESS_SECRET,
      issuer: parsed.JWT_ISSUER,
      audience: parsed.JWT_AUDIENCE,
      accessTokenTtlSeconds: parsed.ACCESS_TOKEN_TTL_SECONDS,
      refreshTokenTtlDays: parsed.REFRESH_TOKEN_TTL_DAYS,
      publicRegistration: parsed.AUTH_PUBLIC_REGISTRATION,
    },
    members: { minimumAge: parsed.MEMBER_MIN_AGE },
    security: { hmacSecret: parsed.HMAC_SECRET },
    gemini: {
      apiKey: parsed.GEMINI_API_KEY,
      model: parsed.GEMINI_MODEL,
      fallbackModel: parsed.GEMINI_FALLBACK_MODEL,
      ...(parsed.GEMINI_PROXY_SECRET?.trim()
        ? { proxySecret: parsed.GEMINI_PROXY_SECRET.trim() }
        : {}),
    },
    aiBackend: {
      ...(parsed.AI_BACKEND_URL?.trim() ? { url: parsed.AI_BACKEND_URL.trim() } : {}),
      ...(parsed.AI_BACKEND_SERVICE_SECRET?.trim()
        ? { serviceSecret: parsed.AI_BACKEND_SERVICE_SECRET.trim() }
        : {}),
      timeoutMs: parsed.AI_BACKEND_TIMEOUT_MS,
      streamingEnabled: parsed.AI_COACH_STREAMING_ENABLED,
    },
    email: toEmailConfig(parsed),
    notifications: toNotificationsConfig(parsed, serviceAccount),
    subscriptions: {
      lifecycle: {
        enabled: parsed.SUBSCRIPTION_LIFECYCLE_ENABLED,
        intervalMs: parsed.SUBSCRIPTION_LIFECYCLE_INTERVAL_MS,
      },
      revenueCat,
    },
    media: { r2, heicEnabled: parsed.IMAGE_HEIC_ENABLED, privateMedia: privateMedia.config },
    rateLimit: {
      windowMs: parsed.RATE_LIMIT_WINDOW_MS,
      max: parsed.RATE_LIMIT_MAX,
      authMax: parsed.AUTH_RATE_LIMIT_MAX,
    },
    idempotency: {
      ttlSeconds: parsed.IDEMPOTENCY_TTL_HOURS * 3_600,
      leaseSeconds: parsed.IDEMPOTENCY_LEASE_SECONDS,
    },
    redis: redis.config,
    aiSemanticCache: semanticCache.config,
  };
}
