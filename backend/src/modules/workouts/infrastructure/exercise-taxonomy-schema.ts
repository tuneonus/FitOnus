import type { SqlExecutor } from '../../../database/transaction.js';

/**
 * Whether migration 0042 (exercise taxonomy) has been applied to the database this process talks to.
 *
 * A build that knows the taxonomy may start before the migration runs (the migration is a separate release step).
 * Until it has run, the exercise library keeps working exactly as before on the text columns: the catalog, the
 * filters, workout logging and the AI tools that search exercises must not fail because a release step is pending.
 * The check is repeated until the tables exist and then remembered, because a running schema never loses them.
 */
export class ExerciseTaxonomySchema {
  private present = false;

  constructor(private readonly db: SqlExecutor) {}

  async isPresent(): Promise<boolean> {
    if (this.present) return true;
    // The whole migration runs in one transaction, so its last table existing means all of it is there.
    const res = await this.db.query<{ present: boolean }>(
      `SELECT to_regclass('exercise_muscle_groups') IS NOT NULL AS present`,
    );
    this.present = res.rows[0]?.present === true;
    return this.present;
  }
}
