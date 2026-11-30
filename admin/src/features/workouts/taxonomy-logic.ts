import type { Exercise, MuscleRole, TaxonomyTerm } from './types';

/** The muscle groups chosen for one exercise, by term id, each list in display order. */
export interface MuscleSelection {
  primary: string[];
  secondary: string[];
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The backend slug rule for ASCII names (see backend exercise-taxonomy.ts), used only to match old free text. */
const slugOf = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** A term named by a stored value: by name in any case, or by slug. */
export function findTerm(terms: readonly TaxonomyTerm[], value: string): TaxonomyTerm | undefined {
  return terms.find((term) => sameName(term.name, value)) ?? terms.find((term) => term.slug === slugOf(value));
}

/**
 * Terms an admin may pick for an exercise: every active term, plus inactive terms the exercise already has (the backend
 * accepts keeping them, and hiding them would silently drop them on save).
 */
export function assignableTerms(terms: readonly TaxonomyTerm[], keepIds: readonly string[] = []): TaxonomyTerm[] {
  return terms.filter((term) => term.isActive || keepIds.includes(term.id));
}

/**
 * What the editor starts with. A linked exercise uses its term ids. An exercise saved before the taxonomy existed
 * only has names, which are matched to terms; a name with no term is reported so the admin can see what will need a
 * term before saving.
 */
export function initialMuscleSelection(
  exercise: Exercise | null,
  muscleTerms: readonly TaxonomyTerm[]
): { selection: MuscleSelection; unmatched: string[] } {
  if (!exercise) return { selection: { primary: [], secondary: [] }, unmatched: [] };
  if (exercise.muscleGroups && exercise.muscleGroups.length > 0) {
    return {
      selection: {
        primary: exercise.muscleGroups.filter((m) => m.role === 'primary').map((m) => m.id),
        secondary: exercise.muscleGroups.filter((m) => m.role === 'secondary').map((m) => m.id),
      },
      unmatched: [],
    };
  }
  const unmatched: string[] = [];
  const idsFor = (names: readonly string[], exclude: readonly string[]) => {
    const ids: string[] = [];
    for (const name of names) {
      const term = findTerm(muscleTerms, name);
      if (!term) unmatched.push(name);
      else if (!ids.includes(term.id) && !exclude.includes(term.id)) ids.push(term.id);
    }
    return ids;
  };
  const primary = idsFor(exercise.primaryMuscles ?? [], []);
  const secondary = idsFor(exercise.secondaryMuscles ?? [], primary);
  return { selection: { primary, secondary }, unmatched };
}

/** The equipment term the editor starts with, matched by name for an exercise not linked yet. */
export function initialEquipmentId(exercise: Exercise | null, equipmentTerms: readonly TaxonomyTerm[]): string {
  if (!exercise) return '';
  if (exercise.equipmentId) return exercise.equipmentId;
  return findTerm(equipmentTerms, exercise.equipment)?.id ?? '';
}

/**
 * Toggles one muscle in one role. A muscle is either primary or secondary, never both: choosing it in one role takes
 * it out of the other, which is the rule the backend enforces.
 */
export function toggleMuscle(selection: MuscleSelection, id: string, role: MuscleRole): MuscleSelection {
  const without = (ids: readonly string[]) => ids.filter((x) => x !== id);
  const toggled = (ids: readonly string[]) => (ids.includes(id) ? without(ids) : [...ids, id]);
  return role === 'primary'
    ? { primary: toggled(selection.primary), secondary: without(selection.secondary) }
    : { primary: without(selection.primary), secondary: toggled(selection.secondary) };
}

/** Names to send for a list of term ids (the exercise API takes names), in the order chosen. */
export function namesForIds(ids: readonly string[], terms: readonly TaxonomyTerm[]): string[] {
  return ids
    .map((id) => terms.find((term) => term.id === id)?.name)
    .filter((name): name is string => Boolean(name));
}

/** The next sort order for a new term: after the current last one, in steps of 10. */
export function nextSortOrder(terms: readonly TaxonomyTerm[]): number {
  return terms.reduce((max, term) => Math.max(max, term.sortOrder), 0) + 10;
}
