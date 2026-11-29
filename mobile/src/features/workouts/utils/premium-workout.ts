import type { Exercise, ExerciseTaxonomy, ExerciseTaxonomyTerm, WorkoutLog } from '../types/workout';

const filterKey = (value: string) =>
  value.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');

/**
 * Local filtering, the same rule the server applies: the muscle chip matches a PRIMARY muscle and the equipment chip
 * the exercise's equipment, each by taxonomy slug or by name (any case, `-`/`_` treated as spaces). Used for search
 * and as the offline fallback over the saved catalog.
 */
export function filterExercises(
  exercises: Exercise[],
  query: string,
  muscle: string,
  equipment: string,
): Exercise[] {
  return exercises.filter((exercise) => {
    const muscles = [
      exercise.muscle ?? '',
      exercise.primaryMuscle ?? '',
      ...(exercise.primaryMuscles ?? []),
      ...(exercise.primaryMuscleSlugs ?? []),
    ];
    const equipments = [exercise.equipment, exercise.equipmentSlug ?? ''];
    return (
      filterKey(exercise.name).includes(filterKey(query)) &&
      (muscle === 'All' || muscles.some((value) => filterKey(value) === filterKey(muscle))) &&
      (equipment === 'All' || equipments.some((value) => filterKey(value) === filterKey(equipment)))
    );
  });
}

export type FilterOption = { value: string; label: string };
export const ALL_FILTER: FilterOption = { value: 'All', label: 'All' };

/**
 * Filter chips. From the managed taxonomy when it loaded: only terms some exercise uses, in the admin's order, by
 * slug. Otherwise (offline, or a backend without the taxonomy) derived from the catalog itself, by name, so every
 * chip offered can match something.
 */
function filterOptions(
  terms: readonly ExerciseTaxonomyTerm[] | undefined,
  catalogValues: readonly (string | undefined)[],
): FilterOption[] {
  if (terms && terms.length > 0) {
    const used = terms.filter((term) => term.exerciseCount > 0);
    return [ALL_FILTER, ...used.map((term) => ({ value: term.slug, label: term.name }))];
  }
  const seen = new Set<string>();
  const options: FilterOption[] = [ALL_FILTER];
  for (const value of catalogValues) {
    if (!value || seen.has(filterKey(value))) continue;
    seen.add(filterKey(value));
    options.push({ value, label: value });
  }
  return options;
}

export function muscleFilterOptions(taxonomy: ExerciseTaxonomy | undefined, catalog: Exercise[]): FilterOption[] {
  return filterOptions(
    taxonomy?.muscleGroups,
    catalog.map((exercise) => exercise.primaryMuscles?.[0] ?? exercise.muscle),
  );
}

export function equipmentFilterOptions(taxonomy: ExerciseTaxonomy | undefined, catalog: Exercise[]): FilterOption[] {
  return filterOptions(
    taxonomy?.equipment,
    catalog.map((exercise) => exercise.equipment),
  );
}

/** Server-side filter parameters for the chosen chips ('All' = no filter). */
export function exerciseFilterParams(
  muscle: string,
  equipment: string,
): { muscle?: string; muscleRole?: 'primary'; equipment?: string } {
  return {
    ...(muscle !== 'All' ? { muscle, muscleRole: 'primary' as const } : {}),
    ...(equipment !== 'All' ? { equipment } : {}),
  };
}

/** Reject invalid input instead of silently turning an incomplete edit into a zero set. */
export function parseWorkoutInput(raw: string, wholeNumber = false): number | null {
  const text = raw.trim().replace(',', '.');
  if (!(wholeNumber ? /^\d+$/ : /^(?:\d+(?:\.\d*)?|\.\d+)$/).test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 && (!wholeNumber || Number.isSafeInteger(value))
    ? value
    : null;
}

export type HistorySession = {
  id: string;
  clientSessionId?: string | null;
  completedAt?: string;
  workoutName: string;
  durationSeconds: number;
  totalVolumeKg: number;
  totalSets: number;
  estimatedCaloriesBurned: number;
};
/** Retain actual timestamps and local pending sessions; never infer a missing calendar year. */
export function historyForPresentation(
  sessions: HistorySession[],
  saved: WorkoutLog[],
): WorkoutLog[] {
  const ids = new Set(
    sessions.flatMap((session) => [session.id, session.clientSessionId].filter(Boolean)),
  );
  const local = saved.filter(
    (log) => log.pendingSync && !ids.has(log.id) && !ids.has(log.clientSessionId),
  );
  return [
    ...local,
    ...sessions.map((session): WorkoutLog => ({
      id: session.id,
      date:
        session.completedAt && Number.isFinite(Date.parse(session.completedAt))
          ? new Date(session.completedAt).toLocaleDateString(undefined, {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
            })
          : 'Date unavailable',
      ...(session.completedAt ? { completedAt: session.completedAt } : {}),
      ...(session.clientSessionId ? { clientSessionId: session.clientSessionId } : {}),
      title: session.workoutName,
      durationMin: Math.max(1, Math.round(session.durationSeconds / 60)),
      volumeKg: session.totalVolumeKg,
      sets: session.totalSets,
      calories: session.estimatedCaloriesBurned,
      source: 'FitOnus',
      pendingSync: false,
      isCaloriesEstimated: true,
      caloriesSource: 'estimated',
      prs:
        saved.find(
          (log) =>
            log.id === session.id ||
            Boolean(session.clientSessionId && log.clientSessionId === session.clientSessionId),
        )?.prs ?? 0,
      exercises:
        saved.find(
          (log) =>
            log.id === session.id ||
            Boolean(session.clientSessionId && log.clientSessionId === session.clientSessionId),
        )?.exercises ?? [],
    })),
  ];
}
