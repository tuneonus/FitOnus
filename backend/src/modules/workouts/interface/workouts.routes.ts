import { z } from 'zod';
import { defineRoute, type RouteGroup } from '../../../shared/http/route.js';
import type { WorkoutMemberController } from './workouts.controller.js';
import {
  createWorkoutPlanRequest,
  deleteWorkoutPlanRequest,
  exerciseViewSchema,
  getExerciseRequest,
  getWorkoutPlanRequest,
  getWorkoutSessionRequest,
  listExercisesRequest,
  listPersonalRecordsRequest,
  listWorkoutPlansRequest,
  listWorkoutSessionsRequest,
  personalRecordViewSchema,
  saveWorkoutSessionRequest,
  updateWorkoutPlanRequest,
  workoutPlanDetailSchema,
  workoutPlanSummarySchema,
  workoutSessionViewSchema,
  generateAiWorkoutPlanRequest,
  adaptAiWorkoutPlanRequest,
  aiWorkoutPlanResponseSchema,
  startAiPlanThreadRequest,
  listAiPlanThreadsRequest,
  getAiPlanThreadRequest,
  reviewAiPlanThreadRequest,
  recoverAiPlanThreadRequest,
  deleteAiPlanThreadRequest,
  aiPlanThreadSchema,
  aiPlanThreadSummarySchema,
  exerciseTaxonomySchema,
} from './workouts.schemas.js';

const tags = ['Workouts'];

