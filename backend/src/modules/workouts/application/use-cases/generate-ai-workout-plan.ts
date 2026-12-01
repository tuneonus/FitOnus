import type { AiUsageGate } from '../../../../shared/ai/ai-usage.js';
import { loadAiExerciseCatalog } from '../ai-exercise-catalog.js';
import type {
  AiWorkoutPlanResult,
  GenerateAiWorkoutPlanInput,
  IAiWorkoutPlanner,
  IExerciseRepository,
} from '../ports.js';

export class GenerateAiWorkoutPlanUseCase {
  constructor(
    private readonly planner: IAiWorkoutPlanner,
    private readonly exercises: IExerciseRepository,
    private readonly aiUsageGate?: AiUsageGate,
  ) {}

  async execute(input: GenerateAiWorkoutPlanInput): Promise<AiWorkoutPlanResult> {
    // Loaded before the gate: a database failure here must not spend the member's allowance.
    const request = { ...input, exerciseCatalog: await loadAiExerciseCatalog(this.exercises) };
    if (this.aiUsageGate) {
      return this.aiUsageGate.run({ userId: input.userId, action: 'workout_generator' }, () =>
        this.planner.generatePlan(request),
      );
    }
    return this.planner.generatePlan(request);
  }
}
