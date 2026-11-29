import type { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AppError, conflict } from '../../../../shared/errors/app-error.js';
import { slugifyTaxonomyName, type TaxonomyKind, type TaxonomyTerm } from '../../domain/exercise-taxonomy.js';
import type { IExerciseTaxonomyRepository, IWorkoutAuditLogger, TaxonomyTermPatch } from '../ports.js';

export interface ExerciseTaxonomyView {
  muscleGroups: TaxonomyTerm[];
  equipment: TaxonomyTerm[];
}

interface AdminContext {
  adminId: string;
  ipAddress?: string;
  userAgent?: string;
}

const notFound = () => new AppError('not_found', 'NOT_FOUND', 'Taxonomy term not found.');

/** The vocabulary members filter by: active terms only. */
export class GetExerciseTaxonomyUseCase {
  constructor(private readonly taxonomy: IExerciseTaxonomyRepository) {}

  async execute(options: { includeInactive: boolean }): Promise<ExerciseTaxonomyView> {
    const [muscleGroups, equipment] = await Promise.all([
      this.taxonomy.list('muscle-groups', options),
      this.taxonomy.list('equipment', options),
    ]);
    return { muscleGroups, equipment };
  }
}

/**
 * Admin management of muscle groups and equipment. A term's slug is fixed when it is created (filters, saved links
 * and clients rely on it); its name, order and active flag can change. A rename rewrites the display copy on every
 * exercise that uses the term, in the same transaction.
 */
export class ManageExerciseTaxonomyUseCase {
  constructor(
    private readonly taxonomy: IExerciseTaxonomyRepository,
    private readonly uow: UnitOfWork,
    private readonly auditLogger: IWorkoutAuditLogger,
  ) {}

  async create(
    kind: TaxonomyKind,
    input: { name: string; sortOrder?: number },
    context: AdminContext,
  ): Promise<TaxonomyTerm> {
    const name = input.name.trim();
    let sortOrder = input.sortOrder;
    if (sortOrder === undefined) {
      // New terms go to the end of the list unless an order is given.
      const existing = await this.taxonomy.list(kind, { includeInactive: true });
      sortOrder = existing.reduce((max, term) => Math.max(max, term.sortOrder), 0) + 10;
    }
    const created = await this.taxonomy.create(kind, { slug: slugifyTaxonomyName(name), name, sortOrder });
    await this.audit(context, 'workout.taxonomy.create', { kind, termId: created.id, name: created.name });
    return created;
  }

  async update(
    kind: TaxonomyKind,
    id: string,
    patch: TaxonomyTermPatch,
    context: AdminContext,
  ): Promise<TaxonomyTerm> {
    const name = patch.name?.trim();
    const before = await this.taxonomy.findById(kind, id);
    if (!before) throw notFound();
    const updated = await this.uow.run(() =>
      this.taxonomy.update(kind, id, {
        ...(name !== undefined ? { name } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
      }),
    );
    if (!updated) throw notFound();
    await this.audit(context, 'workout.taxonomy.update', {
      kind,
      termId: id,
      name: updated.name,
      ...(updated.name !== before.name ? { previousName: before.name } : {}),
      ...(updated.isActive !== before.isActive ? { isActive: updated.isActive } : {}),
    });
    return updated;
  }

  async delete(kind: TaxonomyKind, id: string, context: AdminContext): Promise<void> {
    const before = await this.taxonomy.findById(kind, id);
    if (!before) throw notFound();
    const outcome = await this.taxonomy.delete(kind, id);
    if (outcome === 'not_found') throw notFound();
    if (outcome === 'in_use') {
      throw conflict(
        'TAXONOMY_TERM_IN_USE',
        `"${before.name}" is used by exercises (including deleted ones) and cannot be removed. Deactivate it instead.`,
      );
    }
    await this.audit(context, 'workout.taxonomy.delete', { kind, termId: id, name: before.name });
  }

  private audit(context: AdminContext, action: string, details: Record<string, unknown>): Promise<void> {
    return this.auditLogger.logAction(
      context.adminId,
      action,
      details,
      null,
      context.ipAddress,
      context.userAgent,
    );
  }
}
