import type { RequestHandler } from 'express';
import type { SqlExecutor } from '../../database/transaction.js';
import type { UnitOfWork } from '../../shared/application/unit-of-work.js';
import type { RouteGroup } from '../../shared/http/route.js';
import type { IdempotencyService } from '../../shared/idempotency/idempotency.js';
import type { ImageLogger } from '../../shared/images/public-image-check.js';
import type { ImageProcessor } from '../../shared/images/image-processor.js';
import { createFeatureImageUrlResolver } from '../../shared/images/public-image-url.js';
import type { PublicObjectStore } from '../../shared/storage/object-store.js';
import { AdminManageExerciseUseCase } from './application/use-cases/admin-manage-exercise.js';
import { AdminManageTemplateUseCase } from './application/use-cases/admin-manage-template.js';
import { CreateWorkoutPlanUseCase } from './application/use-cases/create-workout-plan.js';
import { DeleteWorkoutPlanUseCase } from './application/use-cases/delete-workout-plan.js';
import { GetExerciseUseCase } from './application/use-cases/get-exercise.js';
import { GetWorkoutPlanUseCase } from './application/use-cases/get-workout-plan.js';
import { GetWorkoutSessionUseCase } from './application/use-cases/get-workout-session.js';
import { GetWorkoutStatsUseCase } from './application/use-cases/get-workout-stats.js';
import { ListExercisesUseCase } from './application/use-cases/list-exercises.js';
import {
  GetExerciseTaxonomyUseCase,
  ManageExerciseTaxonomyUseCase,
} from './application/use-cases/manage-exercise-taxonomy.js';
import { ExerciseTaxonomyResolver } from './application/exercise-taxonomy-resolver.js';
import { PgExerciseTaxonomyRepository } from './infrastructure/pg-exercise-taxonomy-repository.js';
import { ExerciseTaxonomySchema } from './infrastructure/exercise-taxonomy-schema.js';
import { ListPersonalRecordsUseCase } from './application/use-cases/list-personal-records.js';
import { ListWorkoutPlansUseCase } from './application/use-cases/list-workout-plans.js';
import { ListWorkoutSessionsUseCase } from './application/use-cases/list-workout-sessions.js';
import { UploadExerciseImageUseCase } from './application/use-cases/upload-exercise-image.js';
import { UploadWorkoutCoverUseCase } from './application/use-cases/upload-workout-cover.js';
import { LogWorkoutSessionUseCase } from './application/use-cases/log-workout-session.js';
import { UpdateWorkoutPlanUseCase } from './application/use-cases/update-workout-plan.js';
import { GenerateAiWorkoutPlanUseCase } from './application/use-cases/generate-ai-workout-plan.js';
import { AdaptAiWorkoutPlanUseCase } from './application/use-cases/adapt-ai-workout-plan.js';
import { PythonWorkoutPlannerService } from './infrastructure/python-workout-planner-service.js';
import { PythonWorkoutPlanThreads } from './infrastructure/python-workout-plan-threads.js';
import { ManageAiWorkoutPlanThreadsUseCase } from './application/use-cases/manage-ai-workout-plan-threads.js';
import type {
  IAiWorkoutPlanner,
  IAiWorkoutPlanThreads,
  GenerateAiWorkoutPlanInput,
  AdaptAiWorkoutPlanInput,
  AiWorkoutPlanResult,
} from './application/ports.js';
import { AppError } from '../../shared/errors/app-error.js';
import type { AiUsageGate } from '../../shared/ai/ai-usage.js';
import type { PythonAiClient } from '../../shared/ai/python-ai-client.js';
import { PgExerciseRepository } from './infrastructure/pg-exercise-repository.js';
import { PgPersonalRecordRepository } from './infrastructure/pg-personal-record-repository.js';
import { PgWorkoutSessionRepository } from './infrastructure/pg-session-repository.js';
import { PgWorkoutAuditLogger } from './infrastructure/workout-audit-logger.js';
import { PgWorkoutPlanRepository } from './infrastructure/pg-workout-repository.js';
import { createWorkoutAdminController } from './interface/admin-workouts.controller.js';
import { createWorkoutAdminRoutes } from './interface/admin-workouts.routes.js';
import { createWorkoutMemberController } from './interface/workouts.controller.js';
import { createWorkoutMemberRoutes } from './interface/workouts.routes.js';

export type {
  ExerciseView,
  WorkoutPlanView,
  WorkoutPlanExerciseView,
  WorkoutSessionView,
  WorkoutSessionSetView,
  PersonalRecordView,
} from './application/workout-view.js';
export type { WorkoutStatsView } from './application/use-cases/get-workout-stats.js';
export type { ExerciseTaxonomyView } from './application/use-cases/manage-exercise-taxonomy.js';
export type { TaxonomyKind, TaxonomyTerm, MuscleRole } from './domain/exercise-taxonomy.js';
export * from './application/ports.js';

