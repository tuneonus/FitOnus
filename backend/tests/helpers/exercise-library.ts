import { vi, type Mock } from 'vitest';
import type { Exercise } from '../../src/modules/workouts/domain/exercise.js';
import type { IExerciseRepository } from '../../src/modules/workouts/application/ports.js';

/** A live exercise as the AI planner's catalog loader reads it. */
export function libraryExercise(overrides: Partial<Exercise> = {}): Exercise {
  return {
    id: '757db721-d309-4bf9-82d3-6a3a90927cf5',
    name: 'Goblet Squat',
    primaryMuscles: ['Legs'],
    secondaryMuscles: ['Glutes'],
    equipment: 'Dumbbell',
    category: 'strength',
    difficulty: 'beginner',
    isCompound: true,
    ...overrides,
  } as Exercise;
}

/** Only `list` is used by the AI planner use cases; it returns `exercises` (default: one exercise). */
export function fakeExerciseLibrary(
  exercises: Exercise[] = [libraryExercise()],
): IExerciseRepository & { list: Mock } {
  return {
    list: vi.fn().mockResolvedValue({ exercises, total: exercises.length }),
  } as unknown as IExerciseRepository & { list: Mock };
}
