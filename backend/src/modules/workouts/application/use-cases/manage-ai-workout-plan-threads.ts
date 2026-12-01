import type { AiUsageGate } from '../../../../shared/ai/ai-usage.js';
import { loadAiExerciseCatalog } from '../ai-exercise-catalog.js';
import type {
  AiPlanThread,
  AiPlanThreadSummary,
  GenerateAiWorkoutPlanInput,
  IAiWorkoutPlanThreads,
  IExerciseRepository,
  ReviewAiPlanThreadInput,
} from '../ports.js';

/**
 * Durable, human-reviewed AI workout plan drafts (AI Engineering Phase 05).
 *
 * Quota: only the steps that can call the model (start, revise, recover) run through the existing
 * `workout_generator` gate (feature flag + daily quota, refunded when nothing reached the model). Reading, listing,
 * approving, rejecting and deleting never call the model, so they are never blocked by quota or by the feature flag:
 * a member can always see, finish or erase a draft they already have.
 */
export class ManageAiWorkoutPlanThreadsUseCase {
  constructor(
    private readonly threads: IAiWorkoutPlanThreads,
    private readonly exercises: IExerciseRepository,
    private readonly aiUsageGate?: AiUsageGate,
  ) {}

  /** The draft keeps this library in its checkpoint, so revisions and recovery plan from the same exercises. */
  async start(input: GenerateAiWorkoutPlanInput): Promise<AiPlanThread> {
    // Loaded before the gate: a database failure here must not spend the member's allowance.
    const request = { ...input, exerciseCatalog: await loadAiExerciseCatalog(this.exercises) };
    return this.gated(input.userId, () => this.threads.start(request));
  }

  get(userId: string, threadId: string): Promise<AiPlanThread> {
    return this.threads.get(userId, threadId);
  }

  list(userId: string, limit: number): Promise<AiPlanThreadSummary[]> {
    return this.threads.list(userId, limit);
  }

  review(input: ReviewAiPlanThreadInput): Promise<AiPlanThread> {
    if (input.decision === 'revise') {
      return this.gated(input.userId, () => this.threads.review(input));
    }
    return this.threads.review(input);
  }

  recover(userId: string, threadId: string, expectedVersion?: number): Promise<AiPlanThread> {
    return this.gated(userId, () => this.threads.recover(userId, threadId, expectedVersion));
  }

  delete(userId: string, threadId: string, expectedVersion?: number): Promise<void> {
    return this.threads.delete(userId, threadId, expectedVersion);
  }

  private gated<T>(userId: string, work: () => Promise<T>): Promise<T> {
    return this.aiUsageGate ? this.aiUsageGate.run({ userId, action: 'workout_generator' }, work) : work();
  }
}
