import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  IExerciseTaxonomyRepository,
  IWorkoutAuditLogger,
  TaxonomyTermPatch,
} from '../../../src/modules/workouts/application/ports.js';
import { ExerciseTaxonomyResolver } from '../../../src/modules/workouts/application/exercise-taxonomy-resolver.js';
import { ManageExerciseTaxonomyUseCase } from '../../../src/modules/workouts/application/use-cases/manage-exercise-taxonomy.js';
import { Exercise } from '../../../src/modules/workouts/domain/exercise.js';
import {
  slugifyTaxonomyName,
  termMatches,
  type TaxonomyKind,
  type TaxonomyTerm,
} from '../../../src/modules/workouts/domain/exercise-taxonomy.js';
import { AppError } from '../../../src/shared/errors/app-error.js';
import { FakeUnitOfWork } from '../../helpers/fakes.js';

class MemoryTaxonomy implements IExerciseTaxonomyRepository {
  readonly terms: TaxonomyTerm[] = [];
  usage = new Set<string>();
  available = true;

  isAvailable(): Promise<boolean> {
    return Promise.resolve(this.available);
  }

  add(
    kind: TaxonomyKind,
    name: string,
    options: { isActive?: boolean; sortOrder?: number } = {},
  ): TaxonomyTerm {
    const term: TaxonomyTerm = {
      id: randomUUID(),
      kind,
      slug: slugifyTaxonomyName(name),
      name,
      sortOrder: options.sortOrder ?? this.terms.length * 10,
      isActive: options.isActive ?? true,
      exerciseCount: 0,
    };
    this.terms.push(term);
    return term;
  }

  list(kind: TaxonomyKind, options: { includeInactive: boolean }): Promise<TaxonomyTerm[]> {
    return Promise.resolve(
      this.terms.filter((t) => t.kind === kind && (options.includeInactive || t.isActive)),
    );
  }
  findById(kind: TaxonomyKind, id: string): Promise<TaxonomyTerm | null> {
    const term = this.terms.find((t) => t.kind === kind && t.id === id);
    // A copy, like a database row: callers must not see later writes through it.
    return Promise.resolve(term ? { ...term } : null);
  }
  findByNames(kind: TaxonomyKind, values: readonly string[]): Promise<TaxonomyTerm[]> {
    return Promise.resolve(
      this.terms.filter((t) => t.kind === kind && values.some((v) => termMatches(t, v))),
    );
  }
  create(kind: TaxonomyKind, term: { slug: string; name: string; sortOrder: number }): Promise<TaxonomyTerm> {
    if (
      this.terms.some(
        (t) => t.kind === kind && (t.slug === term.slug || t.name.toLowerCase() === term.name.toLowerCase()),
      )
    ) {
      return Promise.reject(new AppError('conflict', 'TAXONOMY_TERM_EXISTS', 'exists'));
    }
    const created = this.add(kind, term.name, { sortOrder: term.sortOrder });
    return Promise.resolve(created);
  }
  update(kind: TaxonomyKind, id: string, patch: TaxonomyTermPatch): Promise<TaxonomyTerm | null> {
    const term = this.terms.find((t) => t.kind === kind && t.id === id);
    if (!term) return Promise.resolve(null);
    Object.assign(term, patch);
    return Promise.resolve({ ...term });
  }
  delete(kind: TaxonomyKind, id: string): Promise<'deleted' | 'in_use' | 'not_found'> {
    const index = this.terms.findIndex((t) => t.kind === kind && t.id === id);
    if (index < 0) return Promise.resolve('not_found');
    if (this.usage.has(id)) return Promise.resolve('in_use');
    this.terms.splice(index, 1);
    return Promise.resolve('deleted');
  }
}

class MemoryAudit implements IWorkoutAuditLogger {
  readonly logs: { action: string; details: Record<string, unknown> }[] = [];
  logAction(_adminId: string, action: string, details: Record<string, unknown>): Promise<void> {
    this.logs.push({ action, details });
    return Promise.resolve();
  }
}

const exerciseUsing = (muscles: TaxonomyTerm[], equipment: TaxonomyTerm | null): Exercise =>
  new Exercise({
    id: randomUUID(),
    name: 'Existing',
    description: null,
    instructions: ['Move'],
    tips: [],
    commonMistakes: [],
    primaryMuscles: muscles.map((m) => m.name),
    secondaryMuscles: [],
    muscleGroups: muscles.map((m) => ({ id: m.id, slug: m.slug, name: m.name, role: 'primary' as const })),
    equipment: equipment?.name ?? 'Barbell',
    equipmentRef: equipment ? { id: equipment.id, slug: equipment.slug, name: equipment.name } : null,
    category: 'strength',
    difficulty: 'beginner',
    isCompound: false,
    imageUrl: null,
    videoUrl: null,
    createdBy: null,
    isSystem: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  });

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  throw new Error('expected the call to fail');
}

