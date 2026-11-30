import { apiClient } from '@/lib/api-client';
import type { ApiResponse } from '@/types';
import type {
  Exercise,
  ExerciseListQuery,
  CreateExerciseInput,
  UpdateExerciseInput,
  WorkoutTemplate,
  TemplateListQuery,
  CreateTemplateInput,
  UpdateTemplateInput,
  WorkoutStats,
  UploadedExerciseImage,
  UploadedTemplateCover,
  ExerciseTaxonomy,
  TaxonomyKind,
  TaxonomyTerm,
} from './types';

export const workoutsApi = {
  // Exercises
  async listExercises(
    params: ExerciseListQuery = {}
  ): Promise<{ exercises: Exercise[]; meta: ApiResponse<unknown>['meta'] }> {
    const searchParams = new URLSearchParams();
    if (params.page) searchParams.set('page', params.page.toString());
    if (params.limit) searchParams.set('limit', params.limit.toString());
    if (params.search) searchParams.set('search', params.search);
    if (params.muscle) searchParams.set('muscle', params.muscle);
    if (params.muscle && params.muscleRole) searchParams.set('muscleRole', params.muscleRole);
    if (params.category) searchParams.set('category', params.category);
    if (params.equipment) searchParams.set('equipment', params.equipment);
    if (params.difficulty) searchParams.set('difficulty', params.difficulty);

    const query = searchParams.toString() ? `?${searchParams.toString()}` : '';
    const res = await apiClient<Exercise[]>(`/workouts/exercises${query}`, {
      method: 'GET',
    });

    return {
      exercises: res.data,
      meta: res.meta,
    };
  },

  async createExercise(data: CreateExerciseInput): Promise<Exercise> {
    const res = await apiClient<Exercise>('/workouts/exercises', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },

  async updateExercise(id: string, data: UpdateExerciseInput): Promise<Exercise> {
    const res = await apiClient<Exercise>(`/workouts/exercises/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return res.data;
  },

  /**
   * Uploads one picture for an exercise. The body is the raw file with a Content-Type (not JSON or multipart), which is
   * what the endpoint expects; the type defaults to the file's own and the form passes the resolved one because a
   * browser reports no type at all for a HEIC photo. The backend converts and stores it and answers with a key to save
   * on the exercise: uploading attaches nothing by itself. Storage credentials never come near the browser.
   */
  async uploadExerciseImage(file: Blob, contentType: string = file.type): Promise<UploadedExerciseImage> {
    const res = await apiClient<UploadedExerciseImage>('/workouts/exercises/images', {
      method: 'POST',
      body: file,
      headers: { 'Content-Type': contentType },
    });
    return res.data;
  },

  // Exercise taxonomy (muscle groups and equipment)
  async getTaxonomy(): Promise<ExerciseTaxonomy> {
    const res = await apiClient<ExerciseTaxonomy>('/workouts/taxonomy', { method: 'GET' });
    return res.data;
  },

  async createTaxonomyTerm(kind: TaxonomyKind, data: { name: string; sortOrder?: number }): Promise<TaxonomyTerm> {
    const res = await apiClient<TaxonomyTerm>(`/workouts/taxonomy/${kind}`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },

  async updateTaxonomyTerm(
    kind: TaxonomyKind,
    id: string,
    data: { name?: string; sortOrder?: number; isActive?: boolean }
  ): Promise<TaxonomyTerm> {
    const res = await apiClient<TaxonomyTerm>(`/workouts/taxonomy/${kind}/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return res.data;
  },

  async deleteTaxonomyTerm(kind: TaxonomyKind, id: string): Promise<void> {
    await apiClient(`/workouts/taxonomy/${kind}/${id}`, { method: 'DELETE' });
  },

  async deleteExercise(id: string): Promise<void> {
    await apiClient(`/workouts/exercises/${id}`, {
      method: 'DELETE',
    });
  },

  // Templates
  async listTemplates(
    params: TemplateListQuery = {}
  ): Promise<{ templates: WorkoutTemplate[]; meta: ApiResponse<unknown>['meta'] }> {
    const searchParams = new URLSearchParams();
    if (params.page) searchParams.set('page', params.page.toString());
    if (params.limit) searchParams.set('limit', params.limit.toString());

    const query = searchParams.toString() ? `?${searchParams.toString()}` : '';
    const res = await apiClient<WorkoutTemplate[]>(`/workouts/templates${query}`, {
      method: 'GET',
    });

    return {
      templates: res.data,
      meta: res.meta,
    };
  },

  /**
   * Uploads one cover picture for a workout template. Same contract as `uploadExerciseImage`: the body is the raw file
   * with a Content-Type (not JSON or multipart), the backend converts and stores it and answers with a key to save as
   * the template's `coverImageKey`. Uploading attaches nothing by itself.
   */
  async uploadTemplateCover(file: Blob, contentType: string = file.type): Promise<UploadedTemplateCover> {
    const res = await apiClient<UploadedTemplateCover>('/workouts/templates/images', {
      method: 'POST',
      body: file,
      headers: { 'Content-Type': contentType },
    });
    return res.data;
  },

  async createTemplate(data: CreateTemplateInput): Promise<WorkoutTemplate> {
    const res = await apiClient<WorkoutTemplate>('/workouts/templates', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    return res.data;
  },

  async updateTemplate(id: string, data: UpdateTemplateInput): Promise<WorkoutTemplate> {
    const res = await apiClient<WorkoutTemplate>(`/workouts/templates/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return res.data;
  },

  async deleteTemplate(id: string): Promise<void> {
    await apiClient(`/workouts/templates/${id}`, {
      method: 'DELETE',
    });
  },

  // Analytics Stats
  async getWorkoutStats(): Promise<WorkoutStats> {
    const res = await apiClient<WorkoutStats>('/workouts/stats', {
      method: 'GET',
    });
    return res.data;
  },
};

