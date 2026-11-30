import { z } from 'zod';
import { idempotencyHeadersSchema } from '../../../shared/http/schemas.js';
import { uploadedPublicImageSchema } from '../../../shared/images/public-image-schema.js';
import { EXERCISE_DIFFICULTIES } from '../domain/exercise.js';
import { MUSCLE_ROLES, TAXONOMY_KINDS, TAXONOMY_NAME_MAX_LENGTH } from '../domain/exercise-taxonomy.js';
import { EXTERNAL_URL_MAX_LENGTH, isExerciseImageKey, isHttpUrl } from '../domain/exercise-image.js';
import { isWorkoutCoverKey } from '../domain/workout-cover.js';
import { PR_RECORD_TYPES } from '../domain/personal-record.js';
import { CALORIE_SOURCES } from '../domain/workout-session.js';

// --- Shared Schemas ---

export const exerciseViewSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  description: z.string().nullable(),
  instructions: z.array(z.string()),
  tips: z.array(z.string()),
  commonMistakes: z.array(z.string()),
  primaryMuscles: z.array(z.string()),
  secondaryMuscles: z.array(z.string()),
  equipment: z.string(),
  // Managed taxonomy terms (migration 0042). The name fields above stay for older clients and the AI tools.
  muscleGroups: z.array(
    z.object({
      id: z.string().uuid(),
      slug: z.string(),
      name: z.string(),
      role: z.enum(MUSCLE_ROLES),
    }),
  ),
  equipmentId: z.string().uuid().nullable(),
  equipmentSlug: z.string().nullable(),
  category: z.string(),
  difficulty: z.enum(EXERCISE_DIFFICULTIES),
  isCompound: z.boolean(),
  // The picture to show: the uploaded image when there is one, otherwise the external URL (unchanged for the app).
  imageUrl: z.string().nullable(),
  imageKey: z.string().nullable(),
  externalImageUrl: z.string().nullable(),
  videoUrl: z.string().nullable(),
  isSystem: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const workoutPlanExerciseViewSchema = z.object({
  id: z.string().uuid(),
  workoutId: z.string().uuid(),
  exerciseId: z.string().uuid(),
  exerciseName: z.string().optional(),
  orderIndex: z.number().int().nonnegative(),
  targetSets: z.number().int().positive(),
  targetReps: z.string(),
  targetDurationSeconds: z.number().int().positive().nullable(),
  targetWeightKg: z.number().nonnegative(),
  restSeconds: z.number().int().nonnegative(),
  notes: z.string().nullable(),
  supersetGroup: z.number().int().positive().nullable(),
});

export const workoutPlanSummarySchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid().nullable(),
  name: z.string().min(1).max(120),
  description: z.string().nullable(),
  workoutType: z.string(),
  estimatedDurationMinutes: z.number().int().positive(),
  difficulty: z.enum(EXERCISE_DIFFICULTIES),
  isTemplate: z.boolean(),
  isAiGenerated: z.boolean(),
  tags: z.array(z.string()),
  // Additive: the public URL of a system template's cover image (null for everything else), and its key.
  coverImageUrl: z.string().nullable(),
  coverImageKey: z.string().nullable(),
  exercisesCount: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const workoutPlanDetailSchema = workoutPlanSummarySchema.extend({
  exercises: z.array(workoutPlanExerciseViewSchema),
});

export const workoutSessionSetViewSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  exerciseId: z.string().uuid(),
  exerciseName: z.string().optional(),
  setNumber: z.number().int().positive(),
  weightKg: z.number().nonnegative(),
  reps: z.number().int().nonnegative(),
  durationSeconds: z.number().int().positive().nullable(),
  isWarmup: z.boolean(),
  isDropset: z.boolean(),
  isFailure: z.boolean(),
  isPr: z.boolean(),
  rpe: z.number().int().min(1).max(10).nullable(),
  notes: z.string().nullable(),
});

