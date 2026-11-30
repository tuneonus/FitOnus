import { isPgError, isUniqueViolation, PG_ERROR } from '../../../database/errors.js';
import type { SqlExecutor } from '../../../database/transaction.js';
import { AppError, conflict } from '../../../shared/errors/app-error.js';
import type { TaxonomyKind, TaxonomyTerm } from '../domain/exercise-taxonomy.js';
import type { IExerciseTaxonomyRepository, TaxonomyTermPatch } from '../application/ports.js';
import { ExerciseTaxonomySchema } from './exercise-taxonomy-schema.js';

interface TermRow {
  id: string;
  slug: string;
  name: string;
  sort_order: number;
  is_active: boolean;
  exercise_count: number;
}

/**
 * Per kind: the lookup table (a fixed identifier, never user input) and how many live exercises use a term. The kind
 * itself is validated by the request schema, so only these two tables can ever be named.
 */
const KIND_SQL: Record<TaxonomyKind, { table: string; liveUsage: string; anyUsage: string }> = {
  'muscle-groups': {
    table: 'muscle_groups',
    liveUsage: `(SELECT COUNT(DISTINCT l.exercise_id)::int FROM exercise_muscle_groups l
                 JOIN exercises e ON e.id = l.exercise_id
                 WHERE l.muscle_group_id = t.id AND e.deleted_at IS NULL)`,
    anyUsage: `EXISTS (SELECT 1 FROM exercise_muscle_groups l WHERE l.muscle_group_id = t.id)`,
  },
  equipment: {
    table: 'equipment',
    liveUsage: `(SELECT COUNT(*)::int FROM exercises e WHERE e.equipment_id = t.id AND e.deleted_at IS NULL)`,
    anyUsage: `EXISTS (SELECT 1 FROM exercises e WHERE e.equipment_id = t.id)`,
  },
};

const termExists = () =>
  conflict(
    'TAXONOMY_TERM_EXISTS',
    'A term with this name already exists. Names must be unique, ignoring case.',
  );

function toTerm(kind: TaxonomyKind, row: TermRow): TaxonomyTerm {
  return {
    id: row.id,
    kind,
    slug: row.slug,
    name: row.name,
    sortOrder: row.sort_order,
    isActive: row.is_active,
    exerciseCount: row.exercise_count,
  };
}

const notMigrated = () =>
  new AppError(
    'unavailable',
    'SERVICE_UNAVAILABLE',
    'Exercise taxonomy management is not available yet: database migration 0042 has not been applied.',
  );

export class PgExerciseTaxonomyRepository implements IExerciseTaxonomyRepository {
  constructor(
    private readonly db: SqlExecutor,
    private readonly schema: ExerciseTaxonomySchema = new ExerciseTaxonomySchema(db),
  ) {}

  isAvailable(): Promise<boolean> {
    return this.schema.isPresent();
  }

  private async assertAvailable(): Promise<void> {
    if (!(await this.schema.isPresent())) throw notMigrated();
  }

  private select(kind: TaxonomyKind): string {
    const { table, liveUsage } = KIND_SQL[kind];
    return `SELECT t.id, t.slug, t.name, t.sort_order, t.is_active, ${liveUsage} AS exercise_count FROM ${table} t`;
  }

  async list(kind: TaxonomyKind, options: { includeInactive: boolean }): Promise<TaxonomyTerm[]> {
    if (!(await this.schema.isPresent())) return [];
    const where = options.includeInactive ? '' : 'WHERE t.is_active';
    const res = await this.db.query<TermRow>(
      `${this.select(kind)} ${where} ORDER BY t.sort_order, lower(t.name)`,
    );
    return res.rows.map((row) => toTerm(kind, row));
  }

  async findById(kind: TaxonomyKind, id: string): Promise<TaxonomyTerm | null> {
    if (!(await this.schema.isPresent())) return null;
    const res = await this.db.query<TermRow>(`${this.select(kind)} WHERE t.id = $1`, [id]);
    return res.rows[0] ? toTerm(kind, res.rows[0]) : null;
  }

  async findByNames(kind: TaxonomyKind, values: readonly string[]): Promise<TaxonomyTerm[]> {
    if (values.length === 0 || !(await this.schema.isPresent())) return [];
    const trimmed = values.map((value) => value.trim());
    const res = await this.db.query<TermRow>(
      `${this.select(kind)}
       WHERE t.slug = ANY (SELECT exercise_taxonomy_slug(v) FROM unnest($1::text[]) AS v)
          OR lower(t.name) = ANY (SELECT lower(v) FROM unnest($1::text[]) AS v)`,
      [trimmed],
    );
    return res.rows.map((row) => toTerm(kind, row));
  }

