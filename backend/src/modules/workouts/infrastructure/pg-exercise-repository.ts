import type { SqlExecutor } from '../../../database/transaction.js';
import { Exercise, type ExerciseDifficulty, type ExerciseProps } from '../domain/exercise.js';
import {
  slugifyTaxonomyName,
  type EquipmentRef,
  type ExerciseMuscleRef,
  type MuscleRole,
} from '../domain/exercise-taxonomy.js';
import type { ExerciseFilter, IExerciseRepository } from '../application/ports.js';
import { ExerciseTaxonomySchema } from './exercise-taxonomy-schema.js';

interface ExerciseRow {
  id: string;
  name: string;
  description: string | null;
  instructions: unknown;
  tips: unknown;
  common_mistakes: unknown;
  primary_muscles: string[];
  secondary_muscles: string[];
  equipment: string;
  category: string;
  difficulty: ExerciseDifficulty;
  is_compound: boolean;
  image_url: string | null;
  /** Absent (not null) while migration 0023 has not been applied: `SELECT *` has no such column. */
  image_key?: string | null;
  video_url: string | null;
  created_by: string | null;
  is_system: boolean;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  /** From the equipment lookup (migration 0042); null when the exercise has no equipment_id yet. */
  equipment_ref_id: string | null;
  equipment_slug: string | null;
  equipment_name: string | null;
  /** Linked muscle groups, primary first, each role in order. Empty when the exercise has no link rows yet. */
  muscle_groups: ExerciseMuscleRef[] | null;
}

/**
 * Every read joins the taxonomy: the lookup rows are the source of truth for names. The text columns are only the
 * fallback for an exercise that older code wrote without link rows.
 */
const TAXONOMY_SELECT = `
  SELECT e.*,
         q.id AS equipment_ref_id, q.slug AS equipment_slug, q.name AS equipment_name,
         COALESCE((
           SELECT json_agg(json_build_object('id', g.id, 'slug', g.slug, 'name', g.name, 'role', l.role)
                           ORDER BY l.role, l.sort_order, g.name)
           FROM exercise_muscle_groups l
           JOIN muscle_groups g ON g.id = l.muscle_group_id
           WHERE l.exercise_id = e.id
         ), '[]'::json) AS muscle_groups
  FROM exercises e
  LEFT JOIN equipment q ON q.id = e.equipment_id`;

/** The same row shape while migration 0042 has not been applied: every exercise reads as not linked. */
const LEGACY_SELECT = `
  SELECT e.*,
         NULL::uuid AS equipment_ref_id, NULL::text AS equipment_slug, NULL::text AS equipment_name,
         '[]'::json AS muscle_groups
  FROM exercises e`;

const MUSCLE_ARRAY_BY_ROLE: Record<MuscleRole | 'any', string> = {
  primary: `COALESCE(e.primary_muscles, ARRAY[]::text[])`,
  secondary: `COALESCE(e.secondary_muscles, ARRAY[]::text[])`,
  any: `COALESCE(e.primary_muscles, ARRAY[]::text[]) || COALESCE(e.secondary_muscles, ARRAY[]::text[])`,
};

function parseJsonArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map(String);
  if (typeof val === 'string') {
    try {
      const parsed: unknown = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      return [];
    }
  }
  return [];
}

function toDomain(row: ExerciseRow): Exercise {
  const muscleGroups = row.muscle_groups ?? [];
  // Linked exercises take their names from the lookup tables, so a renamed term shows its new name everywhere.
  const linked = muscleGroups.length > 0;
  const namesFor = (role: MuscleRole) =>
    muscleGroups.filter((ref) => ref.role === role).map((ref) => ref.name);
  const equipmentRef: EquipmentRef | null =
    row.equipment_ref_id && row.equipment_slug && row.equipment_name
      ? { id: row.equipment_ref_id, slug: row.equipment_slug, name: row.equipment_name }
      : null;
  return new Exercise({
    id: row.id,
    name: row.name,
    description: row.description,
    instructions: parseJsonArray(row.instructions),
    tips: parseJsonArray(row.tips),
    commonMistakes: parseJsonArray(row.common_mistakes),
    primaryMuscles: linked ? namesFor('primary') : (row.primary_muscles ?? []),
    secondaryMuscles: linked ? namesFor('secondary') : (row.secondary_muscles ?? []),
    equipment: equipmentRef?.name ?? row.equipment,
    muscleGroups,
    equipmentRef,
    category: row.category,
    difficulty: row.difficulty,
    isCompound: row.is_compound,
    imageUrl: row.image_url,
    // NULL (every exercise made before uploads existed) and an absent column both mean "no uploaded image", so reads
    // keep working while the schema is behind. Writes name the column, so they need migration 0023.
    imageKey: row.image_key ?? null,
    videoUrl: row.video_url,
    createdBy: row.created_by,
    isSystem: row.is_system,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  });
}