export const personalRecordViewSchema = z.object({
  id: z.string().uuid(),
  exerciseId: z.string().uuid(),
  exerciseName: z.string().optional(),
  recordType: z.enum(PR_RECORD_TYPES),
  weightKg: z.number().nonnegative(),
  reps: z.number().int().nonnegative(),
  volumeKg: z.number().nonnegative(),
  estimated1rmKg: z.number().nonnegative(),
  sessionId: z.string().uuid().nullable(),
  achievedAt: z.string().datetime(),
  createdAt: z.string().datetime(),
});

export const workoutSessionViewSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  workoutId: z.string().uuid().nullable(),
  workoutName: z.string(),
  startedAt: z.string().datetime(),
  completedAt: z.string().datetime(),
  durationSeconds: z.number().int().nonnegative(),
  totalVolumeKg: z.number().nonnegative(),
  totalSets: z.number().int().nonnegative(),
  totalReps: z.number().int().nonnegative(),
  caloriesBurned: z.number().int().nonnegative().nullable(),
  caloriesSource: z.enum(CALORIE_SOURCES),
  isCaloriesEstimated: z.boolean(),
  difficultyRating: z.number().int().min(1).max(5).nullable(),
  notes: z.string().nullable(),
  isCompleted: z.boolean(),
  sets: z.array(workoutSessionSetViewSchema),
  newPersonalRecords: z.array(personalRecordViewSchema).optional(),
  createdAt: z.string().datetime(),
});

// --- Member Request Schemas ---

export const listExercisesRequest = {
  query: z.object({
    search: z.string().trim().max(100).optional(),
    // A muscle group slug or name (any case); muscleRole narrows it to primary or secondary use.
    muscle: z.string().trim().optional(),
    muscleRole: z.enum(MUSCLE_ROLES).optional(),
    category: z.string().trim().optional(),
    // An equipment slug or name (any case).
    equipment: z.string().trim().optional(),
    difficulty: z.enum(EXERCISE_DIFFICULTIES).optional(),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),
};

// --- Exercise taxonomy (muscle groups and equipment) ---

export const taxonomyTermSchema = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  name: z.string(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  /** Live (not deleted) exercises using the term. */
  exerciseCount: z.number().int().nonnegative(),
});

export const exerciseTaxonomySchema = z.object({
  muscleGroups: z.array(taxonomyTermSchema),
  equipment: z.array(taxonomyTermSchema),
});

const taxonomyNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(TAXONOMY_NAME_MAX_LENGTH)
  .refine((name) => /[\p{L}\p{N}]/u.test(name), 'Must contain a letter or digit');

const taxonomyKindParams = z.object({ kind: z.enum(TAXONOMY_KINDS) });

export const createTaxonomyTermRequest = {
  params: taxonomyKindParams,
  body: z.object({
    name: taxonomyNameSchema,
    sortOrder: z.number().int().min(0).max(100_000).optional(),
  }),
};

export const updateTaxonomyTermRequest = {
  params: taxonomyKindParams.extend({ id: z.string().uuid() }),
  body: z
    .object({
      name: taxonomyNameSchema.optional(),
      sortOrder: z.number().int().min(0).max(100_000).optional(),
      isActive: z.boolean().optional(),
    })
    .refine(
      (body) => Object.values(body).some((value) => value !== undefined),
      'Send at least one field to change',
    ),
};

export const deleteTaxonomyTermRequest = {
  params: taxonomyKindParams.extend({ id: z.string().uuid() }),
};

export const getExerciseRequest = {
  params: z.object({ id: z.string().uuid() }),
};

export const listWorkoutPlansRequest = {
  query: z.object({
    type: z.enum(['all', 'mine', 'templates']).default('all'),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),
};

export const getWorkoutPlanRequest = {
  params: z.object({ id: z.string().uuid() }),
};

const planExerciseInputSchema = z.object({
  exerciseId: z.string().uuid(),
  orderIndex: z.number().int().nonnegative(),
  targetSets: z.number().int().positive().default(3),
  targetReps: z.string().trim().min(1).max(20).default('8-12'),
  targetDurationSeconds: z.number().int().positive().optional(),
  targetWeightKg: z.number().nonnegative().optional(),
  restSeconds: z.number().int().nonnegative().default(90),
  notes: z.string().trim().max(500).optional(),
  supersetGroup: z.number().int().positive().optional(),
});

export const createWorkoutPlanRequest = {
  body: z.object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(1000).optional(),
    workoutType: z.string().trim().default('strength'),
    estimatedDurationMinutes: z.number().int().positive().default(45),
    difficulty: z.enum(EXERCISE_DIFFICULTIES).default('intermediate'),
    tags: z.array(z.string().trim()).default([]),
    exercises: z.array(planExerciseInputSchema).min(1),
  }),
};

