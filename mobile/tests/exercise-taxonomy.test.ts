import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { apiClient } from '../src/services/api-client';
import { toExercise, workoutApi } from '../src/features/workouts/api/workout-api';
import {
  ALL_FILTER,
  equipmentFilterOptions,
  exerciseFilterParams,
  filterExercises,
  muscleFilterOptions,
} from '../src/features/workouts/utils/premium-workout';
import type { ExerciseTaxonomy } from '../src/features/workouts/types/workout';

/** What GET /workouts/exercises sends for an exercise linked to the taxonomy (backend migration 0042). */
const linkedWire = {
  id: 'ex-bench',
  name: 'Barbell bench press',
  description: 'Press',
  instructions: ['Lower', 'Press'],
  tips: ['Stack wrists'],
  category: 'strength',
  primaryMuscles: ['Chest'],
  secondaryMuscles: ['Front delts', 'Triceps'],
  equipment: 'Barbell',
  muscleGroups: [
    { id: 'm1', slug: 'chest', name: 'Chest', role: 'primary' as const },
    { id: 'm2', slug: 'front-delts', name: 'Front delts', role: 'secondary' as const },
    { id: 'm3', slug: 'triceps', name: 'Triceps', role: 'secondary' as const },
  ],
  equipmentSlug: 'barbell',
  difficulty: 'intermediate',
  imageUrl: null,
  imageKey: null,
  videoUrl: null,
  updatedAt: '2026-11-29T00:00:00.000Z',
};

const taxonomy: ExerciseTaxonomy = {
  muscleGroups: [
    { id: 'm1', slug: 'chest', name: 'Chest', sortOrder: 10, isActive: true, exerciseCount: 4 },
    { id: 'm4', slug: 'quads', name: 'Quadriceps', sortOrder: 20, isActive: true, exerciseCount: 2 },
    { id: 'm5', slug: 'calves', name: 'Calves', sortOrder: 30, isActive: true, exerciseCount: 0 },
  ],
  equipment: [
    { id: 'q1', slug: 'barbell', name: 'Barbell', sortOrder: 10, isActive: true, exerciseCount: 3 },
    { id: 'q2', slug: 'sled', name: 'Sled', sortOrder: 20, isActive: true, exerciseCount: 0 },
  ],
};

describe('Exercise API mapping', () => {
  it('reads the muscles the API really sends (primaryMuscles), not a field that never existed', () => {
    const exercise = toExercise(linkedWire);
    assert.equal(exercise.muscle, 'Chest');
    assert.equal(exercise.primaryMuscle, 'Chest');
    assert.deepEqual(exercise.primaryMuscles, ['Chest']);
    assert.deepEqual(exercise.secondary, ['Front delts', 'Triceps']);
    assert.deepEqual(exercise.primaryMuscleSlugs, ['chest']);
    assert.equal(exercise.equipmentSlug, 'barbell');
    assert.equal(exercise.level, 'Intermediate');
    assert.equal(exercise.updatedAt, '2026-11-29T00:00:00.000Z');
  });

  it('still maps an exercise from a backend without the taxonomy fields', () => {
    const exercise = toExercise({ id: 'old', name: 'Old row', primaryMuscles: ['back'], equipment: 'cable' });
    assert.equal(exercise.muscle, 'Back');
    assert.equal(exercise.equipment, 'Cable');
    assert.deepEqual(exercise.primaryMuscleSlugs, []);
    assert.equal('equipmentSlug' in exercise, false);
  });

  it('falls back to "Full body" only when the exercise has no primary muscle', () => {
    assert.equal(toExercise({ id: 'x', name: 'Burpee', primaryMuscles: [] }).muscle, 'Full body');
  });
});

describe('Exercise filters', () => {
  const catalog = [
    toExercise(linkedWire),
    toExercise({
      ...linkedWire,
      id: 'ex-squat',
      name: 'Back squat',
      primaryMuscles: ['Quadriceps'],
      secondaryMuscles: ['Glutes'],
      muscleGroups: [{ id: 'm4', slug: 'quads', name: 'Quadriceps', role: 'primary' as const }],
    }),
    toExercise({ id: 'ex-legacy', name: 'Cable fly', primaryMuscles: ['chest'], equipment: 'cable' }),
  ];

  it('builds chips from the taxonomy: only used terms, admin order, by slug', () => {
    assert.deepEqual(muscleFilterOptions(taxonomy, []), [
      ALL_FILTER,
      { value: 'chest', label: 'Chest' },
      { value: 'quads', label: 'Quadriceps' },
    ]);
    assert.deepEqual(equipmentFilterOptions(taxonomy, []), [ALL_FILTER, { value: 'barbell', label: 'Barbell' }]);
  });

  it('derives chips from the catalog when the taxonomy is unavailable, one per value ignoring case', () => {
    assert.deepEqual(
      muscleFilterOptions(undefined, catalog).map((o) => o.value),
      ['All', 'Chest', 'Quadriceps'],
    );
    assert.deepEqual(
      equipmentFilterOptions({ muscleGroups: [], equipment: [] }, catalog).map((o) => o.value),
      ['All', 'Barbell', 'Cable'],
    );
  });

  it('matches a chip slug against linked slugs and legacy names alike, primary muscles only', () => {
    assert.deepEqual(filterExercises(catalog, '', 'chest', 'All').map((e) => e.id), ['ex-bench', 'ex-legacy']);
    // A renamed term: the slug (quads) differs from the name (Quadriceps) and still matches.
    assert.deepEqual(filterExercises(catalog, '', 'quads', 'All').map((e) => e.id), ['ex-squat']);
    // Triceps is only secondary on the bench press.
    assert.deepEqual(filterExercises(catalog, '', 'triceps', 'All'), []);
    assert.deepEqual(filterExercises(catalog, 'fly', 'chest', 'cable').map((e) => e.id), ['ex-legacy']);
  });

  it('asks the server for the same filter: primary muscle by slug, equipment by slug, nothing for All', () => {
    assert.deepEqual(exerciseFilterParams('All', 'All'), {});
    assert.deepEqual(exerciseFilterParams('chest', 'barbell'), {
      muscle: 'chest',
      muscleRole: 'primary',
      equipment: 'barbell',
    });
  });
});

describe('Exercise API requests', () => {
  const originalGet = apiClient.get;
  afterEach(() => {
    apiClient.get = originalGet;
  });

  it('loads the taxonomy and sends filters as query parameters', async () => {
    const calls: { url: string; params?: unknown }[] = [];
    apiClient.get = (async (url: string, config?: { params?: unknown }) => {
      calls.push({ url, params: config?.params });
      if (url === '/workouts/exercises/taxonomy') return { data: { data: taxonomy } };
      return { data: { data: [linkedWire], meta: { total: 1, page: 1, totalPages: 1 } } };
    }) as typeof apiClient.get;

    assert.deepEqual(await workoutApi.getExerciseTaxonomy(), taxonomy);
    const list = await workoutApi.getExercises({ limit: 100, ...exerciseFilterParams('chest', 'barbell') });
    assert.equal(list.exercises[0].muscle, 'Chest');
    assert.deepEqual(calls[1], {
      url: '/workouts/exercises',
      params: { limit: 100, muscle: 'chest', muscleRole: 'primary', equipment: 'barbell' },
    });
  });

  it('treats a taxonomy response without lists as empty (chips then come from the catalog)', async () => {
    apiClient.get = (async () => ({ data: { data: null } })) as typeof apiClient.get;
    assert.deepEqual(await workoutApi.getExerciseTaxonomy(), { muscleGroups: [], equipment: [] });
  });
});