  async create(
    kind: TaxonomyKind,
    term: { slug: string; name: string; sortOrder: number },
  ): Promise<TaxonomyTerm> {
    await this.assertAvailable();
    const { table } = KIND_SQL[kind];
    try {
      const res = await this.db.query<{ id: string }>(
        `INSERT INTO ${table} (slug, name, sort_order) VALUES ($1, $2, $3) RETURNING id`,
        [term.slug, term.name, term.sortOrder],
      );
      const created = await this.findById(kind, res.rows[0]!.id);
      if (!created) throw new Error(`Taxonomy term ${res.rows[0]!.id} vanished right after it was inserted.`);
      return created;
    } catch (error) {
      if (isUniqueViolation(error)) throw termExists();
      throw error;
    }
  }

  async update(kind: TaxonomyKind, id: string, patch: TaxonomyTermPatch): Promise<TaxonomyTerm | null> {
    await this.assertAvailable();
    const { table } = KIND_SQL[kind];
    let renamed: boolean;
    try {
      const res = await this.db.query<{ renamed: boolean }>(
        `UPDATE ${table} t
         SET name = COALESCE($2, t.name),
             sort_order = COALESCE($3, t.sort_order),
             is_active = COALESCE($4, t.is_active),
             updated_at = now()
         FROM (SELECT name AS old_name FROM ${table} WHERE id = $1 FOR UPDATE) AS before
         WHERE t.id = $1
         RETURNING t.name IS DISTINCT FROM before.old_name AS renamed`,
        [id, patch.name ?? null, patch.sortOrder ?? null, patch.isActive ?? null],
      );
      if (res.rows.length === 0) return null;
      renamed = res.rows[0]!.renamed;
    } catch (error) {
      if (isUniqueViolation(error)) throw termExists();
      throw error;
    }

    // The text copy on exercises follows a rename in the same transaction, so code that reads the text columns (older
    // builds, a rollback) never shows the old name. updated_at is left alone: the exercise itself did not change.
    if (renamed) await this.refreshExerciseTextCopy(kind, id);

    return this.findById(kind, id);
  }

  private async refreshExerciseTextCopy(kind: TaxonomyKind, id: string): Promise<void> {
    if (kind === 'equipment') {
      await this.db.query(
        `UPDATE exercises e SET equipment = q.name FROM equipment q WHERE q.id = $1 AND e.equipment_id = q.id`,
        [id],
      );
      return;
    }
    const namesFor = (role: 'primary' | 'secondary') => `(
      SELECT array_agg(g.name ORDER BY l.sort_order, g.name)
      FROM exercise_muscle_groups l JOIN muscle_groups g ON g.id = l.muscle_group_id
      WHERE l.exercise_id = e.id AND l.role = '${role}'
    )`;
    await this.db.query(
      `UPDATE exercises e
       SET primary_muscles = COALESCE(${namesFor('primary')}, e.primary_muscles),
           secondary_muscles = COALESCE(${namesFor('secondary')}, ARRAY[]::text[])
       WHERE e.id IN (SELECT exercise_id FROM exercise_muscle_groups WHERE muscle_group_id = $1)`,
      [id],
    );
  }

  async delete(kind: TaxonomyKind, id: string): Promise<'deleted' | 'in_use' | 'not_found'> {
    await this.assertAvailable();
    const { table, anyUsage } = KIND_SQL[kind];
    try {
      const res = await this.db.query<{ in_use: boolean }>(
        `WITH target AS (SELECT t.id, ${anyUsage} AS in_use FROM ${table} t WHERE t.id = $1),
              removed AS (DELETE FROM ${table} WHERE id = (SELECT id FROM target WHERE NOT in_use) RETURNING id)
         SELECT target.in_use FROM target`,
        [id],
      );
      if (res.rows.length === 0) return 'not_found';
      return res.rows[0]!.in_use ? 'in_use' : 'deleted';
    } catch (error) {
      // A concurrent save attached the term between the check and the delete: the foreign key refuses it.
      if (isPgError(error) && error.code === PG_ERROR.FOREIGN_KEY_VIOLATION) return 'in_use';
      throw error;
    }
  }
}
