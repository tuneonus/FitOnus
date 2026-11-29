import { performance } from 'node:perf_hooks';
import {
  ClientClosedError,
  ClientOfflineError,
  ConnectionTimeoutError,
  createClient,
  ErrorReply,
  SocketClosedUnexpectedlyError,
  SocketTimeoutError,
  TimeoutError,
} from '@redis/client';
import type { Logger } from '../logging/logger.js';
import type { RedisConfig } from './redis-config.js';
import { RedisOperationError, type RedisGateway, type RedisScript } from './redis-gateway.js';
import {
  defaultRedisMetrics,
  type RedisErrorClass,
  type RedisMetricsRegistry,
  type RedisOperation,
} from './redis-metrics.js';

/** The slice of the node-redis client this class uses, so tests can drive the lifecycle without a server. */
export interface RedisClientLike {
  readonly isReady: boolean;
  connect(): Promise<unknown>;
  close(): Promise<void>;
  destroy(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  evalSha(sha1: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  ping(): Promise<unknown>;
}

export type RedisClientFactory = (config: RedisConfig) => RedisClientLike;

/**
 * Exponential back-off with jitter, capped, never giving up. Giving up would leave a permanently dead client in a
 * process that keeps serving traffic; retrying forever lets Redis come back on its own while the fail-open and
 * fail-closed policies cover the gap. Jitter keeps many instances from reconnecting in lock-step after an outage.
 */
export function reconnectDelayMs(
  retries: number,
  maxDelayMs: number,
  random: () => number = Math.random,
): number {
  const exponential = Math.min(maxDelayMs, 100 * 2 ** Math.min(retries, 16));
  return Math.round(exponential / 2 + random() * (exponential / 2));
}

/**
 * The production client. Settings that matter:
 * - `disableOfflineQueue`: while disconnected, commands fail at once instead of piling up in memory and firing
 *   late; a rate-limit check that would run after its request already timed out is worse than a fast fallback.
 * - `commandOptions.timeout`: bounds a command while it waits in the client's queue. node-redis drops this timer
 *   once the command is written to the socket, so `RedisConnection` adds its own deadline for the reply
 *   (`withDeadline`); together they keep a slow, paused or half-open Redis from stalling a request.
 * - `commandsQueueMaxLength`: back-pressure; if Redis falls behind, new commands fail instead of using up memory.
 * - TLS is taken from the URL (`rediss://`), with certificate verification left on.
 */
export const createRedisClient: RedisClientFactory = (config) =>
  createClient({
    url: config.url,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 2_000,
    commandOptions: { timeout: config.commandTimeoutMs },
    socket: {
      connectTimeout: config.connectTimeoutMs,
      keepAlive: true,
      reconnectStrategy: (retries: number) => reconnectDelayMs(retries, config.maxReconnectDelayMs),
    },
  });

/** Maps a client error onto a bounded class. Never inspects or keeps the message (it may quote a key). */
export function classifyRedisError(error: unknown): RedisErrorClass {
  if (
    error instanceof TimeoutError ||
    error instanceof SocketTimeoutError ||
    error instanceof ConnectionTimeoutError
  ) {
    return 'timeout';
  }
  if (
    error instanceof ClientOfflineError ||
    error instanceof ClientClosedError ||
    error instanceof SocketClosedUnexpectedlyError
  ) {
    return 'connection';
  }
  if (error instanceof ErrorReply) return 'reply';
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^(ECONN|ENOTFOUND|EAI_AGAIN|EPIPE|ETIMEDOUT|EHOSTUNREACH)/.test(code)) {
    return 'connection';
  }
  return 'other';
}

/** Log-safe description of a client error: its class name and errno code only. */
function safeErrorFields(error: unknown): { errorName: string; errorCode?: string } {
  const errorName = error instanceof Error ? error.constructor.name : typeof error;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z_]{2,32}$/.test(code)
    ? { errorName, errorCode: code }
    : { errorName };
}

const isNoScript = (error: unknown): boolean =>
  error instanceof ErrorReply && error.message.startsWith('NOSCRIPT');

