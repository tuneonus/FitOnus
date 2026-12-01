import crypto from 'node:crypto';
import { z } from 'zod';
import { markAiRequestDispatched } from '../../../shared/ai/ai-usage.js';
import { AiTimeoutError } from '../../../shared/ai/ai-timeout.js';
import { PythonAiError, type PythonAiClient } from '../../../shared/ai/python-ai-client.js';
import { toPublicAiError } from '../../../shared/ai/python-ai-errors.js';
import { AppError, conflict, notFound } from '../../../shared/errors/app-error.js';
import { currentCorrelationId } from '../../../shared/logging/request-correlation.js';
import type {
  AiPlanThread,
  AiPlanThreadSummary,
  GenerateAiWorkoutPlanInput,
  IAiWorkoutPlanThreads,
  ReviewAiPlanThreadInput,
} from '../application/ports.js';
import {
  WORKOUT_PLANNER_SCOPE,
  planValidationResultSchema,
  toPlanValidation,
  toPythonExerciseCatalog,
  weeklyWorkoutScheduleSchema,
} from './python-workout-planner-service.js';

/**
 * Durable, human-reviewed AI plan drafts (AI Engineering Phase 05), served by the Python AI backend.
 *
 * Python owns the thread (LangGraph checkpoints + registry in the `ai_checkpoints` schema, migration 0035); this
 * adapter only calls it. The member is always the signed token's subject: no request field names a member. Thread
 * ids travel in the body because Python's per-feature logs and LangSmith root runs are keyed by exact paths.
 */
export const PLAN_THREADS_PATH = '/internal/v1/ai/workout-planner/threads';

const STATUSES = ['running', 'awaiting_review', 'approved', 'rejected', 'failed'] as const;
const DECISIONS = ['approve', 'reject', 'revise'] as const;

const summarySchema = z.object({
  thread_id: z.string().uuid(),
  workflow: z.literal('workout_plan'),
  status: z.enum(STATUSES),
  version: z.number().int().positive(),
  revision_count: z.number().int().nonnegative(),
  error_code: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  expires_at: z.string(),
});

const threadSchema = summarySchema.extend({
  max_revisions: z.number().int().nonnegative(),
  allowed_decisions: z.array(z.enum(DECISIONS)),
  last_decision: z.enum(DECISIONS).nullable(),
  plan: weeklyWorkoutScheduleSchema.nullable(),
  validation: planValidationResultSchema.nullable(),
  trace_id: z.string(),
});

const listSchema = z.object({ threads: z.array(summarySchema) });
const deleteSchema = z.object({ deleted: z.literal(true) });

const toSummary = (t: z.infer<typeof summarySchema>): AiPlanThreadSummary => ({
  threadId: t.thread_id,
  status: t.status,
  version: t.version,
  revisionCount: t.revision_count,
  errorCode: t.error_code,
  createdAt: t.created_at,
  updatedAt: t.updated_at,
  expiresAt: t.expires_at,
});

const toThread = (t: z.infer<typeof threadSchema>): AiPlanThread => ({
  ...toSummary(t),
  maxRevisions: t.max_revisions,
  allowedDecisions: t.allowed_decisions,
  lastDecision: t.last_decision,
  plan: t.plan,
  validation: t.validation ? toPlanValidation(t.validation) : null,
  traceId: t.trace_id,
});

/**
 * Python's thread error codes as the API's stable public codes and Node's own wording (Python's message text is never
 * forwarded). Anything not listed (provider failures, auth, contract errors) goes through the shared AI error mapping
 * like every other AI feature.
 */
function threadError(error: PythonAiError): AppError | null {
  switch (error.info.code) {
    case 'THREAD_NOT_FOUND':
      return notFound('AI_PLAN_THREAD_NOT_FOUND', 'Workout plan draft not found.');
    case 'THREAD_VERSION_CONFLICT':
    case 'THREAD_LEASE_LOST':
      return conflict('VERSION_CONFLICT', 'This plan changed since you loaded it. Reload it and try again.');
    case 'THREAD_STATE_CONFLICT':
      return conflict('INVALID_STATE_TRANSITION', 'This action is not possible for the plan in its current state.');
    case 'THREAD_BUSY':
      return conflict('AI_PLAN_THREAD_BUSY', 'This plan is being updated. Try again shortly.');
    case 'THREAD_LIMIT_REACHED':
      return conflict(
        'AI_PLAN_THREAD_LIMIT_REACHED',
        'Too many workout plan drafts are open. Approve, reject or delete one first.',
      );
    case 'THREAD_NOT_RECOVERABLE':
      return conflict('AI_PLAN_THREAD_NOT_RECOVERABLE', 'This draft cannot be recovered. Start a new plan.');
    case 'PLAN_NOT_APPROVABLE':
      return conflict(
        'AI_PLAN_NOT_APPROVABLE',
        'This draft did not pass the safety checks, so it cannot be approved. Reject it or ask for a revision.',
      );
    case 'REVISION_LIMIT_REACHED':
      return conflict('AI_PLAN_REVISION_LIMIT_REACHED', 'This draft cannot be revised again. Approve or reject it.');
    case 'WORKFLOW_TIMEOUT':
      return new AiTimeoutError();
    case 'WORKFLOW_RUN_FAILED':
      return new AppError(
        'unavailable',
        'SERVICE_UNAVAILABLE',
        'Drafting the plan failed. It was saved; try recovering it shortly.',
      );
    case 'CHECKPOINTER_UNAVAILABLE':
      return new AppError('unavailable', 'SERVICE_UNAVAILABLE', 'Workout plan drafts are unavailable right now.');
    default:
      return null;
  }
}

