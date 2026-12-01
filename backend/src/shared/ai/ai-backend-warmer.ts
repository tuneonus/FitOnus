import type { Logger } from '../logging/logger.js';

/** Render's free tier needs about 50 s to wake a sleeping service; wait a little longer than that. */
export const DEFAULT_WARM_UP_TIMEOUT_MS = 70_000;
/** A service that answered this recently is treated as awake (Render free sleeps after 15 idle minutes). */
export const DEFAULT_WARM_TTL_MS = 5 * 60_000;

export interface AiBackendWarmerOptions {
  baseUrl: string;
  timeoutMs?: number;
  warmTtlMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  logger?: Pick<Logger, 'info' | 'warn'>;
}

/**
 * Wakes the Python AI backend before a user's first AI request, so a host that sleeps when idle
 * (Render free tier) is awake by the time the request arrives instead of failing it with a 503.
 *
 * It calls the unauthenticated liveness probe only: no Gemini call, no cost, no user data. Concurrent
 * callers share one in-flight probe, and a recent success answers immediately without a request.
 */
export class AiBackendWarmer {
  private readonly liveUrl: string;
  private readonly timeoutMs: number;
  private readonly warmTtlMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private lastReadyAt: number | null = null;
  private inFlight: Promise<boolean> | null = null;

  constructor(private readonly options: AiBackendWarmerOptions) {
    this.liveUrl = `${options.baseUrl.replace(/\/+$/, '')}/health/live`;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_WARM_UP_TIMEOUT_MS;
    this.warmTtlMs = options.warmTtlMs ?? DEFAULT_WARM_TTL_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /** Resolves true once the AI backend answers its liveness probe, false if it did not in time. Never throws. */
  warmUp(): Promise<boolean> {
    if (this.lastReadyAt !== null && this.now() - this.lastReadyAt < this.warmTtlMs) {
      return Promise.resolve(true);
    }
    if (!this.inFlight) {
      this.inFlight = this.probe().finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  private async probe(): Promise<boolean> {
    const startedAt = this.now();
    try {
      const response = await this.fetchImpl(this.liveUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        this.options.logger?.warn({ status: response.status }, 'ai.warmup.not_ready');
        return false;
      }
      this.lastReadyAt = this.now();
      const durationMs = this.lastReadyAt - startedAt;
      // A slow answer means the service was asleep; worth seeing in the logs.
      if (durationMs > 5_000) this.options.logger?.info({ durationMs }, 'ai.warmup.woke_backend');
      return true;
    } catch (error) {
      this.options.logger?.warn(
        { errorName: error instanceof Error ? error.name : 'unknown' },
        'ai.warmup.failed',
      );
      return false;
    }
  }
}
