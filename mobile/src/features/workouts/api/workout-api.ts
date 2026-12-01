import { apiClient } from '@/services/api-client';
import type {
  Exercise,
  ExerciseTaxonomy,
  WorkoutPlanSummaryView,
  WorkoutPlanDetailView,
  SaveWorkoutSessionInput,
  WorkoutSessionResponse,
  PersonalRecordView,
} from '../types/workout';

export interface ExerciseListParams {
  search?: string;
  /** A muscle group slug (or name). */
  muscle?: string;
  /** Narrows `muscle` to exercises where it is the primary (or secondary) target. */
  muscleRole?: 'primary' | 'secondary';
  category?: string;
  /** An equipment slug (or name). */
  equipment?: string;
  difficulty?: string;
  page?: number;
  limit?: number;
}

export interface WorkoutPlansParams {
  type?: 'all' | 'mine' | 'templates';
  page?: number;
  limit?: number;
}

export interface WorkoutSessionsParams {
  page?: number;
  limit?: number;
}

/**
 * The backend accepts `rpe` only as an omitted field or an integer from 1 to 10; `null` fails
 * validation with a 400. Queued offline sessions may still hold `rpe: null`, so clean it here.
 */
export function toSessionRequestBody(payload: SaveWorkoutSessionInput): SaveWorkoutSessionInput {
  return {
    ...payload,
    sets: payload.sets.map(({ rpe, ...set }) => {
      const validRpe = typeof rpe === 'number' && Number.isInteger(rpe) && rpe >= 1 && rpe <= 10;
      return validRpe ? { ...set, rpe } : set;
    }),
  };
}

/** An exercise as the API sends it (backend `exerciseViewSchema`); fields added later are optional. */
interface ExerciseWire {
  id: string;
  name: string;
  description?: string | null;
  instructions?: string[];
  tips?: string[];
  category?: string;
  primaryMuscles?: string[];
  secondaryMuscles?: string[];
  equipment?: string;
  muscleGroups?: { id: string; slug: string; name: string; role: 'primary' | 'secondary' }[];
  equipmentSlug?: string | null;
  difficulty?: string;
  imageUrl?: string | null;
  imageKey?: string | null;
  videoUrl?: string | null;
  updatedAt?: string;
}

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/**
 * One mapping for the list and the detail. Names come from `primaryMuscles`/`secondaryMuscles`, which the API has always
 * sent (an older mapping read a `primaryMuscle` field that never existed, so every exercise showed as "Full body"). The
 * taxonomy slugs are kept so local filtering matches the server's filters.
 */
export function toExercise(ex: ExerciseWire): Exercise {
  const primaryMuscles = ex.primaryMuscles ?? [];
  const secondaryMuscles = ex.secondaryMuscles ?? [];
  const primary = primaryMuscles[0];
  const groups = ex.muscleGroups ?? [];
  return {
    id: ex.id,
    name: ex.name,
    muscle: primary ? capitalize(primary) : 'Full body',
    equipment: ex.equipment ? capitalize(ex.equipment) : 'Barbell',
    level: ex.difficulty ? capitalize(ex.difficulty) : 'Intermediate',
    secondary: secondaryMuscles,
    primaryMuscles,
    instructions: ex.instructions || [],
    cues: ex.tips || [],
    secondaryMuscles,
    primaryMuscleSlugs: groups.filter((g) => g.role === 'primary').map((g) => g.slug),
    // Optional fields are left out rather than set to undefined (exactOptionalPropertyTypes).
    ...(ex.difficulty !== undefined ? { difficulty: ex.difficulty } : {}),
    ...(ex.imageUrl ? { image: ex.imageUrl } : {}),
    ...(ex.description !== undefined ? { description: ex.description } : {}),
    ...(ex.category !== undefined ? { category: ex.category } : {}),
    ...(primary !== undefined ? { primaryMuscle: primary } : {}),
    ...(ex.equipmentSlug ? { equipmentSlug: ex.equipmentSlug } : {}),
    ...(ex.tips !== undefined ? { tips: ex.tips } : {}),
    ...(ex.videoUrl !== undefined ? { videoUrl: ex.videoUrl } : {}),
    ...(ex.imageUrl !== undefined ? { imageUrl: ex.imageUrl } : {}),
    ...(ex.imageKey !== undefined ? { imageKey: ex.imageKey } : {}),
    ...(ex.updatedAt !== undefined ? { updatedAt: ex.updatedAt } : {}),
  };
}