export function createWorkoutMemberRoutes(basePath: string, controller: WorkoutMemberController): RouteGroup {
  return {
    basePath,
    routes: [
      // 1. List Exercises
      defineRoute({
        method: 'get',
        path: '/exercises',
        summary: 'List exercises catalog',
        description: 'Browse and search system and custom exercises with muscle and equipment filters.',
        tags,
        access: { kind: 'authenticated' },
        request: listExercisesRequest,
        response: {
          status: 200,
          description: 'Exercises catalog',
          message: 'Exercises retrieved successfully',
          schema: z.array(exerciseViewSchema),
          paginated: true,
        },
        handler: controller.listExercises,
      }),

      // 1b. Exercise taxonomy (registered before /exercises/:id so "taxonomy" is never taken for an id)
      defineRoute({
        method: 'get',
        path: '/exercises/taxonomy',
        summary: 'List exercise filter taxonomy',
        description:
          'Active muscle groups and equipment, in display order, with how many library exercises use each. Use a ' +
          "term's slug as the muscle or equipment filter of GET /exercises (muscleRole=primary|secondary narrows " +
          'the muscle filter).',
        tags,
        access: { kind: 'authenticated' },
        response: {
          status: 200,
          description: 'Exercise taxonomy',
          message: 'Exercise taxonomy retrieved successfully',
          schema: exerciseTaxonomySchema,
        },
        handler: controller.getExerciseTaxonomy,
      }),

      // 2. Get Exercise Detail
      defineRoute({
        method: 'get',
        path: '/exercises/:id',
        summary: 'Get exercise details',
        description: 'Retrieve detailed exercise cues, instructions, and muscle mappings.',
        tags,
        access: { kind: 'authenticated' },
        request: getExerciseRequest,
        response: {
          status: 200,
          description: 'Exercise detail',
          message: 'Exercise retrieved successfully',
          schema: exerciseViewSchema,
        },
        errorStatuses: [404],
        handler: controller.getExercise,
      }),

      // 3. List Workout Plans
      defineRoute({
        method: 'get',
        path: '/plans',
        summary: 'List workout plans',
        description: 'Returns personal workout routines and system-curated starter templates.',
        tags,
        access: { kind: 'authenticated' },
        request: listWorkoutPlansRequest,
        response: {
          status: 200,
          description: 'Workout plans list',
          message: 'Workout plans retrieved successfully',
          schema: z.array(workoutPlanSummarySchema),
          paginated: true,
        },
        handler: controller.listWorkoutPlans,
      }),

      // 4. Create Workout Plan
      defineRoute({
        method: 'post',
        path: '/plans',
        summary: 'Create custom workout plan',
        description: 'Create a custom workout routine with ordered exercises, target sets, and rep ranges.',
        tags,
        access: { kind: 'authenticated' },
        request: createWorkoutPlanRequest,
        response: {
          status: 201,
          description: 'Created workout plan',
          message: 'Workout plan created successfully',
          schema: workoutPlanDetailSchema,
        },
        errorStatuses: [400],
        handler: controller.createWorkoutPlan,
      }),

      // 4.5. Generate AI Workout Plan Preview
      defineRoute({
        method: 'post',
        path: '/plans/ai/generate',
        summary: 'Generate personalized AI workout plan preview',
        description:
          'Generate an evidence-based personalized workout plan grounded in available equipment and catalog exercises.',
        tags,
        access: { kind: 'authenticated' },
        request: generateAiWorkoutPlanRequest,
        response: {
          status: 200,
          description: 'Generated AI workout plan preview',
          message: 'AI workout plan preview generated successfully',
          schema: aiWorkoutPlanResponseSchema,
        },
        errorStatuses: [400],
        handler: controller.generateAiPlanPreview,
      }),

      // 4.6. Adapt AI Workout Plan
      defineRoute({
        method: 'post',
        path: '/plans/ai/adapt',
        summary: 'Adapt existing AI workout plan',
        description:
          'Dynamically adapt an active workout plan based on missed sessions, reduced duration, or recovery feedback.',
        tags,
        access: { kind: 'authenticated' },
        request: adaptAiWorkoutPlanRequest,
        response: {
          status: 200,
          description: 'Adapted AI workout plan',
          message: 'AI workout plan adapted successfully',
          schema: aiWorkoutPlanResponseSchema,
        },
        errorStatuses: [400],
        handler: controller.adaptAiPlan,
      }),

      // 4.7. Durable AI plan drafts with member review (AI Engineering Phase 05)
      defineRoute({
        method: 'post',
        path: '/plans/ai/threads',
        summary: 'Start an AI workout plan draft for review',
        description:
          'Drafts a personalized plan and saves it, paused, for the member to approve, reject or revise. ' +
          'Uses one workout_generator quota unit. 409 AI_PLAN_THREAD_LIMIT_REACHED when too many drafts are open; ' +
          '503 when drafts are unavailable.',
        tags,
        access: { kind: 'authenticated' },
        request: startAiPlanThreadRequest,
        response: {
          status: 201,
          description: 'Draft awaiting review',
          message: 'AI workout plan draft ready for review',
          schema: aiPlanThreadSchema,
        },
        errorStatuses: [400, 409, 429, 503, 504],
        handler: controller.startAiPlanThread,
      }),

      defineRoute({
        method: 'get',
        path: '/plans/ai/threads',
        summary: "List the member's AI workout plan drafts",
        description: 'Newest first, without plans. Expired drafts are not listed.',
        tags,
        access: { kind: 'authenticated' },
        request: listAiPlanThreadsRequest,
        response: {
          status: 200,
          description: 'Drafts',
          message: 'AI workout plan drafts retrieved successfully',
          schema: z.array(aiPlanThreadSummarySchema),
        },
        errorStatuses: [400, 503],
        handler: controller.listAiPlanThreads,
      }),

      defineRoute({
        method: 'get',
        path: '/plans/ai/threads/:threadId',
        summary: 'Get an AI workout plan draft',
        description: 'The current draft, its safety validation, its version and the decisions allowed now.',
        tags,
        access: { kind: 'authenticated' },
        request: getAiPlanThreadRequest,
        response: {
          status: 200,
          description: 'Draft',
          message: 'AI workout plan draft retrieved successfully',
          schema: aiPlanThreadSchema,
        },
        errorStatuses: [400, 404, 503],
        handler: controller.getAiPlanThread,
      }),

      defineRoute({
        method: 'post',
        path: '/plans/ai/threads/:threadId/review',
        summary: 'Approve, reject or revise an AI workout plan draft',
        description:
          'Send the version you were shown. approve/reject never call the model; revise (with feedback) drafts again ' +
          'and uses one workout_generator quota unit. 409 VERSION_CONFLICT for a stale version, ' +
          'AI_PLAN_NOT_APPROVABLE for a draft that failed the safety checks, AI_PLAN_REVISION_LIMIT_REACHED, ' +
          'AI_PLAN_THREAD_BUSY or INVALID_STATE_TRANSITION.',
        tags,
        access: { kind: 'authenticated' },
        request: reviewAiPlanThreadRequest,
        response: {
          status: 200,
          description: 'Draft after the decision',
          message: 'AI workout plan draft reviewed successfully',
          schema: aiPlanThreadSchema,
        },
        errorStatuses: [400, 404, 409, 429, 503, 504],
        handler: controller.reviewAiPlanThread,
      }),

      defineRoute({
        method: 'post',
        path: '/plans/ai/threads/:threadId/recover',
        summary: 'Recover a failed AI workout plan draft',
        description:
          'Continues a failed or interrupted draft from its last saved step (finished steps are not repeated). ' +
          'Uses one workout_generator quota unit.',
        tags,
        access: { kind: 'authenticated' },
        request: recoverAiPlanThreadRequest,
        response: {
          status: 200,
          description: 'Recovered draft',
          message: 'AI workout plan draft recovered successfully',
          schema: aiPlanThreadSchema,
        },
        errorStatuses: [400, 404, 409, 429, 503, 504],
        handler: controller.recoverAiPlanThread,
      }),

      defineRoute({
        method: 'delete',
        path: '/plans/ai/threads/:threadId',
        summary: 'Delete an AI workout plan draft',
        description: 'Erases the draft and every saved step of it. Refused (409) while a step is running.',
        tags,
        access: { kind: 'authenticated' },
        request: deleteAiPlanThreadRequest,
        response: {
          status: 204,
          description: 'Draft deleted',
          message: 'AI workout plan draft deleted',
          schema: z.object({ success: z.boolean() }),
        },
        errorStatuses: [400, 404, 409, 503],
        handler: controller.deleteAiPlanThread,
      }),

      // 5. Get Workout Plan
      defineRoute({
        method: 'get',
        path: '/plans/:id',
        summary: 'Get workout plan details',
        description: 'Retrieve full routine structure including all ordered exercises.',
        tags,
        access: { kind: 'authenticated' },
        request: getWorkoutPlanRequest,
        response: {
          status: 200,
          description: 'Workout plan detail',
          message: 'Workout plan retrieved successfully',
          schema: workoutPlanDetailSchema,
        },
        errorStatuses: [403, 404],
        handler: controller.getWorkoutPlan,
      }),

      // 6. Update Workout Plan
      defineRoute({
        method: 'put',
        path: '/plans/:id',
        summary: 'Update custom workout plan',
        description: 'Update exercises, targets, or details of a user-owned workout plan.',
        tags,
        access: { kind: 'authenticated' },
        request: updateWorkoutPlanRequest,
        response: {
          status: 200,
          description: 'Updated workout plan',
          message: 'Workout plan updated successfully',
          schema: workoutPlanDetailSchema,
        },
        errorStatuses: [400, 403, 404],
        handler: controller.updateWorkoutPlan,
      }),

      // 7. Delete Workout Plan
      defineRoute({
        method: 'delete',
        path: '/plans/:id',
        summary: 'Delete custom workout plan',
        description: 'Soft-delete a user-owned workout routine.',
        tags,
        access: { kind: 'authenticated' },
        request: deleteWorkoutPlanRequest,
        response: {
          status: 204,
          description: 'Workout plan deleted',
          message: 'Workout plan deleted',
          schema: z.object({ success: z.boolean() }),
        },
        errorStatuses: [403, 404],
        handler: controller.deleteWorkoutPlan,
      }),

      // 8. Log / Save Workout Session
      defineRoute({
        method: 'post',
        path: '/sessions',
        summary: 'Save completed workout session',
        description: 'Atomically persists completed workout telemetry, evaluates PRs, and updates volume.',
        tags,
        access: { kind: 'authenticated' },
        request: saveWorkoutSessionRequest,
        response: {
          status: 201,
          description: 'Completed workout session summary',
          message: 'Workout session completed and saved successfully',
          schema: workoutSessionViewSchema,
        },
        errorStatuses: [400],
        handler: controller.saveWorkoutSession,
      }),

      // 9. List Workout Sessions
      defineRoute({
        method: 'get',
        path: '/sessions',
        summary: 'List user workout sessions',
        description: 'Chronological workout history with volume, duration, and exercise details.',
        tags,
        access: { kind: 'authenticated' },
        request: listWorkoutSessionsRequest,
        response: {
          status: 200,
          description: 'Workout sessions history',
          message: 'Workout sessions retrieved successfully',
          schema: z.array(workoutSessionViewSchema),
          paginated: true,
        },
        handler: controller.listWorkoutSessions,
      }),

      // 10. Get Workout Session Detail
      defineRoute({
        method: 'get',
        path: '/sessions/:id',
        summary: 'Get workout session details',
        description: 'Set-by-set telemetry and performance metrics for a specific completed session.',
        tags,
        access: { kind: 'authenticated' },
        request: getWorkoutSessionRequest,
        response: {
          status: 200,
          description: 'Workout session detail',
          message: 'Workout session retrieved successfully',
          schema: workoutSessionViewSchema,
        },
        errorStatuses: [403, 404],
        handler: controller.getWorkoutSession,
      }),

      // 11. List Personal Records
      defineRoute({
        method: 'get',
        path: '/records',
        summary: 'List personal records',
        description: 'Current all-time best records or milestone progression history per exercise.',
        tags,
        access: { kind: 'authenticated' },
        request: listPersonalRecordsRequest,
        response: {
          status: 200,
          description: 'Personal records list',
          message: 'Personal records retrieved successfully',
          schema: z.array(personalRecordViewSchema),
        },
        handler: controller.listPersonalRecords,
      }),
    ],
  };
}
