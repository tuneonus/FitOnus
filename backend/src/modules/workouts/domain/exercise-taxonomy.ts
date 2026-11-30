import crypto from 'node:crypto';

/**
 * Managed exercise vocabularies (migration 0042): muscle groups and equipment. Each term has a stable `slug` (what
 * filters and clients use), an editable display `name`, a sort order and an active flag. Inactive terms stay on the
 * exercises that already use them but are not offered for new assignments or member filters.
 */
export const TAXONOMY_KINDS = ['muscle-groups', 'equipment'] as const;
export type TaxonomyKind = (typeof TAXONOMY_KINDS)[number];

export const MUSCLE_ROLES = ['primary', 'secondary'] as const;
export type MuscleRole = (typeof MUSCLE_ROLES)[number];

/** Longest name the API accepts for a new or renamed term (exercises.equipment, the display copy, is varchar(50)). */
export const TAXONOMY_NAME_MAX_LENGTH = 50;
const SLUG_MAX_LENGTH = 60;

export interface TaxonomyTerm {
  id: string;
  kind: TaxonomyKind;
  slug: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
  /** Exercises in the live library (not soft-deleted) that use this term. */
  exerciseCount: number;
}

/** A muscle group as attached to one exercise. */
export interface ExerciseMuscleRef {
  id: string;
  slug: string;
  name: string;
  role: MuscleRole;
}

export interface EquipmentRef {
  id: string;
  slug: string;
  name: string;
}

/**
 * The slug rule, identical to `exercise_taxonomy_slug` in migration 0042 so a term created here and one backfilled
 * from legacy text get the same slug: lower-case ASCII letters and digits joined by single hyphens, at most 60
 * characters; a name with no usable character gets a stable hash-based slug instead of being rejected.
 */
export function slugifyTaxonomyName(name: string): string {
  const lowered = name.trim().toLowerCase();
  const slug = lowered
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/^-+|-+$/g, '');
  if (slug !== '') return slug;
  return `term-${crypto.createHash('md5').update(lowered).digest('hex').slice(0, 8)}`;
}

/** True when `value` names `term` by its display name (any case) or by its slug. */
export function termMatches(term: { slug: string; name: string }, value: string): boolean {
  const trimmed = value.trim();
  return term.name.toLowerCase() === trimmed.toLowerCase() || term.slug === slugifyTaxonomyName(trimmed);
}
