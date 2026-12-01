import { AppError } from '../../../shared/errors/app-error.js';
import type { Exercise } from '../domain/exercise.js';
import type { AiExerciseCatalogItem, IExerciseRepository } from './ports.js';

/** Most exercises sent to the AI planner per request (Python's MAX_EXERCISE_CATALOG_ITEMS). */
export const MAX_AI_EXERCISE_CATALOG = 500;

export function toAiExerciseCatalogItem(exercise: Exercise): AiExerciseCatalogItem {
  return {
    id: exercise.id,
    name: exercise.name,
    primaryMuscles: exercise.primaryMuscles.map((m) => m.toLowerCase()),
    secondaryMuscles: exercise.secondaryMuscles.map((m) => m.toLowerCase()),
    equipment: exercise.equipment.toLowerCase(),
    difficulty: exercise.difficulty,
    category: exercise.category,
    isCompound: exercise.isCompound,
  };
}

/**
 * The live exercise library for the AI planner. Without it, Python plans from its built-in sample catalog, whose IDs
 * are not in the database, and saving the plan fails ("Exercise with id … does not exist").
 */
export async function loadAiExerciseCatalog(exercises: IExerciseRepository): Promise<AiExerciseCatalogItem[]> {
  const { exercises: live } = await exercises.list({ offset: 0, limit: MAX_AI_EXERCISE_CATALOG });
  if (live.length === 0) {
    throw new AppError(
      'unavailable',
      'AI_UNAVAILABLE',
      'The exercise library is empty, so a workout cannot be planned yet.',
    );
  }
  return live.map(toAiExerciseCatalogItem);
}
