import { CoachApi } from './coach-api';

/** The backend treats the AI service as awake for 5 minutes after it answers; match that here. */
const WARM_FOR_MS = 5 * 60_000;

let warmUntil = 0;
let inFlight: Promise<void> | null = null;

/** True while the AI Coach backend answered a warm-up recently, so a message can be sent without waiting. */
export function isCoachWarm(now: number = Date.now()): boolean {
  return now < warmUntil;
}

/**
 * Wakes the AI Coach backend (on the free host it sleeps when idle, and the first message would fail
 * with "temporarily unavailable" while it starts). Concurrent callers share one request; it resolves
 * immediately while the backend is known to be awake. Never rejects: a failed warm-up only means the
 * message is sent without waiting, exactly as before.
 */
export function warmUpCoach(): Promise<void> {
  if (isCoachWarm()) return Promise.resolve();
  if (!inFlight) {
    inFlight = CoachApi.warmUp()
      .then((ready) => {
        if (ready) warmUntil = Date.now() + WARM_FOR_MS;
      })
      .catch(() => undefined)
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

/** Tests only. */
export function resetCoachWarmUpForTests(): void {
  warmUntil = 0;
  inFlight = null;
}
