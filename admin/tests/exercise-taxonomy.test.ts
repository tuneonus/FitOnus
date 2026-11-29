import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTaxonomyTermRequest,
  exerciseTaxonomySchema,
  listExercisesRequest,
  updateTaxonomyTermRequest,
} from '../../backend/src/modules/workouts/interface/workouts.schemas';
import { workoutsApi } from '../src/features/workouts/api';
import {
  assignableTerms,
  findTerm,
  initialEquipmentId,
  initialMuscleSelection,
  namesForIds,
  nextSortOrder,
  toggleMuscle,
} from '../src/features/workouts/taxonomy-logic';
import type { Exercise, ExerciseTaxonomy, TaxonomyTerm } from '../src/features/workouts/types';

const term = (id: string, name: string, slug: string, extra: Partial<TaxonomyTerm> = {}): TaxonomyTerm => ({
  id,
  name,
  slug,
  sortOrder: 10,
  isActive: true,
  exerciseCount: 0,
  ...extra,
});

const ids = {
  chest: '6f1e1a52-6a43-4d55-9a3c-000000000001',
  triceps: '6f1e1a52-6a43-4d55-9a3c-000000000002',
  frontDelts: '6f1e1a52-6a43-4d55-9a3c-000000000003',
  pecs: '6f1e1a52-6a43-4d55-9a3c-000000000004',
  barbell: '6f1e1a52-6a43-4d55-9a3c-000000000010',
  oldMachine: '6f1e1a52-6a43-4d55-9a3c-000000000011',
};

const taxonomy: ExerciseTaxonomy = {
  muscleGroups: [
    term(ids.chest, 'Chest', 'chest', { sortOrder: 10, exerciseCount: 3 }),
    term(ids.triceps, 'Triceps', 'triceps', { sortOrder: 20 }),
    term(ids.frontDelts, 'Front delts', 'front-delts', { sortOrder: 30 }),
    term(ids.pecs, 'Pecs', 'pecs', { sortOrder: 40, isActive: false }),
  ],
  equipment: [
    term(ids.barbell, 'Barbell', 'barbell'),
    term(ids.oldMachine, 'Old machine', 'old-machine', { isActive: false }),
  ],
};

const exercise = (overrides: Partial<Exercise> = {}): Exercise => ({
  id: '8f4b3a64-1d1c-4c3e-8e69-5d3d2f9c7a01',
  name: 'Bench press',
  description: null,
  category: 'strength',
  primaryMuscles: ['Chest'],
  secondaryMuscles: ['Triceps'],
  equipment: 'Barbell',
  difficulty: 'beginner',
  isCompound: true,
  instructions: ['Press'],
  tips: [],
  videoUrl: null,
  imageUrl: null,
  isSystem: true,
  createdAt: '2026-11-29T00:00:00.000Z',
  updatedAt: '2026-11-29T00:00:00.000Z',
  ...overrides,
});

describe('Exercise taxonomy — editor logic', () => {
  it('starts a linked exercise from its term ids, by role and in order', () => {
    const linked = exercise({
      muscleGroups: [
        { id: ids.chest, slug: 'chest', name: 'Chest', role: 'primary' },
        { id: ids.frontDelts, slug: 'front-delts', name: 'Front delts', role: 'secondary' },
        { id: ids.triceps, slug: 'triceps', name: 'Triceps', role: 'secondary' },
      ],
      equipmentId: ids.barbell,
    });
    assert.deepEqual(initialMuscleSelection(linked, taxonomy.muscleGroups), {
      selection: { primary: [ids.chest], secondary: [ids.frontDelts, ids.triceps] },
      unmatched: [],
    });
    assert.equal(initialEquipmentId(linked, taxonomy.equipment), ids.barbell);
  });

  it('matches an exercise saved before the taxonomy by name or slug, and reports names without a term', () => {
    const legacy = exercise({
      muscleGroups: [],
      equipmentId: null,
      primaryMuscles: ['chest', 'Wings'],
      secondaryMuscles: ['front_delts', 'CHEST'],
      equipment: 'barbell',
    });
    assert.deepEqual(initialMuscleSelection(legacy, taxonomy.muscleGroups), {
      // "CHEST" is already primary, so it is not repeated as secondary (the backend refuses both roles).
      selection: { primary: [ids.chest], secondary: [ids.frontDelts] },
      unmatched: ['Wings'],
    });
    assert.equal(initialEquipmentId(legacy, taxonomy.equipment), ids.barbell);
    assert.equal(initialEquipmentId(exercise({ equipment: 'Hoverboard' }), taxonomy.equipment), '');
    assert.equal(findTerm(taxonomy.muscleGroups, ' front delts ')?.id, ids.frontDelts);
  });

  it('starts a new exercise empty', () => {
    assert.deepEqual(initialMuscleSelection(null, taxonomy.muscleGroups), {
      selection: { primary: [], secondary: [] },
      unmatched: [],
    });
    assert.equal(initialEquipmentId(null, taxonomy.equipment), '');
  });

  it('keeps a muscle in one role only: choosing it in the other role moves it', () => {
    let selection = { primary: [ids.chest], secondary: [ids.triceps] };
    selection = toggleMuscle(selection, ids.triceps, 'primary');
    assert.deepEqual(selection, { primary: [ids.chest, ids.triceps], secondary: [] });
    selection = toggleMuscle(selection, ids.chest, 'secondary');
    assert.deepEqual(selection, { primary: [ids.triceps], secondary: [ids.chest] });
    selection = toggleMuscle(selection, ids.chest, 'secondary');
    assert.deepEqual(selection, { primary: [ids.triceps], secondary: [] });
  });

  it('offers active terms plus inactive ones the exercise already has', () => {
    assert.deepEqual(
      assignableTerms(taxonomy.muscleGroups).map((t) => t.slug),
      ['chest', 'triceps', 'front-delts']
    );
    assert.deepEqual(
      assignableTerms(taxonomy.muscleGroups, [ids.pecs]).map((t) => t.slug),
      ['chest', 'triceps', 'front-delts', 'pecs']
    );
  });

  it('sends names in the chosen order (the exercise API takes names) and orders new terms last', () => {
    assert.deepEqual(namesForIds([ids.triceps, ids.chest, 'missing'], taxonomy.muscleGroups), ['Triceps', 'Chest']);
    assert.equal(nextSortOrder(taxonomy.muscleGroups), 50);
    assert.equal(nextSortOrder([]), 10);
  });
});