/**
 * Settles with `work`'s outcome, or rejects with `TimeoutError` after `timeoutMs`, whichever comes first.
 *
 * node-redis's `commandOptions.timeout` stops applying once a command has been written to the socket, so a command
 * already sent to a hung server (paused, overloaded, or a connection that silently stopped delivering) would wait
 * for its reply indefinitely, and with it every request behind a rate limiter. Only the caller stops waiting here:
 * the command stays in node-redis's reply queue, so its late reply is still consumed in order and the connection
 * stays in sync.
 */
function withDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError()), timeoutMs);
    timer.unref();
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * Owns the single Redis connection for this process: connect, reconnect, bounded commands, a periodic health
 * check, metrics and graceful shutdown.
 *
 * Logging: state transitions only (ready, lost, recovered), never every retry, and never the URL, a key, a
 * script argument or a server error message. The host name and TLS flag are logged because neither is secret.
 */
export class RedisConnection implements RedisGateway {
  private readonly client: RedisClientLike;
  private readonly metrics: RedisMetricsRegistry;
  private readonly logger: Logger | undefined;
  private healthTimer: NodeJS.Timeout | undefined;
  private started = false;
  private stopped = false;
  private everReady = false;
  private reconnects = 0;

  constructor(
    private readonly config: RedisConfig,
    options: { logger?: Logger; metrics?: RedisMetricsRegistry; clientFactory?: RedisClientFactory } = {},
  ) {
    this.logger = options.logger;
    this.metrics = options.metrics ?? defaultRedisMetrics;
    this.client = (options.clientFactory ?? createRedisClient)(config);
    this.attachListeners();
  }