describe('slugifyTaxonomyName (mirrors exercise_taxonomy_slug in migration 0042)', () => {
  it.each([
    ['Chest', 'chest'],
    ['  Front delts ', 'front-delts'],
    ['Pull-up bar', 'pull-up-bar'],
    ['EZ  bar!!', 'ez-bar'],
    ['--Lower___back--', 'lower-back'],
    ['Quads 2', 'quads-2'],
  ])('%j -> %j', (name, slug) => {
    expect(slugifyTaxonomyName(name)).toBe(slug);
  });

  it('caps the slug at 60 characters without a trailing hyphen', () => {
    const slug = slugifyTaxonomyName(`${'a'.repeat(59)} b`);
    expect(slug.length).toBeLessThanOrEqual(60);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('gives a name with no ASCII letter or digit a stable hash slug instead of an empty one', () => {
    const slug = slugifyTaxonomyName('छाती');
    expect(slug).toMatch(/^term-[0-9a-f]{8}$/);
    expect(slugifyTaxonomyName(' छाती ')).toBe(slug);
  });

  it('matches a term by any-case name or by slug', () => {
    const term = { slug: 'front-delts', name: 'Front delts' };
    expect(termMatches(term, 'FRONT DELTS')).toBe(true);
    expect(termMatches(term, 'front-delts')).toBe(true);
    expect(termMatches(term, 'front_delts')).toBe(true);
    expect(termMatches(term, 'rear delts')).toBe(false);
  });
});

describe('ExerciseTaxonomyResolver', () => {
  const setup = () => {
    const repo = new MemoryTaxonomy();
    const chest = repo.add('muscle-groups', 'Chest');
    const triceps = repo.add('muscle-groups', 'Triceps');
    const frontDelts = repo.add('muscle-groups', 'Front delts');
    const retired = repo.add('muscle-groups', 'Pecs', { isActive: false });
    const barbell = repo.add('equipment', 'Barbell');
    const oldMachine = repo.add('equipment', 'Old machine', { isActive: false });
    return {
      repo,
      resolver: new ExerciseTaxonomyResolver(repo),
      chest,
      triceps,
      frontDelts,
      retired,
      barbell,
      oldMachine,
    };
  };

  it('stores canonical names and links each muscle with its role, in order, ignoring case and slug spelling', async () => {
    const { resolver, chest, triceps, frontDelts } = setup();
    const resolved = await resolver.resolveMuscles(['chest'], ['front-delts', 'TRICEPS']);
    expect(resolved.primaryMuscles).toEqual(['Chest']);
    expect(resolved.secondaryMuscles).toEqual(['Front delts', 'Triceps']);
    expect(resolved.muscleGroups).toEqual([
      { id: chest.id, slug: 'chest', name: 'Chest', role: 'primary' },
      { id: frontDelts.id, slug: 'front-delts', name: 'Front delts', role: 'secondary' },
      { id: triceps.id, slug: 'triceps', name: 'Triceps', role: 'secondary' },
    ]);
  });

  it('collapses repeated spellings of one term and ignores blanks', async () => {
    const { resolver } = setup();
    const resolved = await resolver.resolveMuscles(['Chest', ' chest ', ''], ['triceps', 'Triceps']);
    expect(resolved.muscleGroups.map((m) => m.name)).toEqual(['Chest', 'Triceps']);
  });

  it('refuses unknown names with 422 TAXONOMY_TERM_UNKNOWN, naming every one', async () => {
    const { resolver } = setup();
    const error = await resolver.resolveMuscles(['Chest', 'Wings'], ['Fins']).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).kind).toBe('unprocessable');
    expect((error as AppError).code).toBe('TAXONOMY_TERM_UNKNOWN');
    expect((error as AppError).details).toEqual({
      unknown: [
        { kind: 'muscle-groups', value: 'Wings' },
        { kind: 'muscle-groups', value: 'Fins' },
      ],
    });
    expect(await codeOf(resolver.resolveEquipment('Hoverboard'))).toBe('TAXONOMY_TERM_UNKNOWN');
  });

  it('refuses a muscle listed as both primary and secondary', async () => {
    const { resolver } = setup();
    expect(await codeOf(resolver.resolveMuscles(['Chest'], ['chest']))).toBe('VALIDATION_FAILED');
  });

  it('requires a primary muscle after blanks are dropped', async () => {
    const { resolver } = setup();
    expect(await codeOf(resolver.resolveMuscles(['  '], ['Chest']))).toBe('VALIDATION_FAILED');
  });

  it('refuses newly assigning an inactive term, but keeps one the exercise already uses', async () => {
    const { resolver, retired, oldMachine, chest } = setup();
    expect(await codeOf(resolver.resolveMuscles(['Pecs'], []))).toBe('TAXONOMY_TERM_INACTIVE');
    expect(await codeOf(resolver.resolveEquipment('Old machine'))).toBe('TAXONOMY_TERM_INACTIVE');

    const existing = exerciseUsing([retired], oldMachine);
    const muscles = await resolver.resolveMuscles(['Pecs', 'Chest'], [], existing);
    expect(muscles.muscleGroups.map((m) => m.id)).toEqual([retired.id, chest.id]);
    const equipment = await resolver.resolveEquipment('old machine', existing);
    expect(equipment).toEqual({
      equipment: 'Old machine',
      equipmentRef: { id: oldMachine.id, slug: 'old-machine', name: 'Old machine' },
    });
  });
});