describe('Exercise taxonomy — contract with the backend', () => {
  it('the taxonomy the admin reads conforms to the backend schema', () => {
    assert.deepEqual(exerciseTaxonomySchema.parse(taxonomy), taxonomy);
  });

  it('the management payloads the panel sends are accepted', () => {
    assert.equal(
      createTaxonomyTermRequest.body.safeParse({ name: 'Trap bar' }).success &&
        createTaxonomyTermRequest.params.safeParse({ kind: 'equipment' }).success,
      true
    );
    for (const body of [{ name: 'Quadriceps' }, { sortOrder: 40 }, { isActive: false }]) {
      assert.equal(updateTaxonomyTermRequest.body.safeParse(body).success, true, JSON.stringify(body));
    }
    assert.equal(updateTaxonomyTermRequest.body.safeParse({}).success, false);
    assert.equal(createTaxonomyTermRequest.params.safeParse({ kind: 'colours' }).success, false);
  });

  it('the filter query (slug + role) is accepted', () => {
    const parsed = listExercisesRequest.query.safeParse({ muscle: 'chest', muscleRole: 'secondary', equipment: 'barbell' });
    assert.equal(parsed.success, true);
  });
});

describe('Exercise taxonomy — API client', () => {
  type Call = { url: string; init: RequestInit };

  async function withFetch(respond: (call: Call) => Response, run: (calls: Call[]) => Promise<void>): Promise<void> {
    const original = globalThis.fetch;
    const calls: Call[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const call = { url: String(input), init: init ?? {} };
      calls.push(call);
      return respond(call);
    }) as typeof fetch;
    try {
      await run(calls);
    } finally {
      globalThis.fetch = original;
    }
  }

  const ok = (data: unknown, status = 200) =>
    status === 204
      ? new Response(null, { status })
      : new Response(JSON.stringify({ success: true, data }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });

  it('reads, creates, updates and deletes terms on the admin taxonomy routes', async () => {
    await withFetch(
      (call) => (call.init.method === 'DELETE' ? ok(null, 204) : ok(call.init.method === 'GET' ? taxonomy : taxonomy.equipment[0])),
      async (calls) => {
        assert.deepEqual(await workoutsApi.getTaxonomy(), taxonomy);
        await workoutsApi.createTaxonomyTerm('equipment', { name: 'Trap bar' });
        await workoutsApi.updateTaxonomyTerm('muscle-groups', ids.chest, { isActive: false });
        await workoutsApi.deleteTaxonomyTerm('equipment', ids.oldMachine);
        assert.deepEqual(
          calls.map((c) => [c.init.method, new URL(c.url).pathname.replace(/^.*\/admin/, '')]),
          [
            ['GET', '/workouts/taxonomy'],
            ['POST', '/workouts/taxonomy/equipment'],
            ['PUT', `/workouts/taxonomy/muscle-groups/${ids.chest}`],
            ['DELETE', `/workouts/taxonomy/equipment/${ids.oldMachine}`],
          ]
        );
        assert.deepEqual(JSON.parse(String(calls[1]!.init.body)), { name: 'Trap bar' });
        assert.deepEqual(JSON.parse(String(calls[2]!.init.body)), { isActive: false });
      }
    );
  });

  it('sends the muscle role only together with a muscle filter', async () => {
    await withFetch(
      () => ok([]),
      async (calls) => {
        await workoutsApi.listExercises({ muscle: 'chest', muscleRole: 'primary', equipment: 'barbell' });
        await workoutsApi.listExercises({ muscleRole: 'primary' });
        const first = new URL(calls[0]!.url).searchParams;
        assert.equal(first.get('muscle'), 'chest');
        assert.equal(first.get('muscleRole'), 'primary');
        assert.equal(first.get('equipment'), 'barbell');
        assert.equal(new URL(calls[1]!.url).searchParams.has('muscleRole'), false);
      }
    );
  });
});