export class PgExerciseRepository implements IExerciseRepository {
  constructor(
    private readonly db: SqlExecutor,
    /** Shared with the taxonomy repository in the composition root, so the schema is probed once per process. */
    private readonly schema: ExerciseTaxonomySchema = new ExerciseTaxonomySchema(db),
  ) {}

  private async selectSql(): Promise<string> {
    return (await this.schema.isPresent()) ? TAXONOMY_SELECT : LEGACY_SELECT;
  }

  async findById(id: string): Promise<Exercise | null> {
    const res = await this.db.query<ExerciseRow>(
      `${await this.selectSql()} WHERE e.id = $1 AND e.deleted_at IS NULL LIMIT 1`,
      [id],
    );
    return res.rows[0] ? toDomain(res.rows[0]) : null;
  }

  async list(filter: ExerciseFilter): Promise<{ exercises: Exercise[]; total: number }> {
    const taxonomy = await this.schema.isPresent();
    const conditions: string[] = ['e.deleted_at IS NULL'];
    const values: unknown[] = [];
    const param = (value: unknown): string => {
      values.push(value);
      return `$${values.length}`;
    };

    if (filter.search && filter.search.trim().length > 0) {
      const p = param(`%${filter.search.trim()}%`);
      conditions.push(`(e.name ILIKE ${p} OR e.primary_muscles::text ILIKE ${p})`);
    }

    if (filter.muscle && filter.muscle.trim().length > 0) {
      const name = filter.muscle.trim();
      const nameParam = param(name);
      const textMatch = `EXISTS (SELECT 1 FROM unnest(${MUSCLE_ARRAY_BY_ROLE[filter.muscleRole ?? 'any']}) AS m WHERE LOWER(m) = LOWER(${nameParam}))`;
      if (taxonomy) {
        const slugParam = param(slugifyTaxonomyName(name));
        const roleClause = filter.muscleRole ? ` AND l.role = ${param(filter.muscleRole)}` : '';
        // A linked exercise matches through its link rows (slug or current name). An exercise older code wrote
        // without link rows matches on its text copy, exactly as before the taxonomy existed.
        conditions.push(`(
          EXISTS (
            SELECT 1 FROM exercise_muscle_groups l JOIN muscle_groups g ON g.id = l.muscle_group_id
            WHERE l.exercise_id = e.id${roleClause} AND (g.slug = ${slugParam} OR LOWER(g.name) = LOWER(${nameParam}))
          )
          OR (NOT EXISTS (SELECT 1 FROM exercise_muscle_groups l WHERE l.exercise_id = e.id) AND ${textMatch})
        )`);
      } else {
        conditions.push(textMatch);
      }
    }

    if (filter.category && filter.category.trim().length > 0) {
      conditions.push(`LOWER(e.category) = LOWER(${param(filter.category.trim())})`);
    }

    if (filter.equipment && filter.equipment.trim().length > 0) {
      const name = filter.equipment.trim();
      const nameParam = param(name);
      if (taxonomy) {
        const slugParam = param(slugifyTaxonomyName(name));
        conditions.push(`(
          EXISTS (
            SELECT 1 FROM equipment q
            WHERE q.id = e.equipment_id AND (q.slug = ${slugParam} OR LOWER(q.name) = LOWER(${nameParam}))
          )
          OR (e.equipment_id IS NULL AND LOWER(e.equipment) = LOWER(${nameParam}))
        )`);
      } else {
        conditions.push(`LOWER(e.equipment) = LOWER(${nameParam})`);
      }
    }

    if (filter.difficulty && filter.difficulty.trim().length > 0) {
      conditions.push(`LOWER(e.difficulty) = LOWER(${param(filter.difficulty.trim())})`);
    }

    const whereClause = conditions.join(' AND ');

    const countRes = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM exercises e WHERE ${whereClause}`,
      values,
    );
    const total = parseInt(countRes.rows[0]?.count ?? '0', 10);

    const offsetParam = param(filter.offset);
    const limitParam = param(filter.limit);
    const res = await this.db.query<ExerciseRow>(
      `${taxonomy ? TAXONOMY_SELECT : LEGACY_SELECT}
      WHERE ${whereClause}
      ORDER BY e.is_system DESC, e.name ASC
      OFFSET ${offsetParam}
      LIMIT ${limitParam}`,
      values,
    );
    return {
      exercises: res.rows.map(toDomain),
      total,
    };
  }

  /**
   * Replaces the muscle links of one exercise. Callers run this inside a unit of work together with the exercise
   * write, so the row, its links and its text copy change together.
   */
  private async replaceMuscleLinks(exerciseId: string, muscles: readonly ExerciseMuscleRef[]): Promise<void> {
    if (!(await this.schema.isPresent())) return;
    await this.db.query(`DELETE FROM exercise_muscle_groups WHERE exercise_id = $1`, [exerciseId]);
    if (muscles.length === 0) return;
    const orderWithinRole = new Map<MuscleRole, number>();
    const ids: string[] = [];
    const roles: string[] = [];
    const orders: number[] = [];
    for (const muscle of muscles) {
      const position = orderWithinRole.get(muscle.role) ?? 0;
      orderWithinRole.set(muscle.role, position + 1);
      ids.push(muscle.id);
      roles.push(muscle.role);
      orders.push(position);
    }
    await this.db.query(
      `INSERT INTO exercise_muscle_groups (exercise_id, muscle_group_id, role, sort_order)
       SELECT $1, link.muscle_group_id, link.role, link.sort_order
       FROM unnest($2::uuid[], $3::text[], $4::int[]) AS link (muscle_group_id, role, sort_order)`,
      [exerciseId, ids, roles, orders],
    );
  }

  async create(exercise: Exercise): Promise<Exercise> {
    // Before migration 0042 there is no equipment_id column: the exercise is stored with its text only.
    const taxonomy = await this.schema.isPresent();
    await this.db.query(
      `
      INSERT INTO exercises (
        id, name, description, instructions, tips, common_mistakes,
        primary_muscles, secondary_muscles, equipment, category, difficulty,
        is_compound, image_url, video_url, created_by, is_system,
        created_at, updated_at, deleted_at, image_key${taxonomy ? ', equipment_id' : ''}
      )
      VALUES (
        $1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb,
        $7, $8, $9, $10, $11,
        $12, $13, $14, $15, $16,
        $17, $18, $19, $20${taxonomy ? ', $21' : ''}
      )
      `,
      [
        exercise.id,
        exercise.name,
        exercise.description,
        JSON.stringify(exercise.instructions),
        JSON.stringify(exercise.tips),
        JSON.stringify(exercise.commonMistakes),
        exercise.primaryMuscles,
        exercise.secondaryMuscles,
        exercise.equipment,
        exercise.category,
        exercise.difficulty,
        exercise.isCompound,
        exercise.imageUrl,
        exercise.videoUrl,
        exercise.createdBy,
        exercise.isSystem,
        exercise.createdAt,
        exercise.updatedAt,
        exercise.deletedAt,
        exercise.imageKey,
        ...(taxonomy ? [exercise.equipmentRef?.id ?? null] : []),
      ],
    );
    await this.replaceMuscleLinks(exercise.id, exercise.muscleGroups);

    const created = await this.findByIdIncludingDeleted(exercise.id);
    if (!created) throw new Error(`Exercise ${exercise.id} vanished right after it was inserted.`);
    return created;
  }

  private async findByIdIncludingDeleted(id: string): Promise<Exercise | null> {
    const res = await this.db.query<ExerciseRow>(`${await this.selectSql()} WHERE e.id = $1 LIMIT 1`, [id]);
    return res.rows[0] ? toDomain(res.rows[0]) : null;
  }

  async update(id: string, patch: Partial<ExerciseProps>): Promise<Exercise | null> {
    const existing = await this.findById(id);
    if (!existing) return null;

    const updated = new Exercise({
      id: existing.id,
      name: patch.name ?? existing.name,
      description: patch.description !== undefined ? patch.description : existing.description,
      instructions: patch.instructions ?? [...existing.instructions],
      tips: patch.tips ?? [...existing.tips],
      commonMistakes: patch.commonMistakes ?? [...existing.commonMistakes],
      primaryMuscles: patch.primaryMuscles ?? [...existing.primaryMuscles],
      secondaryMuscles: patch.secondaryMuscles ?? [...existing.secondaryMuscles],
      equipment: patch.equipment ?? existing.equipment,
      // Names changed without taxonomy references (a caller that does not resolve terms) drop the stale links, so
      // readers fall back to the new text instead of showing the old terms.
      muscleGroups:
        patch.muscleGroups ??
        (patch.primaryMuscles !== undefined || patch.secondaryMuscles !== undefined
          ? []
          : [...existing.muscleGroups]),
      equipmentRef:
        patch.equipmentRef !== undefined
          ? patch.equipmentRef
          : patch.equipment !== undefined && patch.equipment !== existing.equipment
            ? null
            : existing.equipmentRef,
      category: patch.category ?? existing.category,
      difficulty: patch.difficulty ?? existing.difficulty,
      isCompound: patch.isCompound !== undefined ? patch.isCompound : existing.isCompound,
      imageUrl: patch.imageUrl !== undefined ? patch.imageUrl : existing.imageUrl,
      imageKey: patch.imageKey !== undefined ? patch.imageKey : existing.imageKey,
      videoUrl: patch.videoUrl !== undefined ? patch.videoUrl : existing.videoUrl,
      createdBy: existing.createdBy,
      isSystem: existing.isSystem,
      createdAt: existing.createdAt,
      updatedAt: patch.updatedAt ?? new Date(),
      deletedAt: patch.deletedAt !== undefined ? patch.deletedAt : existing.deletedAt,
    });

    const taxonomy = await this.schema.isPresent();
    const res = await this.db.query(
      `
      UPDATE exercises
      SET
        name = $2,
        description = $3,
        instructions = $4::jsonb,
        tips = $5::jsonb,
        common_mistakes = $6::jsonb,
        primary_muscles = $7,
        secondary_muscles = $8,
        equipment = $9,
        category = $10,
        difficulty = $11,
        is_compound = $12,
        image_url = $13,
        video_url = $14,
        updated_at = $15,
        deleted_at = $16,
        image_key = $17${taxonomy ? ',\n        equipment_id = $18' : ''}
      WHERE id = $1
      `,
      [
        updated.id,
        updated.name,
        updated.description,
        JSON.stringify(updated.instructions),
        JSON.stringify(updated.tips),
        JSON.stringify(updated.commonMistakes),
        updated.primaryMuscles,
        updated.secondaryMuscles,
        updated.equipment,
        updated.category,
        updated.difficulty,
        updated.isCompound,
        updated.imageUrl,
        updated.videoUrl,
        updated.updatedAt,
        updated.deletedAt,
        updated.imageKey,
        ...(taxonomy ? [updated.equipmentRef?.id ?? null] : []),
      ],
    );
    if ((res.rowCount ?? 0) === 0) return null;

    const linksChanged =
      patch.muscleGroups !== undefined ||
      patch.primaryMuscles !== undefined ||
      patch.secondaryMuscles !== undefined;
    if (linksChanged) await this.replaceMuscleLinks(id, updated.muscleGroups);

    return this.findByIdIncludingDeleted(id);
  }

  async softDelete(id: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE exercises SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL`,
      [id],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async countAll(): Promise<number> {
    const res = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM exercises WHERE deleted_at IS NULL`,
    );
    return parseInt(res.rows[0]?.count ?? '0', 10);
  }
}
