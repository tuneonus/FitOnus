import type { Exercise, ExerciseProps } from '../domain/exercise.js';
import type { MuscleRole, TaxonomyKind, TaxonomyTerm } from '../domain/exercise-taxonomy.js';
import type { PersonalRecord } from '../domain/personal-record.js';
import type { WorkoutPlan } from '../domain/workout-plan.js';
import type { WorkoutSession } from '../domain/workout-session.js';

export interface ExerciseFilter {
  search?: string;
  /** A muscle group slug or display name (any case). */
  muscle?: string;
  /** Restricts `muscle` to exercises where it is primary or secondary. Omitted = either role. */
  muscleRole?: MuscleRole;
  /** An equipment slug or display name (any case). */
  category?: string;
  equipment?: string;
  difficulty?: string;
  offset: number;
  limit: number;
}

export interface IExerciseRepository {
  findById(id: string): Promise<Exercise | null>;
  list(filter: ExerciseFilter): Promise<{ exercises: Exercise[]; total: number }>;
  create(exercise: Exercise): Promise<Exercise>;
  update(id: string, patch: Partial<ExerciseProps>): Promise<Exercise | null>;
  softDelete(id: string): Promise<boolean>;
  countAll(): Promise<number>;
}

export interface TaxonomyTermPatch {
  name?: string;
  sortOrder?: number;
  isActive?: boolean;
}

/**
 * Muscle group and equipment vocabularies. Writes that change a name must run inside a unit of work: a rename also
 * rewrites the display copy on the exercises that use the term.
 */
export interface IExerciseTaxonomyRepository {
  /**
   * False until migration 0042 has been applied. Meanwhile lists are empty, lookups find nothing and management
   * writes answer 503; exercise saves keep the names they are given (the pre-taxonomy behaviour).
   */
  isAvailable(): Promise<boolean>;
  list(kind: TaxonomyKind, options: { includeInactive: boolean }): Promise<TaxonomyTerm[]>;
  findById(kind: TaxonomyKind, id: string): Promise<TaxonomyTerm | null>;
  /** Terms (active or not) whose slug or case-insensitive name matches one of `values`. */
  findByNames(kind: TaxonomyKind, values: readonly string[]): Promise<TaxonomyTerm[]>;
  /** Throws `TAXONOMY_TERM_EXISTS` (409) when the slug or name is taken. */
  create(kind: TaxonomyKind, term: { slug: string; name: string; sortOrder: number }): Promise<TaxonomyTerm>;
  /** Null when the term does not exist. Throws `TAXONOMY_TERM_EXISTS` (409) when the new name is taken. */
  update(kind: TaxonomyKind, id: string, patch: TaxonomyTermPatch): Promise<TaxonomyTerm | null>;
  /** 'in_use' when any exercise, including a soft-deleted one, still refers to the term. */
  delete(kind: TaxonomyKind, id: string): Promise<'deleted' | 'in_use' | 'not_found'>;
}

export interface WorkoutPlanFilter {
  type?: 'all' | 'mine' | 'templates';
  offset: number;
  limit: number;
}

export interface IWorkoutPlanRepository {
  findById(id: string): Promise<WorkoutPlan | null>;
  listForUser(userId: string, filter: WorkoutPlanFilter): Promise<{ plans: WorkoutPlan[]; total: number }>;
  listSystemTemplates(
    offset: number,
    limit: number,
    search?: string,
  ): Promise<{ templates: WorkoutPlan[]; total: number }>;
  create(plan: WorkoutPlan): Promise<WorkoutPlan>;
  update(id: string, plan: WorkoutPlan): Promise<WorkoutPlan | null>;
  softDelete(id: string): Promise<boolean>;
  countSystemTemplates(): Promise<number>;
}

export interface SessionFilter {
  workoutId?: string;
  startDate?: Date;
  endDate?: Date;
  offset: number;
  limit: number;
}

export interface IWorkoutSessionRepository {
  findById(id: string): Promise<WorkoutSession | null>;
  listForUser(userId: string, filter: SessionFilter): Promise<{ sessions: WorkoutSession[]; total: number }>;
  saveCompletedSession(session: WorkoutSession): Promise<WorkoutSession>;
  countCompletedSessions(): Promise<number>;
  getTotalVolumeLifted(): Promise<number>;
  getDistinctLiftersCount(): Promise<number>;
}