describe('ExerciseTaxonomyResolver before migration 0042', () => {
  it('stores names exactly as given and links nothing, like the pre-taxonomy code', async () => {
    const repo = new MemoryTaxonomy();
    repo.available = false;
    const resolver = new ExerciseTaxonomyResolver(repo);
    expect(await resolver.resolveMuscles(['anything'], ['Else'])).toEqual({
      primaryMuscles: ['anything'],
      secondaryMuscles: ['Else'],
      muscleGroups: [],
    });
    expect(await resolver.resolveEquipment('Hoverboard')).toEqual({
      equipment: 'Hoverboard',
      equipmentRef: null,
    });
  });
});

describe('ManageExerciseTaxonomyUseCase', () => {
  const setup = () => {
    const repo = new MemoryTaxonomy();
    const uow = new FakeUnitOfWork();
    const audit = new MemoryAudit();
    const useCase = new ManageExerciseTaxonomyUseCase(repo, uow, audit);
    const context = { adminId: randomUUID() };
    return { repo, uow, audit, useCase, context };
  };

  it('creates a term with a slug derived from the trimmed name, at the end of the list, and audits it', async () => {
    const { repo, audit, useCase, context } = setup();
    repo.add('equipment', 'Barbell', { sortOrder: 40 });
    const created = await useCase.create('equipment', { name: '  Trap bar ' }, context);
    expect(created).toMatchObject({ slug: 'trap-bar', name: 'Trap bar', sortOrder: 50, isActive: true });
    expect(audit.logs).toEqual([
      {
        action: 'workout.taxonomy.create',
        details: { kind: 'equipment', termId: created.id, name: 'Trap bar' },
      },
    ]);
  });

  it('passes a duplicate name through as 409 TAXONOMY_TERM_EXISTS', async () => {
    const { repo, useCase, context } = setup();
    repo.add('muscle-groups', 'Chest');
    expect(await codeOf(useCase.create('muscle-groups', { name: 'CHEST' }, context))).toBe(
      'TAXONOMY_TERM_EXISTS',
    );
  });

  it('renames inside a unit of work and audits the previous name', async () => {
    const { repo, uow, audit, useCase, context } = setup();
    const quads = repo.add('muscle-groups', 'Quads');
    const updated = await useCase.update('muscle-groups', quads.id, { name: ' Quadriceps ' }, context);
    expect(updated.name).toBe('Quadriceps');
    expect(updated.slug).toBe('quads');
    expect(uow.runs).toBe(1);
    expect(audit.logs[0]).toEqual({
      action: 'workout.taxonomy.update',
      details: { kind: 'muscle-groups', termId: quads.id, name: 'Quadriceps', previousName: 'Quads' },
    });
  });

  it('answers 404 for an unknown term', async () => {
    const { useCase, context } = setup();
    expect(await codeOf(useCase.update('equipment', randomUUID(), { isActive: false }, context))).toBe(
      'NOT_FOUND',
    );
    expect(await codeOf(useCase.delete('equipment', randomUUID(), context))).toBe('NOT_FOUND');
  });

  it('refuses to delete a term in use (409 TAXONOMY_TERM_IN_USE) and deletes an unused one', async () => {
    const { repo, audit, useCase, context } = setup();
    const used = repo.add('equipment', 'Barbell');
    const unused = repo.add('equipment', 'Sled');
    repo.usage.add(used.id);
    expect(await codeOf(useCase.delete('equipment', used.id, context))).toBe('TAXONOMY_TERM_IN_USE');
    await useCase.delete('equipment', unused.id, context);
    expect(repo.terms.map((t) => t.name)).toEqual(['Barbell']);
    expect(audit.logs.map((log) => log.action)).toEqual(['workout.taxonomy.delete']);
  });
});