  /**
   * Opens the connection and waits at most `waitMs` for it to become ready. Never throws: if Redis is down at boot
   * the API still starts (fail-open features use their fallback, fail-closed ones refuse) and the client keeps
   * reconnecting in the background.
   */
  async start(waitMs: number = this.config.connectTimeoutMs): Promise<boolean> {
    if (this.started) return this.client.isReady;
    this.started = true;
    this.metrics.setState('connecting');
    this.logger?.info({ redisHost: this.config.host, tls: this.config.tls }, 'Connecting to Redis');

    const connected = this.client.connect().then(
      () => true,
      (error: unknown) => {
        // Only reached when the client is closed during connect (shutdown); the strategy itself never gives up.
        if (!this.stopped) this.logger?.error(safeErrorFields(error), 'Redis connection attempt aborted');
        return false;
      },
    );
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), waitMs);
      timer.unref();
    });
    const ready = await Promise.race([connected, timedOut]);
    clearTimeout(timer);
    if (!ready) {
      this.logger?.error(
        { redisHost: this.config.host, waitMs },
        'Redis not ready at startup: starting without it (fail-open features use local fallbacks; fail-closed ones answer 503)',
      );
    }
    this.startHealthChecks();
    return ready;
  }

  isAvailable(): boolean {
    return !this.stopped && this.client.isReady;
  }

  async evalScript(
    operation: RedisOperation,
    script: RedisScript,
    keys: readonly string[],
    args: readonly string[],
  ): Promise<unknown> {
    const startedAt = performance.now();
    const options = { keys: [...keys], arguments: [...args] };
    try {
      // One deadline for the whole operation, the NOSCRIPT reload included.
      const reply = await withDeadline(this.runScript(script, options), this.config.commandTimeoutMs);
      this.metrics.recordOperation({ operation, durationMs: performance.now() - startedAt, outcome: 'ok' });
      return reply;
    } catch (error) {
      const errorClass = classifyRedisError(error);
      this.metrics.recordOperation({
        operation,
        durationMs: performance.now() - startedAt,
        outcome: 'error',
        errorClass,
      });
      throw new RedisOperationError(operation, errorClass, { cause: error });
    }
  }

  private async runScript(
    script: RedisScript,
    options: { keys: string[]; arguments: string[] },
  ): Promise<unknown> {
    try {
      return await this.client.evalSha(script.sha1, options);
    } catch (error) {
      // First use after a Redis restart or SCRIPT FLUSH: load the script by sending it once in full.
      if (!isNoScript(error)) throw error;
      return this.client.eval(script.source, options);
    }
  }

  /** One PING, timed and bounded. Throws `RedisOperationError` when Redis does not answer in time. */
  async ping(): Promise<number> {
    const startedAt = performance.now();
    try {
      await withDeadline(this.client.ping(), this.config.commandTimeoutMs);
      const durationMs = performance.now() - startedAt;
      this.metrics.recordOperation({ operation: 'ping', durationMs, outcome: 'ok' });
      return durationMs;
    } catch (error) {
      const errorClass = classifyRedisError(error);
      this.metrics.recordOperation({
        operation: 'ping',
        durationMs: performance.now() - startedAt,
        outcome: 'error',
        errorClass,
      });
      throw new RedisOperationError('ping', errorClass, { cause: error });
    }
  }

  /**
   * Graceful shutdown: stop the health check, let in-flight commands finish (`close` waits for their replies),
   * and force the socket shut if that takes longer than `timeoutMs`. Never throws.
   */
  async stop(timeoutMs = 2_000): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = undefined;
    if (!this.started) {
      this.metrics.setState('closed');
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    const forced = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      timer.unref();
    });
    try {
      const outcome = await Promise.race([this.client.close().then(() => 'closed' as const), forced]);
      if (outcome === 'timeout') this.client.destroy();
    } catch {
      // Closing a client that never connected rejects; there is nothing left to release.
      this.client.destroy();
    } finally {
      clearTimeout(timer);
      this.metrics.setState('closed');
      this.logger?.info('Redis connection closed');
    }
  }

  private startHealthChecks(): void {
    if (this.healthTimer || this.stopped) return;
    this.healthTimer = setInterval(() => void this.checkHealth(), this.config.healthCheckIntervalMs);
    this.healthTimer.unref();
  }

  /** Records availability. A failed PING while "ready" usually precedes a socket error and reconnect. */
  async checkHealth(): Promise<boolean> {
    if (this.stopped) return false;
    if (!this.client.isReady) {
      this.metrics.recordHealthCheck(false, 0);
      return false;
    }
    try {
      const durationMs = await this.ping();
      this.metrics.recordHealthCheck(true, durationMs);
      return true;
    } catch {
      this.metrics.recordHealthCheck(false, 0);
      return false;
    }
  }

  private attachListeners(): void {
    // Without an 'error' listener node-redis would throw from the EventEmitter and crash the process.
    this.client.on('error', (error: unknown) => {
      this.metrics.recordConnectionEvent('error');
      // Logged once per outage (the first error after being ready, or the first at boot), not per retry.
      if (this.reconnects === 0 && !this.stopped) {
        this.logger?.error(
          { redisHost: this.config.host, ...safeErrorFields(error) },
          'Redis connection error',
        );
      }
    });
    this.client.on('connect', () => this.metrics.recordConnectionEvent('connect'));
    this.client.on('ready', () => {
      this.metrics.recordConnectionEvent('ready');
      this.metrics.setState('ready');
      const recovered = this.everReady;
      this.everReady = true;
      const attempts = this.reconnects;
      this.reconnects = 0;
      this.logger?.info(
        {
          redisHost: this.config.host,
          tls: this.config.tls,
          ...(recovered ? { reconnectAttempts: attempts } : {}),
        },
        recovered ? 'Redis connection recovered' : 'Redis connection ready',
      );
    });
    this.client.on('reconnecting', () => {
      this.metrics.recordConnectionEvent('reconnecting');
      this.metrics.setState(this.everReady ? 'reconnecting' : 'connecting');
      this.reconnects += 1;
      if (this.reconnects === 1 && this.everReady) {
        this.logger?.warn({ redisHost: this.config.host }, 'Redis connection lost; reconnecting');
      }
    });
    this.client.on('end', () => this.metrics.setState('closed'));
  }
}