export const updateWorkoutPlanRequest = {
  params: z.object({ id: z.string().uuid() }),
  body: z.object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(1000).optional(),
    workoutType: z.string().trim().optional(),
    estimatedDurationMinutes: z.number().int().positive().optional(),
    difficulty: z.enum(EXERCISE_DIFFICULTIES).optional(),
    tags: z.array(z.string().trim()).optional(),
    exercises: z.array(planExerciseInputSchema).min(1).optional(),
  }),
};

export const deleteWorkoutPlanRequest = {
  params: z.object({ id: z.string().uuid() }),
};

export const saveWorkoutSessionRequest = {
  headers: idempotencyHeadersSchema,
  body: z.object({
    workoutId: z.string().uuid().optional(),
    workoutName: z.string().trim().min(1).max(120),
    startedAt: z.string().datetime(),
    completedAt: z.string().datetime(),
    durationSeconds: z.number().int().positive(),
    difficultyRating: z.number().int().min(1).max(5).optional(),
    notes: z.string().trim().max(1000).optional(),
    caloriesBurned: z.number().int().nonnegative().optional(),
    caloriesSource: z.enum(CALORIE_SOURCES).default('estimated'),
    sets: z
      .array(
        z.object({
          exerciseId: z.string().uuid(),
          setNumber: z.number().int().positive(),
          weightKg: z.number().nonnegative().default(0),
          reps: z.number().int().nonnegative().default(0),
          durationSeconds: z.number().int().positive().optional(),
          isWarmup: z.boolean().default(false),
          isDropset: z.boolean().default(false),
          isFailure: z.boolean().default(false),
          rpe: z.number().int().min(1).max(10).optional(),
          notes: z.string().trim().max(300).optional(),
        }),
      )
      .min(1),
  }),
};

export const listWorkoutSessionsRequest = {
  query: z.object({
    workoutId: z.string().uuid().optional(),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),
};

export const getWorkoutSessionRequest = {
  params: z.object({ id: z.string().uuid() }),
};

export const listPersonalRecordsRequest = {
  query: z.object({
    exerciseId: z.string().uuid().optional(),
    type: z.enum(['current_best', 'history']).default('current_best'),
  }),
};

// --- Admin Request Schemas ---

/**
 * An external address typed by an admin: an absolute http or https URL and nothing else. `javascript:`, `data:`,
 * `file:`, `ftp:` and relative or protocol-relative addresses are refused (they would be shown in the app and in the
 * admin console). https is preferred (a release Android build will not load cleartext http images), but http is still
 * accepted so addresses saved before this rule stay valid.
 */
const externalUrlSchema = z
  .string()
  .trim()
  .max(EXTERNAL_URL_MAX_LENGTH, `Must be at most ${EXTERNAL_URL_MAX_LENGTH} characters.`)
  .refine(isHttpUrl, 'Must be an http or https URL.');

/**
 * The key the exercise image upload endpoint returned, never a URL: there is no field through which an external
 * address can enter as an uploaded image (an `imageKey` that is not exactly `onusfit/exercises/<32 hex>.webp` is
 * refused, as are keys of other features).
 */
const exerciseImageKeySchema = z
  .string()
  .refine(isExerciseImageKey, 'Must be an image key returned by the exercise image upload endpoint');

export const uploadedExerciseImageSchema = uploadedPublicImageSchema;

/**
 * The key the template cover upload endpoint returned, never a URL: there is no field through which an external
 * address can enter as a cover (a `coverImageKey` that is not exactly `onusfit/workouts/<32 hex>.webp` is refused).
 */
const workoutCoverKeySchema = z
  .string()
  .refine(isWorkoutCoverKey, 'Must be an image key returned by the workout template cover upload endpoint');

export const uploadedWorkoutCoverSchema = uploadedPublicImageSchema;

export const createExerciseAdminRequest = {
  body: z.object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(1000).nullable().optional(),
    instructions: z.array(z.string().trim().min(1)).min(1),
    tips: z.array(z.string().trim()).default([]),
    commonMistakes: z.array(z.string().trim()).default([]),
    // Names (or slugs) of managed taxonomy terms; unknown or inactive ones are refused with 422.
    primaryMuscles: z.array(z.string().trim().min(1)).min(1),
    secondaryMuscles: z.array(z.string().trim()).default([]),
    equipment: z.string().trim().min(1).max(50),
    category: z.string().trim().min(1).max(50),
    difficulty: z.enum(EXERCISE_DIFFICULTIES),
    isCompound: z.boolean().default(false),
    imageUrl: externalUrlSchema.nullable().optional(),
    imageKey: exerciseImageKeySchema.nullable().optional(),
    videoUrl: externalUrlSchema.nullable().optional(),
  }),
};