export interface PythonWorkoutPlanThreadsDeps {
  client: PythonAiClient;
  timeoutMs?: number;
  /** Admin-configured `workout_generator` models; Python applies the fallback itself. Omitted: Python's default. */
  resolveModels?: () => Promise<{ primary: string; fallback: string | null }>;
}

export class PythonWorkoutPlanThreads implements IAiWorkoutPlanThreads {
  private readonly timeoutMs: number;

  constructor(private readonly deps: PythonWorkoutPlanThreadsDeps) {
    // Python stops a run at 22 s (AI_CHECKPOINT_RUN_TIMEOUT_S), before this deadline, so it can still save the
    // thread and answer. If this side gives up first anyway, the draft is saved and a GET shows where it stopped.
    this.timeoutMs = Math.min(deps.timeoutMs ?? 25_000, 28_000);
  }

  async start(input: GenerateAiWorkoutPlanInput): Promise<AiPlanThread> {
    const model = this.deps.resolveModels ? await this.deps.resolveModels() : undefined;
    return this.call('start', input.userId, threadSchema, {
      user_id: input.userId,
      goal: input.goal,
      experience_level: input.experienceLevel,
      available_equipment: input.availableEquipment,
      days_per_week: input.daysPerWeek,
      session_duration_minutes: input.sessionDurationMinutes,
      environment: input.environment ?? 'gym',
      physical_limitations: input.physicalLimitations ?? [],
      target_muscles: input.targetMuscles ?? [],
      preferred_exercises: input.preferredExercises ?? [],
      excluded_exercises: input.excludedExercises ?? [],
      language: input.language ?? 'en',
      ...toPythonExerciseCatalog(input.exerciseCatalog),
      ...(model ? { model } : {}),
    }).then(toThread);
  }

  get(userId: string, threadId: string): Promise<AiPlanThread> {
    return this.call('get', userId, threadSchema, { thread_id: threadId }).then(toThread);
  }

  async list(userId: string, limit: number): Promise<AiPlanThreadSummary[]> {
    const parsed = await this.call('list', userId, listSchema, { limit });
    return parsed.threads.map(toSummary);
  }

  review(input: ReviewAiPlanThreadInput): Promise<AiPlanThread> {
    return this.call('review', input.userId, threadSchema, {
      thread_id: input.threadId,
      expected_version: input.expectedVersion,
      decision: input.decision,
      feedback: input.feedback ?? null,
    }).then(toThread);
  }

  recover(userId: string, threadId: string, expectedVersion?: number): Promise<AiPlanThread> {
    return this.call('recover', userId, threadSchema, {
      thread_id: threadId,
      expected_version: expectedVersion ?? null,
    }).then(toThread);
  }

  async delete(userId: string, threadId: string, expectedVersion?: number): Promise<void> {
    await this.call('delete', userId, deleteSchema, {
      thread_id: threadId,
      expected_version: expectedVersion ?? null,
    });
  }

  private async call<T>(action: string, userId: string, schema: z.ZodType<T>, body: unknown): Promise<T> {
    let raw: unknown;
    try {
      raw = await this.deps.client.postJson({
        path: `${PLAN_THREADS_PATH}/${action}`,
        scope: WORKOUT_PLANNER_SCOPE,
        userId,
        requestId: `wp-thread-${action}-${crypto.randomUUID().slice(0, 8)}`,
        correlationId: currentCorrelationId(),
        body,
        timeoutMs: this.timeoutMs,
      });
    } catch (err: unknown) {
      if (err instanceof PythonAiError) {
        // Python reports `dispatched=false` for every thread error that never reached the model, so the quota
        // gate refunds the unit; a failed run may have called the model and keeps it.
        if (err.dispatched) markAiRequestDispatched();
        throw threadError(err) ?? toPublicAiError(err, 'Workout plan drafts are unavailable right now.');
      }
      throw err;
    }
    markAiRequestDispatched();
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError('internal', 'INTERNAL_ERROR', 'Workout plan draft failed contract validation.', {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }
}
