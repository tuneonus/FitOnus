import request from 'supertest';
import { PgExerciseRepository } from '../../../src/modules/workouts/infrastructure/pg-exercise-repository.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestContext,
  login,
  seedUser,
  type LoggedIn,
  type SeededUser,
  type TestContext,
} from '../../helpers/test-app.js';

/**
 * Content Management C01: muscle groups and equipment as managed lookup tables (migration 0042), over HTTP with a
 * real PostgreSQL. The exercise API keeps its shape (names in primaryMuscles/secondaryMuscles/equipment) and gains
 * the term references; filters accept slugs or names; taxonomy management is admin-only.
 */

const ADMIN = '/api/v1/admin/workouts';
const ADMIN_EXERCISES = `${ADMIN}/exercises`;
const ADMIN_TAXONOMY = `${ADMIN}/taxonomy`;
const MEMBER_EXERCISES = '/api/v1/workouts/exercises';
const MEMBER_TAXONOMY = `${MEMBER_EXERCISES}/taxonomy`;

interface Term {
  id: string;
  slug: string;
  name: string;
  sortOrder: number;
  isActive: boolean;
  exerciseCount: number;
}

interface ExerciseBody {
  id: string;
  primaryMuscles: string[];
  secondaryMuscles: string[];
  equipment: string;
  equipmentId: string | null;
  equipmentSlug: string | null;
  muscleGroups: { id: string; slug: string; name: string; role: string }[];
}

