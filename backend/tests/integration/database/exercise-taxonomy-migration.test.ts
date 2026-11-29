import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadMigrations, runMigrations } from '../../../src/database/migration-runner.js';
import { slugifyTaxonomyName } from '../../../src/modules/workouts/domain/exercise-taxonomy.js';
import { PgExerciseRepository } from '../../../src/modules/workouts/infrastructure/pg-exercise-repository.js';
import { createTestDatabase, MIGRATIONS_DIR, type TestDatabase } from '../../helpers/test-database.js';

/**
 * Migration 0042 normalizes muscle groups and equipment. It runs on a library that already holds free-text values
 * (case variants, punctuation, values outside the starter vocabulary, a muscle listed in both roles, blanks,
 * non-ASCII, soft-deleted exercises). Requirements checked here:
 *   - no exercise value is modified (the text columns are the rollback copy) and nothing is lost
 *   - every non-blank value is linked to a term, with its role and order
 *   - case/punctuation variants share one term; the starter vocabulary is reused, not duplicated
 *   - the backfill function the seed uses is repeatable
 */

const TAXONOMY_MIGRATION = 42;

describe('migration 0042: exercise taxonomy backfill on existing data', () => {
  let db: TestDatabase;
  const dirs: string[] = [];
  const ids: Record<string, string> = {};
  let before: Record<string, unknown>[];

  const sql = <R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ) => db.pool.query<R>(text, values);

  /** Every column 0041 knew about: the migration may add equipment_id but must not change any of these. */
  const snapshot = async () =>
    (
      await sql(
        `SELECT id, name, primary_muscles, secondary_muscles, equipment, category, difficulty, is_compound,
                image_url, image_key, video_url, is_system, created_at, updated_at, deleted_at
           FROM exercises ORDER BY id`,
      )
    ).rows;

  const linksOf = async (id: string) =>
    (
      await sql<{ name: string; slug: string; role: string; sort_order: number }>(
        `SELECT g.name, g.slug, l.role, l.sort_order
           FROM exercise_muscle_groups l JOIN muscle_groups g ON g.id = l.muscle_group_id
          WHERE l.exercise_id = $1 ORDER BY l.role, l.sort_order`,
        [id],
      )
    ).rows;

  const equipmentOf = async (id: string) =>
    (
      await sql<{ name: string | null; slug: string | null }>(
        `SELECT q.name, q.slug FROM exercises e LEFT JOIN equipment q ON q.id = e.equipment_id WHERE e.id = $1`,
        [id],
      )
    ).rows[0]!;

  beforeAll(async () => {
    db = await createTestDatabase({ migrate: false });
    const all = await loadMigrations(MIGRATIONS_DIR);
    const writeDir = async (prefix: string, maxVersion: number) => {
      const dir = await mkdtemp(path.join(tmpdir(), prefix));
      dirs.push(dir);
      for (const migration of all.filter((m) => m.version <= maxVersion)) {
        await writeFile(path.join(dir, migration.filename), migration.sql);
      }
      return dir;
    };
    await runMigrations({
      pool: db.pool,
      directory: await writeDir('migrations-before-0042-', TAXONOMY_MIGRATION - 1),
    });

    const insert = async (
      key: string,
      primary: string[],
      secondary: string[],
      equipment: string,
      deleted = false,
    ) => {
      ids[key] = (
        await sql<{ id: string }>(
          `INSERT INTO exercises (name, primary_muscles, secondary_muscles, equipment, category, difficulty, is_system,
                                  deleted_at)
           VALUES ($1, $2, $3, $4, 'strength', 'beginner', true, CASE WHEN $5::boolean THEN now() END) RETURNING id`,
          [key, primary, secondary, equipment, deleted],
        )
      ).rows[0]!.id;
    };
    // Seed-style values that match the starter vocabulary.
    await insert('bench', ['Chest'], ['Front delts', 'Triceps'], 'Barbell');
    // Case and punctuation variants of starter terms, plus a repeat inside one list.
    await insert('fly', ['chest', 'CHEST'], ['front_delts'], 'dumbbell');
    // Values outside the starter vocabulary, sharing a slug between two spellings.
    await insert('sled', ['Posterior chain'], ['posterior-chain', 'Cardio'], 'Prowler Sled');
    await insert('sled2', ['Posterior Chain'], [], 'prowler sled');
    // A muscle in both roles (primary wins), a blank entry, a non-ASCII value.
    await insert('odd', ['Glutes', '  '], ['glutes', 'छाती'], 'Bodyweight');
    // A soft-deleted exercise is migrated too: it can be restored, and its terms must exist.
    await insert('gone', ['Hip abductors'], [], 'Band machine', true);
    before = await snapshot();

    await runMigrations({
      pool: db.pool,
      directory: await writeDir('migrations-through-0042-', TAXONOMY_MIGRATION),
    });
  }, 120_000);

  afterAll(async () => {
    await db?.drop();
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('does not modify any value an exercise already had (the text columns keep exactly what they held)', async () => {
    expect(await snapshot()).toEqual(before);
  });

  it('links seed-style values to the starter vocabulary, with roles and order', async () => {
    expect(await linksOf(ids.bench!)).toEqual([
      { name: 'Chest', slug: 'chest', role: 'primary', sort_order: 0 },
      { name: 'Front delts', slug: 'front-delts', role: 'secondary', sort_order: 0 },
      { name: 'Triceps', slug: 'triceps', role: 'secondary', sort_order: 1 },
    ]);
    expect(await equipmentOf(ids.bench!)).toEqual({ name: 'Barbell', slug: 'barbell' });
  });

  it('maps case and punctuation variants to the existing term instead of creating duplicates', async () => {
    expect(await linksOf(ids.fly!)).toEqual([
      { name: 'Chest', slug: 'chest', role: 'primary', sort_order: 0 },
      { name: 'Front delts', slug: 'front-delts', role: 'secondary', sort_order: 0 },
    ]);
    expect(await equipmentOf(ids.fly!)).toEqual({ name: 'Dumbbell', slug: 'dumbbell' });
    const chestTerms = await sql(`SELECT 1 FROM muscle_groups WHERE slug = 'chest' OR lower(name) = 'chest'`);
    expect(chestTerms.rows).toHaveLength(1);
  });

  it('creates one term per new value, shared by its spellings, after the starter list', async () => {
    const terms = await sql<{ slug: string; name: string; sort_order: number }>(
      `SELECT slug, name, sort_order FROM muscle_groups WHERE slug IN ('posterior-chain', 'cardio') ORDER BY slug`,
    );
    expect(terms.rows.map((t) => t.slug)).toEqual(['cardio', 'posterior-chain']);
    expect(terms.rows.every((t) => t.sort_order === 1000)).toBe(true);
    expect((await linksOf(ids.sled!)).map((l) => [l.slug, l.role])).toEqual([
      ['posterior-chain', 'primary'],
      ['cardio', 'secondary'],
    ]);
    expect((await linksOf(ids.sled2!)).map((l) => l.slug)).toEqual(['posterior-chain']);
    expect(await equipmentOf(ids.sled!)).toEqual(await equipmentOf(ids.sled2!));
    expect((await equipmentOf(ids.sled!)).slug).toBe('prowler-sled');
  });

  it('keeps the primary role on overlap, skips blanks, and gives a non-ASCII value a hash slug', async () => {
    const links = await linksOf(ids.odd!);
    expect(links.map((l) => [l.name, l.role])).toEqual([
      ['Glutes', 'primary'],
      ['छाती', 'secondary'],
    ]);
    expect(links[1]!.slug).toBe(slugifyTaxonomyName('छाती'));
  });

  it('migrates soft-deleted exercises too, so a restore finds its terms', async () => {
    expect((await linksOf(ids.gone!)).map((l) => l.name)).toEqual(['Hip abductors']);
    expect((await equipmentOf(ids.gone!)).name).toBe('Band machine');
  });

  it('leaves no stored value unlinked', async () => {
    const orphans = await sql(
      `SELECT e.id, m AS value FROM exercises e
         CROSS JOIN LATERAL unnest(e.primary_muscles || e.secondary_muscles) AS m
        WHERE btrim(m) <> ''
          AND NOT EXISTS (
            SELECT 1 FROM exercise_muscle_groups l JOIN muscle_groups g ON g.id = l.muscle_group_id
             WHERE l.exercise_id = e.id AND (g.slug = exercise_taxonomy_slug(m) OR lower(g.name) = lower(btrim(m))))`,
    );
    expect(orphans.rows).toEqual([]);
    expect((await sql(`SELECT 1 FROM exercises WHERE equipment_id IS NULL`)).rows).toEqual([]);
  });

  it('uses the same slug rule in SQL and TypeScript', async () => {
    for (const name of [
      'Chest',
      '  Front delts ',
      'Pull-up bar',
      'EZ  bar!!',
      '--Lower___back--',
      'छाती',
      'x'.repeat(70),
    ]) {
      const res = await sql<{ slug: string }>('SELECT exercise_taxonomy_slug($1) AS slug', [name]);
      expect(res.rows[0]!.slug).toBe(slugifyTaxonomyName(name));
    }
  });

  it('reads migrated exercises with names from the lookup tables', async () => {
    const repo = new PgExerciseRepository(db.pool);
    const fly = await repo.findById(ids.fly!);
    expect(fly?.primaryMuscles).toEqual(['Chest']);
    expect(fly?.secondaryMuscles).toEqual(['Front delts']);
    expect(fly?.equipment).toBe('Dumbbell');
    expect(fly?.equipmentRef?.slug).toBe('dumbbell');
  });

  it('re-running the seed backfill for some exercises rebuilds their links and changes nothing else', async () => {
    const linksBefore = await sql(
      'SELECT * FROM exercise_muscle_groups ORDER BY exercise_id, muscle_group_id',
    );
    const termsBefore = await sql('SELECT id, slug, name FROM muscle_groups ORDER BY id');
    await sql('SELECT sync_exercise_taxonomy_from_legacy($1::uuid[])', [[ids.bench, ids.odd]]);
    await sql('SELECT sync_exercise_taxonomy_from_legacy(NULL)');
    expect(
      (await sql('SELECT * FROM exercise_muscle_groups ORDER BY exercise_id, muscle_group_id')).rows,
    ).toEqual(linksBefore.rows);
    expect((await sql('SELECT id, slug, name FROM muscle_groups ORDER BY id')).rows).toEqual(
      termsBefore.rows,
    );
    expect(await snapshot()).toEqual(before);
  });

  it('refuses to delete a term while any exercise uses it', async () => {
    await expect(sql(`DELETE FROM muscle_groups WHERE slug = 'chest'`)).rejects.toMatchObject({
      code: '23503',
    });
    await expect(sql(`DELETE FROM equipment WHERE slug = 'barbell'`)).rejects.toMatchObject({
      code: '23503',
    });
  });
});