export const workoutApi = {
  // 1. List Exercises
  async getExercises(params: ExerciseListParams = {}): Promise<{
    exercises: Exercise[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const res = await apiClient.get('/workouts/exercises', { params });
    const data: ExerciseWire[] = res.data?.data || [];
    const meta = res.data?.meta || {};
    return {
      exercises: data.map(toExercise),
      total: meta.total ?? data.length,
      page: meta.page ?? 1,
      totalPages: meta.totalPages ?? 1,
    };
  },

  // 1b. Exercise filter taxonomy (active muscle groups and equipment, with usage counts)
  async getExerciseTaxonomy(): Promise<ExerciseTaxonomy> {
    const res = await apiClient.get('/workouts/exercises/taxonomy');
    const data = res.data?.data;
    return {
      muscleGroups: Array.isArray(data?.muscleGroups) ? data.muscleGroups : [],
      equipment: Array.isArray(data?.equipment) ? data.equipment : [],
    };
  },

  // 2. Get Exercise Detail
  async getExerciseById(id: string): Promise<Exercise> {
    const res = await apiClient.get(`/workouts/exercises/${id}`);
    return toExercise(res.data?.data);
  },

  // 3. List Workout Plans / Templates
  async getWorkoutPlans(params: WorkoutPlansParams = {}): Promise<{
    plans: WorkoutPlanSummaryView[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const res = await apiClient.get('/workouts/plans', { params });
    const data = res.data?.data || [];
    const meta = res.data?.meta || {};
    return {
      plans: data,
      total: meta.total ?? data.length,
      page: meta.page ?? 1,
      totalPages: meta.totalPages ?? 1,
    };
  },

  // 4. Get Workout Plan Detail
  async getWorkoutPlanById(id: string): Promise<WorkoutPlanDetailView> {
    const res = await apiClient.get(`/workouts/plans/${id}`);
    return res.data?.data;
  },

  // 5. Create Workout Plan
  async createWorkoutPlan(data: {
    name: string;
    description?: string;
    difficulty?: 'beginner' | 'intermediate' | 'advanced';
    estimatedDurationMinutes?: number;
    tags?: string[];
    exercises: {
      exerciseId: string;
      orderIndex: number;
      targetSets: number;
      targetReps: string;
      targetRpe?: number;
      restSeconds?: number;
      notes?: string;
    }[];
  }): Promise<WorkoutPlanDetailView> {
    const res = await apiClient.post('/workouts/plans', data);
    return res.data?.data;
  },

  // 6. Save Completed Workout Session (Atomic & Idempotent)
  async saveWorkoutSession(
    payload: SaveWorkoutSessionInput,
    idempotencyKey?: string
  ): Promise<WorkoutSessionResponse> {
    const headers: Record<string, string> = {};
    if (idempotencyKey || payload.clientSessionId) {
      headers['Idempotency-Key'] = idempotencyKey || payload.clientSessionId;
    }

    const res = await apiClient.post('/workouts/sessions', toSessionRequestBody(payload), {
      headers,
    });
    return res.data?.data;
  },

  // 7. List Completed Workout Sessions
  async getWorkoutSessions(params: WorkoutSessionsParams = {}): Promise<{
    sessions: any[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const res = await apiClient.get('/workouts/sessions', { params });
    const data = res.data?.data || [];
    const meta = res.data?.meta || {};
    return {
      sessions: data,
      total: meta.total ?? data.length,
      page: meta.page ?? 1,
      totalPages: meta.totalPages ?? 1,
    };
  },

  // 8. Get Completed Session Detail
  async getSessionById(id: string): Promise<WorkoutSessionResponse> {
    const res = await apiClient.get(`/workouts/sessions/${id}`);
    return res.data?.data;
  },

  // 9. Personal Records
  async getPersonalRecords(exerciseId?: string, type: 'bests' | 'history' = 'bests'): Promise<PersonalRecordView[]> {
    const res = await apiClient.get('/workouts/records', {
      params: { exerciseId, type },
    });
    return res.data?.data || [];
  },

  // 10. Generate AI Workout Plan Preview
  async generateAiWorkoutPlan(data: {
    goal: string;
    experienceLevel: 'beginner' | 'intermediate' | 'advanced';
    availableEquipment: string[];
    daysPerWeek: number;
    sessionDurationMinutes: number;
    environment?: 'home' | 'gym' | 'bodyweight';
    physicalLimitations?: string[];
    targetMuscles?: string[];
    preferredExercises?: string[];
    excludedExercises?: string[];
    language?: string;
  }): Promise<{
    plan: any;
    validation: {
      isValid: boolean;
      errors: string[];
      warnings: string[];
      safetyScore: number;
      repaired: boolean;
      medicalRedFlags: string[];
    };
    traceId: string;
  }> {
    const res = await apiClient.post('/workouts/plans/ai/generate', data);
    return res.data?.data;
  },

  // 11. Adapt AI Workout Plan
  async adaptAiWorkoutPlan(data: {
    currentPlan: any;
    missedSessions?: string[];
    reducedDurationMinutes?: number;
    newEquipment?: string[];
    difficultyFeedback?: 'too_easy' | 'just_right' | 'too_hard';
    userFeedback?: string;
    recoveryScore?: number;
    language?: string;
  }): Promise<{
    plan: any;
    validation: {
      isValid: boolean;
      errors: string[];
      warnings: string[];
      safetyScore: number;
      repaired: boolean;
      medicalRedFlags: string[];
    };
    traceId: string;
  }> {
    const res = await apiClient.post('/workouts/plans/ai/adapt', data);
    return res.data?.data;
  },
};

