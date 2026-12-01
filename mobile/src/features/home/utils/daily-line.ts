import { localDateKey } from './home-overview';

export type HomeDailyLineInput = {
  status: 'notStarted' | 'inProgress' | 'completed';
  /** Whether today has a planned session with exercises. */
  hasPlan: boolean;
};

export type HomeDailyLine = {
  /** done: trained today; active: session underway; ready: plan waiting; empty: no plan yet. */
  kind: 'done' | 'active' | 'ready' | 'empty';
  text: string;
};

/** Status line under the Home greeting, based on today's training. The hero pairs it with an icon. */
export function homeDailyLine({ status, hasPlan }: HomeDailyLineInput): HomeDailyLine {
  if (status === 'completed') return { kind: 'done', text: 'Workout done today. Nice work!' };
  if (status === 'inProgress') return { kind: 'active', text: 'Workout underway. Finish strong!' };
  if (hasPlan) return { kind: 'ready', text: 'Today’s session is ready. Let’s go!' };
  return { kind: 'empty', text: 'No plan yet. Build today’s session.' };
}

/**
 * Consecutive days, ending today or yesterday, with at least one completed workout. A streak that ended yesterday
 * still counts until today is over, so it isn't shown as broken before the member has had a chance to train.
 */
export function workoutStreakDays(completedAts: (string | undefined)[], now: Date = new Date()): number {
  const days = new Set<string>();
  for (const at of completedAts) {
    if (!at) continue;
    const time = Date.parse(at);
    if (Number.isFinite(time)) days.add(localDateKey(new Date(time)));
  }
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!days.has(localDateKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while (days.has(localDateKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}
