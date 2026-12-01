import { describe, expect, it, vi } from 'vitest';
import type { AiUsageGate, AiUsageRequest } from '../../../src/shared/ai/ai-usage.js';
import { PythonAiError, type PythonAiClient } from '../../../src/shared/ai/python-ai-client.js';
import type { AiPlanThread, IAiWorkoutPlanThreads } from '../../../src/modules/workouts/application/ports.js';
import { ManageAiWorkoutPlanThreadsUseCase } from '../../../src/modules/workouts/application/use-cases/manage-ai-workout-plan-threads.js';
import { PythonWorkoutPlanThreads } from '../../../src/modules/workouts/infrastructure/python-workout-plan-threads.js';
import { fakeExerciseLibrary } from '../../helpers/exercise-library.js';

/** Durable AI plan drafts (Phase 05): which steps are charged, and the Python contract. HTTP: ai-plan-threads.http.test.ts */

const USER = '11111111-1111-4111-8111-111111111111';
const THREAD = '22222222-2222-4222-8222-222222222222';

const thread = { threadId: THREAD, status: 'awaiting_review', version: 2 } as AiPlanThread;

function fakes() {
  const threads: IAiWorkoutPlanThreads = {
    start: vi.fn().mockResolvedValue(thread),
    get: vi.fn().mockResolvedValue(thread),
    list: vi.fn().mockResolvedValue([]),
    review: vi.fn().mockResolvedValue(thread),
    recover: vi.fn().mockResolvedValue(thread),
    delete: vi.fn().mockResolvedValue(undefined),
  };
  const charged: AiUsageRequest[] = [];
  const gate = {
    run: <T>(request: AiUsageRequest, work: () => Promise<T>): Promise<T> => {
      charged.push(request);
      return work();
    },
    assertEnabled: vi.fn(),
  } as unknown as AiUsageGate;
  return { threads, gate, charged, useCase: new ManageAiWorkoutPlanThreadsUseCase(threads, fakeExerciseLibrary(), gate) };
}

describe('ManageAiWorkoutPlanThreadsUseCase', () => {
  it('starts a draft with the live exercise library, so its plan references real exercises', async () => {
    const { useCase, threads } = fakes();
    await useCase.start({
      userId: USER,
      goal: 'strength',
      experienceLevel: 'beginner',
      availableEquipment: ['bodyweight'],
      daysPerWeek: 3,
      sessionDurationMinutes: 45,
    });
    expect(threads.start).toHaveBeenCalledWith(
      expect.objectContaining({ exerciseCatalog: [expect.objectContaining({ name: 'Goblet Squat' })] }),
    );
  });

  it('charges workout_generator only for the steps that can call the model', async () => {
    const { useCase, charged } = fakes();
    const input = {
      userId: USER,
      goal: 'strength',
      experienceLevel: 'beginner',
      availableEquipment: ['bodyweight'],
      daysPerWeek: 3,
      sessionDurationMinutes: 45,
    };
    await useCase.start(input);
    await useCase.review({ userId: USER, threadId: THREAD, expectedVersion: 2, decision: 'revise', feedback: 'x' });
    await useCase.recover(USER, THREAD);
    expect(charged).toEqual([
      { userId: USER, action: 'workout_generator' },
      { userId: USER, action: 'workout_generator' },
      { userId: USER, action: 'workout_generator' },
    ]);

    charged.length = 0;
    await useCase.get(USER, THREAD);
    await useCase.list(USER, 20);
    await useCase.review({ userId: USER, threadId: THREAD, expectedVersion: 2, decision: 'approve' });
    await useCase.review({ userId: USER, threadId: THREAD, expectedVersion: 4, decision: 'reject' });
    await useCase.delete(USER, THREAD, 6);
    expect(charged).toEqual([]); // reading, deciding and erasing never need quota or the feature flag
  });
});