describe('exercise taxonomy over HTTP (real container + PostgreSQL)', () => {
  let ctx: TestContext;
  let adminUser: SeededUser;
  let admin: LoggedIn;
  let member: LoggedIn;

  const api = () => request(ctx.app);
  const sql = <R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ) => ctx.db.pool.query<R>(text, values);

  const createExercise = (overrides: Record<string, unknown> = {}) =>
    api()
      .post(ADMIN_EXERCISES)
      .set(admin.auth)
      .send({
        name: 'Barbell bench press',
        instructions: ['Lower', 'Press'],
        primaryMuscles: ['chest'],
        secondaryMuscles: ['front-delts', 'TRICEPS'],
        equipment: 'barbell',
        category: 'strength',
        difficulty: 'intermediate',
        ...overrides,
      });

  const adminTaxonomy = async () =>
    (await api().get(ADMIN_TAXONOMY).set(admin.auth)).body.data as {
      muscleGroups: Term[];
      equipment: Term[];
    };

  const termBySlug = async (kind: 'muscleGroups' | 'equipment', slug: string) =>
    (await adminTaxonomy())[kind].find((t) => t.slug === slug)!;

  const memberList = async (query: Record<string, string>) => {
    const res = await api().get(MEMBER_EXERCISES).query(query).set(member.auth);
    expect(res.status).toBe(200);
    return (res.body.data as { name: string }[]).map((e) => e.name).sort();
  };

  /** Written straight to the table, the way code older than 0042 writes: no links, no equipment_id. */
  const insertLegacy = async (name: string, primary: string[], secondary: string[], equipment: string) =>
    (
      await sql<{ id: string }>(
        `INSERT INTO exercises (name, primary_muscles, secondary_muscles, equipment, category, difficulty, is_system)
         VALUES ($1, $2, $3, $4, 'strength', 'beginner', true) RETURNING id`,
        [name, primary, secondary, equipment],
      )
    ).rows[0]!.id;

  beforeAll(async () => {
    ctx = await createTestContext();
    adminUser = await seedUser(ctx.db.pool, { role: 'admin' });
    member = await login(ctx.app, await seedUser(ctx.db.pool));
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    admin = await login(ctx.app, adminUser);
    await sql('DELETE FROM exercises');
    await sql(`DELETE FROM muscle_groups WHERE sort_order >= 1000 OR slug IN ('trap-bar', 'rotator-cuff')`);
    await sql(`DELETE FROM equipment WHERE sort_order >= 1000 OR slug IN ('trap-bar', 'sled')`);
    await sql(
      `UPDATE muscle_groups SET is_active = true, name = initcap(replace(slug, '-', ' ')) WHERE slug = 'quads'`,
    );
    await sql(`UPDATE equipment SET is_active = true`);
    await sql(`UPDATE muscle_groups SET is_active = true`);
  });

  describe('reading the vocabulary', () => {
    it('lists the starter muscle groups and equipment to members, in display order', async () => {
      const res = await api().get(MEMBER_TAXONOMY).set(member.auth);
      expect(res.status).toBe(200);
      const { muscleGroups, equipment } = res.body.data as { muscleGroups: Term[]; equipment: Term[] };
      expect(muscleGroups.slice(0, 3).map((t) => t.slug)).toEqual(['chest', 'back', 'lats']);
      expect(equipment.map((t) => t.slug)).toContain('barbell');
      expect(muscleGroups.every((t) => t.isActive && t.exerciseCount === 0)).toBe(true);
    });

    it('requires authentication, and is not mistaken for an exercise id', async () => {
      expect((await api().get(MEMBER_TAXONOMY)).status).toBe(401);
    });

    it('counts live exercises per term and hides inactive terms from members only', async () => {
      expect((await createExercise()).status).toBe(201);
      const gone = (await createExercise({ name: 'Deleted press' })).body.data as ExerciseBody;
      await api().delete(`${ADMIN_EXERCISES}/${gone.id}`).set(admin.auth).expect(204);
      const calves = await termBySlug('muscleGroups', 'calves');
      await api()
        .put(`${ADMIN_TAXONOMY}/muscle-groups/${calves.id}`)
        .set(admin.auth)
        .send({ isActive: false })
        .expect(200);

      expect((await termBySlug('muscleGroups', 'chest')).exerciseCount).toBe(1);
      expect((await termBySlug('equipment', 'barbell')).exerciseCount).toBe(1);
      const memberTerms = (await api().get(MEMBER_TAXONOMY).set(member.auth)).body.data as {
        muscleGroups: Term[];
      };
      expect(memberTerms.muscleGroups.some((t) => t.slug === 'calves')).toBe(false);
      expect((await termBySlug('muscleGroups', 'calves')).isActive).toBe(false);
    });
  });

  describe('saving exercises against the taxonomy (same request shape as before)', () => {
    it('resolves names and slugs in any case to canonical terms, with roles, and keeps the text copy in sync', async () => {
      const res = await createExercise();
      expect(res.status).toBe(201);
      const body = res.body.data as ExerciseBody;
      expect(body.primaryMuscles).toEqual(['Chest']);
      expect(body.secondaryMuscles).toEqual(['Front delts', 'Triceps']);
      expect(body.equipment).toBe('Barbell');
      expect(body.equipmentSlug).toBe('barbell');
      expect(body.muscleGroups.map((m) => [m.slug, m.role])).toEqual([
        ['chest', 'primary'],
        ['front-delts', 'secondary'],
        ['triceps', 'secondary'],
      ]);
      const row = (
        await sql(
          'SELECT primary_muscles, secondary_muscles, equipment, equipment_id FROM exercises WHERE id = $1',
          [body.id],
        )
      ).rows[0]!;
      expect(row).toEqual({
        primary_muscles: ['Chest'],
        secondary_muscles: ['Front delts', 'Triceps'],
        equipment: 'Barbell',
        equipment_id: body.equipmentId,
      });
    });

    it('refuses unknown terms (422) and writes nothing', async () => {
      const res = await createExercise({ primaryMuscles: ['Chest', 'Wings'], equipment: 'Hoverboard' });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('TAXONOMY_TERM_UNKNOWN');
      expect((await sql('SELECT 1 FROM exercises')).rows).toHaveLength(0);
      expect((await sql('SELECT 1 FROM exercise_muscle_groups')).rows).toHaveLength(0);
    });

    it('refuses a muscle that is both primary and secondary (400)', async () => {
      const res = await createExercise({ secondaryMuscles: ['CHEST'] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('refuses newly assigning an inactive term, but lets an exercise that has it be edited', async () => {
      const created = (await createExercise({ primaryMuscles: ['Quads'], secondaryMuscles: [] })).body
        .data as ExerciseBody;
      const quads = await termBySlug('muscleGroups', 'quads');
      await api()
        .put(`${ADMIN_TAXONOMY}/muscle-groups/${quads.id}`)
        .set(admin.auth)
        .send({ isActive: false })
        .expect(200);

      const fresh = await createExercise({
        name: 'Leg press',
        primaryMuscles: ['Quads'],
        secondaryMuscles: [],
      });
      expect(fresh.status).toBe(422);
      expect(fresh.body.error.code).toBe('TAXONOMY_TERM_INACTIVE');

      const edited = await api()
        .put(`${ADMIN_EXERCISES}/${created.id}`)
        .set(admin.auth)
        .send({ primaryMuscles: ['Quads'], secondaryMuscles: ['Glutes'], name: 'Back squat' });
      expect(edited.status).toBe(200);
      expect((edited.body.data as ExerciseBody).secondaryMuscles).toEqual(['Glutes']);
    });

    it('changes only what was sent: equipment alone keeps the muscle links, muscles alone keep the equipment', async () => {
      const created = (await createExercise()).body.data as ExerciseBody;
      const equipmentOnly = await api()
        .put(`${ADMIN_EXERCISES}/${created.id}`)
        .set(admin.auth)
        .send({ equipment: 'Dumbbell' });
      expect(equipmentOnly.status).toBe(200);
      expect((equipmentOnly.body.data as ExerciseBody).muscleGroups).toEqual(created.muscleGroups);
      expect((equipmentOnly.body.data as ExerciseBody).equipmentSlug).toBe('dumbbell');

      const musclesOnly = await api()
        .put(`${ADMIN_EXERCISES}/${created.id}`)
        .set(admin.auth)
        .send({ secondaryMuscles: [] });
      const body = musclesOnly.body.data as ExerciseBody;
      expect(body.primaryMuscles).toEqual(['Chest']);
      expect(body.secondaryMuscles).toEqual([]);
      expect(body.equipment).toBe('Dumbbell');
    });

    it('links an exercise written by older code the first time it is saved', async () => {
      const id = await insertLegacy('Old row', ['chest'], ['triceps'], 'barbell');
      const before = (await api().get(`${MEMBER_EXERCISES}/${id}`).set(member.auth)).body
        .data as ExerciseBody;
      expect(before.muscleGroups).toEqual([]);
      expect(before.primaryMuscles).toEqual(['chest']);

      const saved = await api().put(`${ADMIN_EXERCISES}/${id}`).set(admin.auth).send({
        primaryMuscles: before.primaryMuscles,
        secondaryMuscles: before.secondaryMuscles,
        equipment: before.equipment,
      });
      expect(saved.status).toBe(200);
      const after = saved.body.data as ExerciseBody;
      expect(after.primaryMuscles).toEqual(['Chest']);
      expect(after.muscleGroups.map((m) => m.slug)).toEqual(['chest', 'triceps']);
      expect(after.equipmentSlug).toBe('barbell');
    });
  });

  describe('filtering the catalog', () => {
    beforeEach(async () => {
      await createExercise({ name: 'Bench', primaryMuscles: ['Chest'], secondaryMuscles: ['Triceps'] });
      await createExercise({
        name: 'Dip',
        primaryMuscles: ['Triceps'],
        secondaryMuscles: ['Chest'],
        equipment: 'Bodyweight',
      });
      await createExercise({ name: 'Squat', primaryMuscles: ['Quads'], secondaryMuscles: ['Glutes'] });
      await insertLegacy('Legacy fly', ['chest'], [], 'cable');
    });

    it('filters by muscle slug or name, either role by default, including not-yet-linked exercises', async () => {
      expect(await memberList({ muscle: 'chest' })).toEqual(['Bench', 'Dip', 'Legacy fly']);
      expect(await memberList({ muscle: 'Chest' })).toEqual(['Bench', 'Dip', 'Legacy fly']);
    });

    it('narrows the muscle filter to the primary or secondary role', async () => {
      expect(await memberList({ muscle: 'chest', muscleRole: 'primary' })).toEqual(['Bench', 'Legacy fly']);
      expect(await memberList({ muscle: 'chest', muscleRole: 'secondary' })).toEqual(['Dip']);
    });

    it('filters by equipment slug or name, combined with the muscle filter', async () => {
      expect(await memberList({ equipment: 'bodyweight' })).toEqual(['Dip']);
      expect(await memberList({ equipment: 'Barbell', muscle: 'quads' })).toEqual(['Squat']);
      expect(await memberList({ equipment: 'cable' })).toEqual(['Legacy fly']);
    });

    it('gives the admin list the same filters', async () => {
      const res = await api()
        .get(ADMIN_EXERCISES)
        .query({ muscle: 'triceps', muscleRole: 'primary' })
        .set(admin.auth);
      expect(res.status).toBe(200);
      expect((res.body.data as { name: string }[]).map((e) => e.name)).toEqual(['Dip']);
    });

    it('rejects an unknown role value', async () => {
      const res = await api()
        .get(MEMBER_EXERCISES)
        .query({ muscle: 'chest', muscleRole: 'tertiary' })
        .set(member.auth);
      expect(res.status).toBe(400);
    });

    it('serves the AI tool search (repository) by name, unchanged', async () => {
      // The coach's internal search_exercises tool calls this repository method with these arguments.
      const { exercises } = await new PgExerciseRepository(ctx.db.pool).list({
        muscle: 'chest',
        equipment: 'barbell',
        offset: 0,
        limit: 10,
      });
      expect(exercises.map((e) => [e.name, e.primaryMuscles[0], e.equipment])).toEqual([
        ['Bench', 'Chest', 'Barbell'],
      ]);
    });
  });

  describe('managing the vocabulary', () => {
    it('is admin-only', async () => {
      expect((await api().get(ADMIN_TAXONOMY).set(member.auth)).status).toBe(403);
      expect(
        (await api().post(`${ADMIN_TAXONOMY}/equipment`).set(member.auth).send({ name: 'Sled' })).status,
      ).toBe(403);
    });

    it('creates a term with a derived slug at the end of the list, refuses a duplicate name, and audits', async () => {
      const res = await api()
        .post(`${ADMIN_TAXONOMY}/equipment`)
        .set(admin.auth)
        .send({ name: ' Trap bar ' });
      expect(res.status).toBe(201);
      const term = res.body.data as Term;
      expect(term).toMatchObject({ slug: 'trap-bar', name: 'Trap bar', isActive: true, exerciseCount: 0 });
      const all = (await adminTaxonomy()).equipment;
      expect(all[all.length - 1]!.slug).toBe('trap-bar');

      const dup = await api().post(`${ADMIN_TAXONOMY}/equipment`).set(admin.auth).send({ name: 'TRAP BAR' });
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('TAXONOMY_TERM_EXISTS');

      const audit = await sql(`SELECT action FROM admin_audit_logs WHERE action LIKE 'workout.taxonomy.%'`);
      expect(audit.rows.map((r) => r.action)).toContain('workout.taxonomy.create');
    });

    it('validates the kind and the body', async () => {
      expect(
        (await api().post(`${ADMIN_TAXONOMY}/colours`).set(admin.auth).send({ name: 'Red' })).status,
      ).toBe(400);
      expect(
        (await api().post(`${ADMIN_TAXONOMY}/equipment`).set(admin.auth).send({ name: '   ' })).status,
      ).toBe(400);
      expect(
        (await api().post(`${ADMIN_TAXONOMY}/equipment`).set(admin.auth).send({ name: '!!!' })).status,
      ).toBe(400);
      const chest = await termBySlug('muscleGroups', 'chest');
      expect(
        (await api().put(`${ADMIN_TAXONOMY}/muscle-groups/${chest.id}`).set(admin.auth).send({})).status,
      ).toBe(400);
    });

    it('renames a term everywhere (API and text copy) while its slug and filters keep working', async () => {
      const created = (await createExercise({ primaryMuscles: ['Quads'], secondaryMuscles: ['Glutes'] })).body
        .data as ExerciseBody;
      const quads = await termBySlug('muscleGroups', 'quads');
      const res = await api()
        .put(`${ADMIN_TAXONOMY}/muscle-groups/${quads.id}`)
        .set(admin.auth)
        .send({ name: 'Quadriceps', sortOrder: 5 });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ slug: 'quads', name: 'Quadriceps', sortOrder: 5 });

      const exercise = (await api().get(`${MEMBER_EXERCISES}/${created.id}`).set(member.auth)).body
        .data as ExerciseBody;
      expect(exercise.primaryMuscles).toEqual(['Quadriceps']);
      const row = (
        await sql('SELECT primary_muscles, secondary_muscles FROM exercises WHERE id = $1', [created.id])
      ).rows[0]!;
      expect(row).toEqual({ primary_muscles: ['Quadriceps'], secondary_muscles: ['Glutes'] });
      expect(await memberList({ muscle: 'quads' })).toEqual(['Barbell bench press']);
      expect(await memberList({ muscle: 'Quadriceps' })).toEqual(['Barbell bench press']);
    });

    it('renames equipment in the text copy too', async () => {
      const created = (await createExercise()).body.data as ExerciseBody;
      await api()
        .put(`${ADMIN_TAXONOMY}/equipment/${created.equipmentId}`)
        .set(admin.auth)
        .send({ name: 'Olympic barbell' })
        .expect(200);
      expect((await sql('SELECT equipment FROM exercises WHERE id = $1', [created.id])).rows[0]).toEqual({
        equipment: 'Olympic barbell',
      });
      await api()
        .put(`${ADMIN_TAXONOMY}/equipment/${created.equipmentId}`)
        .set(admin.auth)
        .send({ name: 'Barbell' });
    });

    it('refuses to delete a term in use, even by a deleted exercise (409), and deletes an unused one', async () => {
      const created = (await createExercise()).body.data as ExerciseBody;
      await api().delete(`${ADMIN_EXERCISES}/${created.id}`).set(admin.auth).expect(204);
      const inUse = await api().delete(`${ADMIN_TAXONOMY}/equipment/${created.equipmentId}`).set(admin.auth);
      expect(inUse.status).toBe(409);
      expect(inUse.body.error.code).toBe('TAXONOMY_TERM_IN_USE');

      const sled = (await api().post(`${ADMIN_TAXONOMY}/equipment`).set(admin.auth).send({ name: 'Sled' }))
        .body.data as Term;
      expect((await api().delete(`${ADMIN_TAXONOMY}/equipment/${sled.id}`).set(admin.auth)).status).toBe(204);
      expect((await api().delete(`${ADMIN_TAXONOMY}/equipment/${sled.id}`).set(admin.auth)).status).toBe(404);
    });
  });
});
