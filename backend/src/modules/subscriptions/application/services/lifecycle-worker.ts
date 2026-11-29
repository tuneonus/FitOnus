import type { LifecycleRunSummary, RunSubscriptionLifecycleUseCase } from '../use-cases/run-lifecycle.js';

export interface LifecycleWorkerLogger {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/**
 * Runs the subscription lifecycle pass on an interval, the same way the notification dispatcher and the private
 * media purger run theirs: one pass at a time per process, `stop()` waits for the pass in flight. Any number of
 * instances may run it (claims use SKIP LOCKED and every notice is recorded once).
 */
export class SubscriptionLifecycleWorker {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<LifecycleRunSummary | null> | null = null;

  constructor(
    private readonly deps: {
      run: Pick<RunSubscriptionLifecycleUseCase, 'execute'>;
      intervalMs: number;
      logger?: LifecycleWorkerLogger;
      /** Called after a pass that queued notices, e.g. to wake the notification dispatcher. */
      onNoticesQueued?: () => void;
    },
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.runOnce(), this.deps.intervalMs);
    this.timer.unref();
    void this.runOnce();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  /** One pass; concurrent calls share the pass in flight. Resolves null when the pass failed (it is logged). */
  runOnce(): Promise<LifecycleRunSummary | null> {
    if (this.running) return this.running;
    const run = this.deps.run
      .execute()
      .then((summary) => {
        const queued = summary.expired + summary.expiryReminders + summary.usageWarnings;
        if (queued > 0 || summary.warningsProcessed > 0) {
          this.deps.logger?.info({ ...summary }, 'Subscription lifecycle pass finished');
        }
        if (queued > 0) this.deps.onNoticesQueued?.();
        return summary;
      })
      .catch((error: unknown) => {
        this.deps.logger?.error({ err: error }, 'Subscription lifecycle pass failed');
        return null;
      })
      .finally(() => {
        this.running = null;
      });
    this.running = run;
    return run;
  }
}