describe('PythonWorkoutPlanThreads', () => {
  const okThread = {
    thread_id: THREAD,
    workflow: 'workout_plan',
    status: 'awaiting_review',
    version: 2,
    revision_count: 0,
    error_code: null,
    created_at: '2026-11-27T10:00:00+00:00',
    updated_at: '2026-11-27T10:00:00+00:00',
    expires_at: '2026-11-30T10:00:00+00:00',
    max_revisions: 2,
    allowed_decisions: ['reject', 'revise'],
    last_decision: null,
    plan: null,
    validation: {
      is_valid: false,
      errors: ['Medical red flag'],
      warnings: [],
      safety_score: 0,
      repaired: false,
      medical_red_flags: ['chest pain'],
    },
    trace_id: 'trace-1',
  };

  it('sends the member only as the signed subject and maps the reply to camelCase', async () => {
    const postJson = vi.fn().mockResolvedValue(okThread);
    const adapter = new PythonWorkoutPlanThreads({ client: { postJson } as unknown as PythonAiClient });
    const result = await adapter.get(USER, THREAD);
    expect(postJson).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/internal/v1/ai/workout-planner/threads/get',
        scope: 'ai:workout:plan',
        userId: USER,
        body: { thread_id: THREAD },
        timeoutMs: 25_000,
      }),
    );
    expect(result).toMatchObject({
      threadId: THREAD,
      status: 'awaiting_review',
      allowedDecisions: ['reject', 'revise'],
      validation: { isValid: false, safetyScore: 0, medicalRedFlags: ['chest pain'] },
      plan: null,
    });
  });

  it('starts a draft with the admin-configured workout_generator models (and none without a resolver)', async () => {
    const input = {
      userId: USER,
      goal: 'strength',
      experienceLevel: 'beginner',
      availableEquipment: ['bodyweight'],
      daysPerWeek: 2,
      sessionDurationMinutes: 40,
    } as Parameters<PythonWorkoutPlanThreads['start']>[0];

    const postJson = vi.fn().mockResolvedValue(okThread);
    const resolveModels = vi.fn().mockResolvedValue({ primary: 'admin-workout-model', fallback: null });
    await new PythonWorkoutPlanThreads({ client: { postJson } as unknown as PythonAiClient, resolveModels }).start(
      input,
    );
    expect(postJson.mock.calls[0]![0].body.model).toEqual({ primary: 'admin-workout-model', fallback: null });

    const plainPost = vi.fn().mockResolvedValue(okThread);
    await new PythonWorkoutPlanThreads({ client: { postJson: plainPost } as unknown as PythonAiClient }).start(input);
    expect(plainPost.mock.calls[0]![0].body).not.toHaveProperty('model');
  });

  it('refuses a reply that breaks the contract instead of passing it on', async () => {
    const postJson = vi.fn().mockResolvedValue({ ...okThread, status: 'paused' });
    const adapter = new PythonWorkoutPlanThreads({ client: { postJson } as unknown as PythonAiClient });
    await expect(adapter.get(USER, THREAD)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it("never forwards Python's error text, and leaves unknown failures to the shared AI mapping", async () => {
    const postJson = vi
      .fn()
      .mockRejectedValueOnce(
        new PythonAiError('server_error', 'internal detail', { dispatched: false, status: 409, code: 'THREAD_BUSY' }),
      )
      .mockRejectedValueOnce(
        new PythonAiError('provider_rate_limited', 'slow down', {
          dispatched: true,
          status: 429,
          code: 'PROVIDER_RATE_LIMITED',
        }),
      );
    const adapter = new PythonWorkoutPlanThreads({ client: { postJson } as unknown as PythonAiClient });
    const busy = await adapter.get(USER, THREAD).catch((e: unknown) => e);
    expect(busy).toMatchObject({ code: 'AI_PLAN_THREAD_BUSY' });
    expect((busy as Error).message).not.toContain('internal detail');
    await expect(adapter.get(USER, THREAD)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });
});