export const updateExerciseAdminRequest = {
  params: z.object({ id: z.string().uuid() }),
  body: z.object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(1000).optional(),
    instructions: z.array(z.string().trim().min(1)).min(1).optional(),
    tips: z.array(z.string().trim()).optional(),
    commonMistakes: z.array(z.string().trim()).optional(),
    primaryMuscles: z.array(z.string().trim().min(1)).min(1).optional(),
    secondaryMuscles: z.array(z.string().trim()).optional(),
    equipment: z.string().trim().min(1).max(50).optional(),
    category: z.string().trim().min(1).max(50).optional(),
    difficulty: z.enum(EXERCISE_DIFFICULTIES).optional(),
    isCompound: z.boolean().optional(),
    imageUrl: externalUrlSchema.nullable().optional(),
    imageKey: exerciseImageKeySchema.nullable().optional(),
    videoUrl: externalUrlSchema.nullable().optional(),
  }),
};

export const deleteExerciseAdminRequest = {
  params: z.object({ id: z.string().uuid() }),
};

export const listAdminTemplatesRequest = {
  query: z.object({
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(100).optional(),
  }),
};

export const createAdminTemplateRequest = {
  body: z.object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(1000).optional(),
    workoutType: z.string().trim().default('strength'),
    estimatedDurationMinutes: z.number().int().positive().default(45),
    difficulty: z.enum(EXERCISE_DIFFICULTIES).default('intermediate'),
    tags: z.array(z.string().trim()).default([]),
    coverImageKey: workoutCoverKeySchema.nullable().optional(),
    exercises: z.array(planExerciseInputSchema).min(1),
  }),
};

export const updateAdminTemplateRequest = {
  params: z.object({ id: z.string().uuid() }),
  body: z.object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(1000).optional(),
    workoutType: z.string().trim().optional(),
    estimatedDurationMinutes: z.number().int().positive().optional(),
    difficulty: z.enum(EXERCISE_DIFFICULTIES).optional(),
    tags: z.array(z.string().trim()).optional(),
    // Omitted = unchanged; null = remove the cover.
    coverImageKey: workoutCoverKeySchema.nullable().optional(),
    exercises: z.array(planExerciseInputSchema).min(1).optional(),
  }),
};

export const deleteAdminTemplateRequest = {
  params: z.object({ id: z.string().uuid() }),
};

export const workoutStatsSchema = z.object({
  totalExercises: z.number().int().nonnegative(),
  totalSystemTemplates: z.number().int().nonnegative(),
  totalTemplates: z.number().int().nonnegative().optional(),
  totalCompletedSessions: z.number().int().nonnegative(),
  totalSessions: z.number().int().nonnegative().optional(),
  totalVolumeLiftedKg: z.number().nonnegative(),
  totalVolumeKg: z.number().nonnegative().optional(),
  activeLiftersCount: z.number().int().nonnegative(),
});

// --- AI Workout Planner Schemas ---

