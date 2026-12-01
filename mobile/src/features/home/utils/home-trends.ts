import { localDateKey } from './home-overview';

const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;
const DAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

export type WeekDay = {
  key: string;
  letter: string;
  name: string;
  trained: boolean;
  isToday: boolean;
  isFuture: boolean;
};

export type WeekTraining = {
  days: WeekDay[];
  /** Distinct days with at least one completed workout, compared with the profile's days-per-week goal. */
  activeDays: number;
  sessions: number;
  minutes: number;
};

/** Completed workouts in the device-local Monday–Sunday week that contains `now`. */
export function weekTraining(
  logs: readonly { completedAt?: string | undefined; durationMin: number }[],
  now: Date = new Date(),
): WeekTraining {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const keys = DAY_LETTERS.map((_, i) => {
    const day = new Date(monday);
    day.setDate(monday.getDate() + i);
    return localDateKey(day);
  });
  const inWeek = new Set(keys);
  const trained = new Set<string>();
  let sessions = 0;
  let minutes = 0;
  for (const log of logs) {
    if (!log.completedAt) continue;
    const time = Date.parse(log.completedAt);
    if (!Number.isFinite(time)) continue;
    const key = localDateKey(new Date(time));
    if (!inWeek.has(key)) continue;
    trained.add(key);
    sessions += 1;
    minutes += Number.isFinite(log.durationMin) && log.durationMin > 0 ? log.durationMin : 0;
  }
  const today = localDateKey(now);
  return {
    days: keys.map((key, i) => ({
      key,
      letter: DAY_LETTERS[i]!,
      name: DAY_NAMES[i]!,
      trained: trained.has(key),
      isToday: key === today,
      isFuture: key > today,
    })),
    activeDays: trained.size,
    sessions,
    minutes: Math.round(minutes),
  };
}

const kg = (value: number | null | undefined) =>
  value != null && Number.isFinite(value) && value > 0 ? value : null;

export type WeightTrend = {
  currentKg: number | null;
  /** Current minus starting weight; null without a starting weight. */
  changeKg: number | null;
  goalKg: number | null;
  /** Distance left to the goal (always positive), or null without a goal. */
  toGoalKg: number | null;
  /** 0–1 share of the start → goal distance covered; null when there is no start or goal to measure against. */
  goalProgress: number | null;
  /** Up to the last `points` logged weights, oldest first, for the sparkline. */
  series: number[];
};

/** Home's weight summary from the weight store (entries oldest → newest) with the profile goal as a fallback. */
export function weightTrend({
  entries,
  currentKg,
  startingKg,
  goalKg,
  points = 12,
}: {
  entries: readonly { value: number }[];
  currentKg?: number | null | undefined;
  startingKg?: number | null | undefined;
  goalKg?: number | null | undefined;
  points?: number;
}): WeightTrend {
  const values = entries.map((entry) => entry.value).filter((value) => kg(value) !== null);
  const current = kg(currentKg) ?? values[values.length - 1] ?? null;
  const start = kg(startingKg) ?? (values.length > 1 ? values[0]! : null);
  const goal = kg(goalKg);
  const change =
    current !== null && start !== null ? Math.round((current - start) * 10) / 10 : null;
  const toGoal =
    current !== null && goal !== null ? Math.round(Math.abs(current - goal) * 10) / 10 : null;
  const goalProgress =
    current !== null && start !== null && goal !== null && start !== goal
      ? Math.min(1, Math.max(0, (start - current) / (start - goal)))
      : null;
  return {
    currentKg: current,
    changeKg: change,
    goalKg: goal,
    toGoalKg: toGoal,
    goalProgress,
    series: values.slice(-points),
  };
}