export interface IPersonalRecordRepository {
  findCurrentBestsForExercise(userId: string, exerciseId: string): Promise<PersonalRecord[]>;
  listCurrentBests(userId: string, exerciseId?: string): Promise<PersonalRecord[]>;
  listProgressionHistory(userId: string, exerciseId: string): Promise<PersonalRecord[]>;
  insertMilestones(records: PersonalRecord[]): Promise<PersonalRecord[]>;
}

export interface IWorkoutAuditLogger {
  logAction(
    adminId: string,
    action: string,
    details: Record<string, unknown>,
    targetUserId?: string | null,
    ipAddress?: string | null,
    userAgent?: string | null,
  ): Promise<void>;
}

/** One exercise of the live library the AI planner may choose from (Python's `exercise_catalog`). */
export interface AiExerciseCatalogItem {
  id: string;
  name: string;
  primaryMuscles: string[];
  secondaryMuscles: string[];
  equipment: string;
  difficulty: string;
  category: string;
  isCompound: boolean;
}

export interface GenerateAiWorkoutPlanInput {
  userId: string;
  goal: string;
  experienceLevel: string;
  availableEquipment: string[];
  daysPerWeek: number;
  sessionDurationMinutes: number;
  environment?: string;
  physicalLimitations?: string[];
  targetMuscles?: string[];
  preferredExercises?: string[];
  excludedExercises?: string[];
  language?: string;
  /** The live exercise library; plans use only these IDs, so a saved plan references real exercises. */
  exerciseCatalog?: AiExerciseCatalogItem[];
}

export interface AdaptAiWorkoutPlanInput {
  userId: string;
  currentPlan: unknown;
  missedSessions?: string[];
  reducedDurationMinutes?: number;
  newEquipment?: string[];
  difficultyFeedback?: 'too_easy' | 'just_right' | 'too_hard';
  userFeedback?: string;
  recoveryScore?: number;
  language?: string;
  /** The live exercise library that substitutions are chosen from. */
  exerciseCatalog?: AiExerciseCatalogItem[];
}

export interface AiPlanValidationResult {
  isValid: boolean;
  errors: string[];
  warnings: string[];
  safetyScore: number;
  repaired: boolean;
  medicalRedFlags: string[];
}

export interface AiWorkoutPlanResult {
  plan: unknown;
  validation: AiPlanValidationResult;
  traceId: string;
}

export interface IAiWorkoutPlanner {
  generatePlan(input: GenerateAiWorkoutPlanInput): Promise<AiWorkoutPlanResult>;
  adaptPlan(input: AdaptAiWorkoutPlanInput): Promise<AiWorkoutPlanResult>;
}

// --- Durable, human-reviewed AI plan drafts (AI Engineering Phase 05) -----------------------------------------
// The Python AI backend drafts a plan, checkpoints it to PostgreSQL and waits for the member to approve, reject or
// ask for a revision. Node authenticates, applies quota to the steps that call the model, and maps errors.

export type AiPlanThreadStatus = 'running' | 'awaiting_review' | 'approved' | 'rejected' | 'failed';
export type AiPlanReviewDecision = 'approve' | 'reject' | 'revise';

export interface AiPlanThreadSummary {
  threadId: string;
  status: AiPlanThreadStatus;
  /** Incremented on every change; send it back with a decision so a stale screen cannot apply one. */
  version: number;
  revisionCount: number;
  /** Machine code of the last failed run (e.g. WORKFLOW_TIMEOUT); `failed` threads can be recovered. */
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface AiPlanThread extends AiPlanThreadSummary {
  maxRevisions: number;
  /** What the member may decide now (empty unless `awaiting_review`; never `approve` for an unsafe draft). */
  allowedDecisions: AiPlanReviewDecision[];
  lastDecision: AiPlanReviewDecision | null;
  plan: unknown;
  validation: AiPlanValidationResult | null;
  traceId: string;
}

export interface ReviewAiPlanThreadInput {
  userId: string;
  threadId: string;
  expectedVersion: number;
  decision: AiPlanReviewDecision;
  feedback?: string;
}

export interface IAiWorkoutPlanThreads {
  start(input: GenerateAiWorkoutPlanInput): Promise<AiPlanThread>;
  get(userId: string, threadId: string): Promise<AiPlanThread>;
  list(userId: string, limit: number): Promise<AiPlanThreadSummary[]>;
  review(input: ReviewAiPlanThreadInput): Promise<AiPlanThread>;
  recover(userId: string, threadId: string, expectedVersion?: number): Promise<AiPlanThread>;
  delete(userId: string, threadId: string, expectedVersion?: number): Promise<void>;
}