export const generateAiWorkoutPlanRequest = {
  body: z.object({
    goal: z.string().trim().default('general_fitness'),
    experienceLevel: z.enum(['beginner', 'intermediate', 'advanced']).default('intermediate'),
    availableEquipment: z.array(z.string().trim()).default(['dumbbells', 'bench']),
    daysPerWeek: z.number().int().min(1).max(7).default(3),
    sessionDurationMinutes: z.number().int().min(15).max(120).default(45),
    environment: z.enum(['home', 'gym', 'bodyweight']).default('gym'),
    physicalLimitations: z.array(z.string().trim()).default([]),
    targetMuscles: z.array(z.string().trim()).default([]),
    preferredExercises: z.array(z.string().trim()).default([]),
    excludedExercises: z.array(z.string().trim()).default([]),
    language: z.string().default('en'),
  }),
};

export const adaptAiWorkoutPlanRequest = {
  body: z.object({
    currentPlan: z.record(z.string(), z.unknown()),
    missedSessions: z.array(z.string().trim()).default([]),
    reducedDurationMinutes: z.number().int().min(15).max(120).optional(),
    newEquipment: z.array(z.string().trim()).optional(),
    difficultyFeedback: z.enum(['too_easy', 'just_right', 'too_hard']).optional(),
    userFeedback: z.string().trim().max(1000).optional(),
    recoveryScore: z.number().min(0).max(100).optional(),
    language: z.string().default('en'),
  }),
};

export const aiPlanValidationSchema = z.object({
  isValid: z.boolean(),
  errors: z.array(z.string()),
  warnings: z.array(z.string()),
  safetyScore: z.number(),
  repaired: z.boolean(),
  medicalRedFlags: z.array(z.string()),
});

export const aiWorkoutPlanResponseSchema = z.object({
  plan: z.record(z.string(), z.unknown()),
  validation: aiPlanValidationSchema,
  traceId: z.string(),
});

// --- Durable, human-reviewed AI plan drafts (AI Engineering Phase 05) ---

const aiPlanThreadParams = z.object({ threadId: z.string().uuid() });
const aiPlanDecision = z.enum(['approve', 'reject', 'revise']);

/** Same body as the one-shot preview: a draft starts from the same member preferences. */
export const startAiPlanThreadRequest = generateAiWorkoutPlanRequest;

export const listAiPlanThreadsRequest = {
  query: z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }),
};

export const getAiPlanThreadRequest = { params: aiPlanThreadParams };

export const reviewAiPlanThreadRequest = {
  params: aiPlanThreadParams,
  body: z
    .object({
      /** The `version` the member was shown; a stale one is refused with 409 VERSION_CONFLICT. */
      expectedVersion: z.number().int().positive(),
      decision: aiPlanDecision,
      /** Required for `revise` (what to change); ignored otherwise. */
      feedback: z.string().trim().min(1).max(500).optional(),
    })
    .refine((body) => body.decision !== 'revise' || body.feedback !== undefined, {
      message: 'feedback is required when asking for a revision',
      path: ['feedback'],
    }),
};

export const recoverAiPlanThreadRequest = {
  params: aiPlanThreadParams,
  body: z.object({ expectedVersion: z.number().int().positive().optional() }),
};

export const deleteAiPlanThreadRequest = {
  params: aiPlanThreadParams,
  query: z.object({ expectedVersion: z.coerce.number().int().positive().optional() }),
};

export const aiPlanThreadSummarySchema = z.object({
  threadId: z.string().uuid(),
  status: z.enum(['running', 'awaiting_review', 'approved', 'rejected', 'failed']),
  version: z.number().int().positive(),
  revisionCount: z.number().int().nonnegative(),
  errorCode: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  expiresAt: z.string(),
});

export const aiPlanThreadSchema = aiPlanThreadSummarySchema.extend({
  maxRevisions: z.number().int().nonnegative(),
  allowedDecisions: z.array(aiPlanDecision),
  lastDecision: aiPlanDecision.nullable(),
  plan: z.record(z.string(), z.unknown()).nullable(),
  validation: aiPlanValidationSchema.nullable(),
  traceId: z.string(),
});
