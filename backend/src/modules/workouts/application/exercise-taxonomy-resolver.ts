import { AppError } from '../../../shared/errors/app-error.js';
import {
  termMatches,
  type EquipmentRef,
  type ExerciseMuscleRef,
  type TaxonomyKind,
  type TaxonomyTerm,
} from '../domain/exercise-taxonomy.js';
import type { Exercise } from '../domain/exercise.js';
import type { IExerciseTaxonomyRepository } from './ports.js';

export interface ResolvedMuscles {
  primaryMuscles: string[];
  secondaryMuscles: string[];
  muscleGroups: ExerciseMuscleRef[];
}

export interface ResolvedEquipment {
  equipment: string;
  /** Null only while migration 0042 is not applied (the name is then stored as given). */
  equipmentRef: EquipmentRef | null;
}

/** Drops blanks and case-insensitive repeats, keeping the first spelling and the order. */
function distinct(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (trimmed === '' || seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

const label = (kind: TaxonomyKind) => (kind === 'equipment' ? 'equipment' : 'muscle group');

/** Collects every unknown or inactive value so one response names all of them. */
class TermProblems {
  private readonly unknown: { kind: TaxonomyKind; value: string }[] = [];
  private readonly inactive: { kind: TaxonomyKind; value: string }[] = [];

  pick(
    kind: TaxonomyKind,
    terms: readonly TaxonomyTerm[],
    value: string,
    alreadyUsed: ReadonlySet<string>,
  ): TaxonomyTerm | null {
    // An exact name beats a slug match when two terms qualify.
    const term =
      terms.find((candidate) => candidate.name.toLowerCase() === value.toLowerCase()) ??
      terms.find((candidate) => termMatches(candidate, value));
    if (!term) {
      this.unknown.push({ kind, value });
      return null;
    }
    if (!term.isActive && !alreadyUsed.has(term.id)) this.inactive.push({ kind, value });
    return term;
  }

  throwIfAny(): void {
    if (this.unknown.length > 0) {
      const names = this.unknown.map((entry) => `${label(entry.kind)} "${entry.value}"`).join(', ');
      throw new AppError(
        'unprocessable',
        'TAXONOMY_TERM_UNKNOWN',
        `Unknown ${names}. Add it in taxonomy management first.`,
        { unknown: this.unknown },
      );
    }
    if (this.inactive.length > 0) {
      const names = this.inactive.map((entry) => `${label(entry.kind)} "${entry.value}"`).join(', ');
      throw new AppError(
        'unprocessable',
        'TAXONOMY_TERM_INACTIVE',
        `Inactive ${names} cannot be newly assigned. Reactivate it in taxonomy management first.`,
        { inactive: this.inactive },
      );
    }
  }
}

/**
 * Turns the names an admin client sends (`primaryMuscles`, `secondaryMuscles`, `equipment`: the API shape has not
 * changed) into taxonomy terms. A value matches a term by display name (any case) or slug, and is stored under the
 * term's canonical name.
 *
 * - An unknown value is refused (422 TAXONOMY_TERM_UNKNOWN): new vocabulary is added in taxonomy management, not
 *   typed ad hoc on one exercise.
 * - An inactive term is refused (422 TAXONOMY_TERM_INACTIVE) unless the exercise already uses it, so editing an
 *   exercise never forces an admin to first change a term they did not touch.
 * - One muscle cannot be both primary and secondary, and at least one primary is required (400 VALIDATION_FAILED).
 */
export class ExerciseTaxonomyResolver {
  constructor(private readonly taxonomy: IExerciseTaxonomyRepository) {}

  async resolveMuscles(
    primaryMuscles: readonly string[],
    secondaryMuscles: readonly string[],
    existing: Exercise | null = null,
  ): Promise<ResolvedMuscles> {
    if (!(await this.taxonomy.isAvailable())) {
      // Before migration 0042: exactly the pre-taxonomy behaviour, names stored as given, nothing linked.
      return {
        primaryMuscles: [...primaryMuscles],
        secondaryMuscles: [...secondaryMuscles],
        muscleGroups: [],
      };
    }
    const primaryNames = distinct(primaryMuscles);
    const secondaryNames = distinct(secondaryMuscles);
    const terms = await this.taxonomy.findByNames('muscle-groups', [...primaryNames, ...secondaryNames]);
    const alreadyUsed = new Set(existing?.muscleGroups.map((ref) => ref.id) ?? []);

    const problems = new TermProblems();
    const primary = primaryNames.map((value) => problems.pick('muscle-groups', terms, value, alreadyUsed));
    const secondary = secondaryNames.map((value) =>
      problems.pick('muscle-groups', terms, value, alreadyUsed),
    );
    problems.throwIfAny();

    // Two spellings of one term in the same list ("Quads", "quads-") collapse to one link.
    const toRefs = (
      picked: (TaxonomyTerm | null)[],
      role: ExerciseMuscleRef['role'],
    ): ExerciseMuscleRef[] => {
      const refs: ExerciseMuscleRef[] = [];
      for (const term of picked) {
        if (term === null || refs.some((ref) => ref.id === term.id)) continue;
        refs.push({ id: term.id, slug: term.slug, name: term.name, role });
      }
      return refs;
    };
    const primaryRefs = toRefs(primary, 'primary');
    const secondaryRefs = toRefs(secondary, 'secondary');

    if (primaryRefs.length === 0) {
      throw new AppError(
        'validation',
        'VALIDATION_FAILED',
        'At least one primary muscle group is required.',
        [
          {
            location: 'body',
            path: 'primaryMuscles',
            message: 'At least one primary muscle group is required.',
          },
        ],
      );
    }
    const overlap = secondaryRefs.filter((ref) => primaryRefs.some((p) => p.id === ref.id));
    if (overlap.length > 0) {
      throw new AppError(
        'validation',
        'VALIDATION_FAILED',
        `${overlap.map((ref) => `"${ref.name}"`).join(', ')} cannot be both a primary and a secondary muscle.`,
        [
          {
            location: 'body',
            path: 'secondaryMuscles',
            message: 'A muscle group is either primary or secondary, not both.',
          },
        ],
      );
    }

    return {
      primaryMuscles: primaryRefs.map((ref) => ref.name),
      secondaryMuscles: secondaryRefs.map((ref) => ref.name),
      muscleGroups: [...primaryRefs, ...secondaryRefs],
    };
  }

  async resolveEquipment(value: string, existing: Exercise | null = null): Promise<ResolvedEquipment> {
    const trimmed = value.trim();
    if (!(await this.taxonomy.isAvailable())) return { equipment: value, equipmentRef: null };
    const terms = await this.taxonomy.findByNames('equipment', [trimmed]);
    const alreadyUsed = new Set(existing?.equipmentRef ? [existing.equipmentRef.id] : []);
    const problems = new TermProblems();
    const term = problems.pick('equipment', terms, trimmed, alreadyUsed);
    problems.throwIfAny();
    if (!term) throw new Error('Unreachable: an unmatched equipment value is reported by throwIfAny.');
    return { equipment: term.name, equipmentRef: { id: term.id, slug: term.slug, name: term.name } };
  }
}
