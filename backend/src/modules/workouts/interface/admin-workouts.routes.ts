import type { RequestHandler } from 'express';
import { z } from 'zod';
import { defineRoute, type RouteGroup } from '../../../shared/http/route.js';
import type { WorkoutAdminController } from './admin-workouts.controller.js';
import {
  createAdminTemplateRequest,
  createExerciseAdminRequest,
  createTaxonomyTermRequest,
  deleteAdminTemplateRequest,
  deleteExerciseAdminRequest,
  deleteTaxonomyTermRequest,
  exerciseTaxonomySchema,
  exerciseViewSchema,
  taxonomyTermSchema,
  updateTaxonomyTermRequest,
  listAdminTemplatesRequest,
  listExercisesRequest,
  updateAdminTemplateRequest,
  updateExerciseAdminRequest,
  uploadedExerciseImageSchema,
  uploadedWorkoutCoverSchema,
  workoutPlanDetailSchema,
  workoutStatsSchema,
} from './workouts.schemas.js';

const tags = ['Admin Workouts'];

export interface WorkoutAdminRateLimiters {
  /** Image uploads (exercises, template covers): each decodes and re-encodes a picture and writes to the public bucket. */
  adminImageUploads: RequestHandler;
}

export function createWorkoutAdminRoutes(
  basePath: string,
  controller: WorkoutAdminController,
  limiters?: WorkoutAdminRateLimiters,
): RouteGroup {
  return {
    basePath,
    routes: [
      // 0. List System Exercises
      defineRoute({
        method: 'get',
        path: '/exercises',
        summary: 'Admin List Exercises',
        description: 'Browse global exercise library with search and filters.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: listExercisesRequest,
        response: {
          status: 200,
          description: 'Exercises list',
          message: 'Exercises retrieved successfully',
          schema: z.array(exerciseViewSchema),
          paginated: true,
        },
        errorStatuses: [401, 403],
        handler: controller.listExercises,
      }),

      // 0b. Upload an exercise picture
      defineRoute({
        method: 'post',
        path: '/exercises/images',
        summary: 'Admin Upload Exercise Image',
        description:
          'The request body is the raw image file, not JSON or multipart: send Content-Type image/jpeg, image/png, ' +
          'image/webp or image/heic. At most 10 MB, 8192 px on a side and 40 megapixels (HEIC: 16). The file content ' +
          'is inspected, so the declared type alone is not trusted. The image is converted to an optimized WebP (at ' +
          'most 1600 px on the long side) with all metadata (EXIF, GPS) removed and stored in the public media bucket ' +
          'under onusfit/exercises/ with a random name. Returns the imageKey to send when creating or updating an ' +
          'exercise, and its public imageUrl. Uploading attaches nothing by itself. Answers 503 when R2 is not ' +
          'configured. Only for admin-authored artwork: the bucket is public.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        middleware: limiters ? [limiters.adminImageUploads] : [],
        response: {
          status: 201,
          description: 'Stored image',
          message: 'Image uploaded',
          schema: uploadedExerciseImageSchema,
        },
        errorStatuses: [400, 401, 403, 413, 415, 422, 503],
        handler: controller.uploadImage,
      }),

      // 1. Create System Exercise
      defineRoute({
        method: 'post',
        path: '/exercises',
        summary: 'Admin Create Exercise',
        description: 'Add a new verified exercise to the global library with instructions and cues.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: createExerciseAdminRequest,
        response: {
          status: 201,
          description: 'Exercise created',
          message: 'Exercise created successfully',
          schema: exerciseViewSchema,
        },
        errorStatuses: [400, 401, 403, 422],
        handler: controller.createExercise,
      }),

      // 2. Update System Exercise
      defineRoute({
        method: 'put',
        path: '/exercises/:id',
        summary: 'Admin Update Exercise',
        description: 'Update metadata, instructions, or muscle targets of a global exercise.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: updateExerciseAdminRequest,
        response: {
          status: 200,
          description: 'Exercise updated',
          message: 'Exercise updated successfully',
          schema: exerciseViewSchema,
        },
        errorStatuses: [400, 401, 403, 404, 422],
        handler: controller.updateExercise,
      }),

      // 3. Delete System Exercise
      defineRoute({
        method: 'delete',
        path: '/exercises/:id',
        summary: 'Admin Delete Exercise',
        description: 'Soft-delete a global exercise from the library.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: deleteExerciseAdminRequest,
        response: {
          status: 204,
          description: 'Exercise deleted',
          message: 'Exercise deleted successfully',
          schema: z.object({ success: z.boolean() }),
        },
        errorStatuses: [401, 403, 404],
        handler: controller.deleteExercise,
      }),

      // 3b. Exercise taxonomy: muscle groups and equipment (kind = muscle-groups | equipment)
      defineRoute({
        method: 'get',
        path: '/taxonomy',
        summary: 'Admin List Exercise Taxonomy',
        description:
          'Every muscle group and equipment term, active and inactive, in display order, with the number of live ' +
          'exercises using each.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        response: {
          status: 200,
          description: 'Exercise taxonomy',
          message: 'Exercise taxonomy retrieved successfully',
          schema: exerciseTaxonomySchema,
        },
        errorStatuses: [401, 403],
        handler: controller.listTaxonomy,
      }),
      defineRoute({
        method: 'post',
        path: '/taxonomy/:kind',
        summary: 'Admin Create Taxonomy Term',
        description:
          'Add a muscle group or equipment term. Its slug is derived from the name and never changes. Names are ' +
          'unique ignoring case (409 TAXONOMY_TERM_EXISTS). Without sortOrder the term goes to the end.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: createTaxonomyTermRequest,
        response: {
          status: 201,
          description: 'Term created',
          message: 'Taxonomy term created successfully',
          schema: taxonomyTermSchema,
        },
        errorStatuses: [400, 401, 403, 409],
        handler: controller.createTaxonomyTerm,
      }),
      defineRoute({
        method: 'put',
        path: '/taxonomy/:kind/:id',
        summary: 'Admin Update Taxonomy Term',
        description:
          'Rename, reorder, activate or deactivate a term. A rename shows on every exercise that uses the term. An ' +
          'inactive term stays on its exercises but cannot be newly assigned and is hidden from member filters.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: updateTaxonomyTermRequest,
        response: {
          status: 200,
          description: 'Term updated',
          message: 'Taxonomy term updated successfully',
          schema: taxonomyTermSchema,
        },
        errorStatuses: [400, 401, 403, 404, 409],
        handler: controller.updateTaxonomyTerm,
      }),
      defineRoute({
        method: 'delete',
        path: '/taxonomy/:kind/:id',
        summary: 'Admin Delete Taxonomy Term',
        description:
          'Permanently remove a term that no exercise (including soft-deleted ones) uses. A term in use answers ' +
          '409 TAXONOMY_TERM_IN_USE: deactivate it instead.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: deleteTaxonomyTermRequest,
        response: {
          status: 204,
          description: 'Term deleted',
          message: 'Taxonomy term deleted successfully',
          schema: z.object({ success: z.boolean() }),
        },
        errorStatuses: [401, 403, 404, 409],
        handler: controller.deleteTaxonomyTerm,
      }),

      // 4. List System Templates
      defineRoute({
        method: 'get',
        path: '/templates',
        summary: 'Admin List Workout Templates',
        description: 'List system-curated starter workout routines.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: listAdminTemplatesRequest,
        response: {
          status: 200,
          description: 'Templates list',
          message: 'System workout templates retrieved successfully',
          schema: z.array(workoutPlanDetailSchema),
          paginated: true,
        },
        errorStatuses: [401, 403],
        handler: controller.listTemplates,
      }),

      // 4b. Upload a template cover picture
      defineRoute({
        method: 'post',
        path: '/templates/images',
        summary: 'Admin Upload Workout Template Cover',
        description:
          'The request body is the raw image file, not JSON or multipart: send Content-Type image/jpeg, image/png, ' +
          'image/webp or image/heic. At most 10 MB, 8192 px on a side and 40 megapixels (HEIC: 16). The file content ' +
          'is inspected, so the declared type alone is not trusted. The image is converted to an optimized WebP (at ' +
          'most 1600 px on the long side) with all metadata (EXIF, GPS) removed and stored in the public media bucket ' +
          'under onusfit/workouts/ with a random name. Returns the imageKey to send as coverImageKey when creating or ' +
          'updating a template, and its public imageUrl. Uploading attaches nothing by itself. Answers 503 when R2 ' +
          'is not configured. Only for admin-authored artwork: the bucket is public.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        middleware: limiters ? [limiters.adminImageUploads] : [],
        response: {
          status: 201,
          description: 'Stored image',
          message: 'Image uploaded',
          schema: uploadedWorkoutCoverSchema,
        },
        errorStatuses: [400, 401, 403, 413, 415, 422, 503],
        handler: controller.uploadTemplateCover,
      }),

      // 5. Create System Template
      defineRoute({
        method: 'post',
        path: '/templates',
        summary: 'Admin Create Workout Template',
        description:
          'Create a system-curated starter workout routine (is_template = true, user_id = null). An optional ' +
          'coverImageKey (from POST /templates/images) attaches a cover picture.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: createAdminTemplateRequest,
        response: {
          status: 201,
          description: 'Template created',
          message: 'System workout template created successfully',
          schema: workoutPlanDetailSchema,
        },
        errorStatuses: [400, 401, 403, 422, 503],
        handler: controller.createTemplate,
      }),

      // 6. Update System Template
      defineRoute({
        method: 'put',
        path: '/templates/:id',
        summary: 'Admin Update Workout Template',
        description:
          'Update exercises or configuration of a system template. coverImageKey: omitted = unchanged, null = ' +
          'remove the cover, a key from POST /templates/images = replace it (the old object stays in storage).',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: updateAdminTemplateRequest,
        response: {
          status: 200,
          description: 'Template updated',
          message: 'System workout template updated successfully',
          schema: workoutPlanDetailSchema,
        },
        errorStatuses: [400, 401, 403, 404, 422, 503],
        handler: controller.updateTemplate,
      }),

      // 7. Delete System Template
      defineRoute({
        method: 'delete',
        path: '/templates/:id',
        summary: 'Admin Delete Workout Template',
        description: 'Soft-delete a system-curated workout template.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        request: deleteAdminTemplateRequest,
        response: {
          status: 204,
          description: 'Template deleted',
          message: 'System template deleted successfully',
          schema: z.object({ success: z.boolean() }),
        },
        errorStatuses: [401, 403, 404],
        handler: controller.deleteTemplate,
      }),

      // 8. Workout Statistics
      defineRoute({
        method: 'get',
        path: '/stats',
        summary: 'Admin Workout Statistics',
        description: 'Aggregate platform workout metrics, volume lifted, and session counts.',
        tags,
        access: { kind: 'permission', permission: 'admin:access' },
        response: {
          status: 200,
          description: 'Workout platform statistics',
          message: 'Workout platform statistics retrieved successfully',
          schema: workoutStatsSchema,
        },
        errorStatuses: [401, 403],
        handler: controller.getStats,
      }),
    ],
  };
}