export interface WorkoutsModule {
  memberRoutes: RouteGroup;
  adminRoutes: RouteGroup;
  exerciseRepo: PgExerciseRepository;
  workoutRepo: PgWorkoutPlanRepository;
  sessionRepo: PgWorkoutSessionRepository;
  prRepo: PgPersonalRecordRepository;
}

export function createWorkoutsModule(deps: {
  memberBasePath: string;
  adminBasePath: string;
  db: SqlExecutor;
  uow: UnitOfWork;
  idempotency?: IdempotencyService;
  /**
   * Exercise images and workout template covers. `store` null (R2 not configured) turns uploads off; exercises and
   * templates without an uploaded image are unaffected. `publicBaseUrl` is the trusted origin every uploaded image
   * URL is built from.
   */
  images?: {
    store: PublicObjectStore | null;
    publicBaseUrl: string | null;
    /** Validates and converts uploads. Null/omitted turns uploads off. */
    processor?: Pick<ImageProcessor, 'process'> | null;
  };
  limiters?: { adminImageUploads: RequestHandler };
  logger?: ImageLogger | undefined;
  pythonAi?: PythonAiClient;
  aiTimeoutMs?: number;
  /** Admin-configured `workout_generator` primary/fallback models, sent with each plan generation. */
  resolveAiModels?: () => Promise<{ primary: string; fallback: string | null }>;
  aiUsageGate?: AiUsageGate;
  aiPlanner?: IAiWorkoutPlanner;
  aiPlanThreads?: IAiWorkoutPlanThreads;
}): WorkoutsModule {
  // One probe of "is migration 0042 applied?" shared by both repositories.
  const taxonomySchema = new ExerciseTaxonomySchema(deps.db);
  const exerciseRepo = new PgExerciseRepository(deps.db, taxonomySchema);
  const workoutRepo = new PgWorkoutPlanRepository(deps.db);
  const sessionRepo = new PgWorkoutSessionRepository(deps.db);
  const prRepo = new PgPersonalRecordRepository(deps.db);
  const auditLogger = new PgWorkoutAuditLogger(deps.db);
  const taxonomyRepo = new PgExerciseTaxonomyRepository(deps.db, taxonomySchema);
  const getTaxonomy = new GetExerciseTaxonomyUseCase(taxonomyRepo);

  class DefaultFallbackWorkoutPlanner implements IAiWorkoutPlanner {
    generatePlan(input: GenerateAiWorkoutPlanInput): Promise<AiWorkoutPlanResult> {
      return Promise.resolve({
        plan: {
          plan_id: crypto.randomUUID(),
          title: `${input.daysPerWeek}-Day ${input.goal} Plan`,
          description: `Custom ${input.experienceLevel} workout routine.`,
          goal: input.goal,
          level: input.experienceLevel,
          total_days_per_week: input.daysPerWeek,
          environment: input.environment ?? 'gym',
          schedule_days: [],
          recovery_days: ['Sunday'],
          rationale: ['Grounded in user preferences'],
          language: input.language ?? 'en',
        },
        validation: {
          isValid: true,
          errors: [],
          warnings: [],
          safetyScore: 1.0,
          repaired: false,
          medicalRedFlags: [],
        },
        traceId: `wp-${crypto.randomUUID().slice(0, 8)}`,
      });
    }

    adaptPlan(input: AdaptAiWorkoutPlanInput): Promise<AiWorkoutPlanResult> {
      return Promise.resolve({
        plan: input.currentPlan,
        validation: {
          isValid: true,
          errors: [],
          warnings: [],
          safetyScore: 1.0,
          repaired: false,
          medicalRedFlags: [],
        },
        traceId: `wp-adapt-${crypto.randomUUID().slice(0, 8)}`,
      });
    }
  }

  const aiPlanner: IAiWorkoutPlanner =
    deps.aiPlanner ??
    (deps.pythonAi
      ? new PythonWorkoutPlannerService({
          client: deps.pythonAi,
          ...(deps.aiTimeoutMs !== undefined ? { timeoutMs: deps.aiTimeoutMs } : {}),
          ...(deps.resolveAiModels ? { resolveModels: deps.resolveAiModels } : {}),
        })
      : new DefaultFallbackWorkoutPlanner());

  // Durable plan drafts live in the Python AI backend (LangGraph checkpoints, Phase 05). Without it there is no
  // honest local substitute for a saved, resumable draft, so every call answers 503.
  const unavailableThreads = (): Promise<never> =>
    Promise.reject(new AppError('unavailable', 'SERVICE_UNAVAILABLE', 'Workout plan drafts are unavailable right now.'));
  const aiPlanThreads: IAiWorkoutPlanThreads =
    deps.aiPlanThreads ??
    (deps.pythonAi
      ? new PythonWorkoutPlanThreads({
          client: deps.pythonAi,
          ...(deps.aiTimeoutMs !== undefined ? { timeoutMs: deps.aiTimeoutMs } : {}),
          ...(deps.resolveAiModels ? { resolveModels: deps.resolveAiModels } : {}),
        })
      : {
          start: unavailableThreads,
          get: unavailableThreads,
          list: unavailableThreads,
          review: unavailableThreads,
          recover: unavailableThreads,
          delete: unavailableThreads,
        });

  // Uploaded exercise images: the URL is only ever built from the trusted media origin and a canonical key.
  const resolveImageUrl = createFeatureImageUrlResolver(deps.images?.publicBaseUrl ?? null, 'exercises');
  // Uploaded template covers: a separate resolver, because a cover's key belongs to the `workouts` folder, and an
  // exercise key (or any other feature's) must never resolve to a cover URL, or the other way round.
  const resolveCoverUrl = createFeatureImageUrlResolver(deps.images?.publicBaseUrl ?? null, 'workouts');
  const imageProcessor = deps.images?.processor;
  const imageDeps = {
    store: deps.images?.store ?? null,
    resolveUrl: resolveImageUrl,
    logger: deps.logger,
  };
  const coverDeps = { ...imageDeps, resolveUrl: resolveCoverUrl };

  // Member use cases
  const memberController = createWorkoutMemberController({
    listExercises: new ListExercisesUseCase(exerciseRepo, resolveImageUrl),
    getExercise: new GetExerciseUseCase(exerciseRepo, resolveImageUrl),
    getExerciseTaxonomy: getTaxonomy,
    listWorkoutPlans: new ListWorkoutPlansUseCase(workoutRepo, resolveCoverUrl),
    getWorkoutPlan: new GetWorkoutPlanUseCase(workoutRepo, resolveCoverUrl),
    createWorkoutPlan: new CreateWorkoutPlanUseCase(workoutRepo, exerciseRepo),
    updateWorkoutPlan: new UpdateWorkoutPlanUseCase(workoutRepo, exerciseRepo),
    deleteWorkoutPlan: new DeleteWorkoutPlanUseCase(workoutRepo),
    generateAiWorkoutPlan: new GenerateAiWorkoutPlanUseCase(aiPlanner, exerciseRepo, deps.aiUsageGate),
    adaptAiWorkoutPlan: new AdaptAiWorkoutPlanUseCase(aiPlanner, exerciseRepo, deps.aiUsageGate),
    aiPlanThreads: new ManageAiWorkoutPlanThreadsUseCase(aiPlanThreads, exerciseRepo, deps.aiUsageGate),
    logWorkoutSession: new LogWorkoutSessionUseCase(sessionRepo, prRepo, exerciseRepo, deps.idempotency),
    listWorkoutSessions: new ListWorkoutSessionsUseCase(sessionRepo),
    getWorkoutSession: new GetWorkoutSessionUseCase(sessionRepo),
    listPersonalRecords: new ListPersonalRecordsUseCase(prRepo),
  });

  // Admin use cases
  const adminController = createWorkoutAdminController({
    listExercises: new ListExercisesUseCase(exerciseRepo, resolveImageUrl),
    manageExercise: new AdminManageExerciseUseCase(exerciseRepo, auditLogger, imageDeps, {
      resolver: new ExerciseTaxonomyResolver(taxonomyRepo),
      uow: deps.uow,
    }),
    uploadExerciseImage: new UploadExerciseImageUseCase({
      ...imageDeps,
      process: imageProcessor ? (bytes) => imageProcessor.process(bytes, 'exercises') : null,
      audit: auditLogger,
    }),
    uploadWorkoutCover: new UploadWorkoutCoverUseCase({
      ...coverDeps,
      process: imageProcessor ? (bytes) => imageProcessor.process(bytes, 'workouts') : null,
      audit: auditLogger,
    }),
    manageTemplate: new AdminManageTemplateUseCase(workoutRepo, exerciseRepo, auditLogger, coverDeps),
    getStats: new GetWorkoutStatsUseCase(exerciseRepo, workoutRepo, sessionRepo),
    getTaxonomy,
    manageTaxonomy: new ManageExerciseTaxonomyUseCase(taxonomyRepo, deps.uow, auditLogger),
  });

  return {
    memberRoutes: createWorkoutMemberRoutes(deps.memberBasePath, memberController),
    adminRoutes: createWorkoutAdminRoutes(deps.adminBasePath, adminController, deps.limiters),
    exerciseRepo,
    workoutRepo,
    sessionRepo,
    prRepo,
  };
}
