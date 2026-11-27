import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  json,
  pythonError,
  startFakePythonServer,
  type CapturedRequest,
  type FakeHandler,
  type FakePythonServer,
} from '../../helpers/fake-python-ai-server.js';
import { createTestContext, login, seedUser, type LoggedIn, type TestContext } from '../../helpers/test-app.js';

/**
 * Durable, human-reviewed AI plan drafts (AI Engineering Phase 05) over HTTP: real container, routes,
 * authentication, AI usage gate (quota in PostgreSQL) and the real Python AI client, talking to a fake of the Python
 * thread endpoints. The checkpointing itself (LangGraph + PostgreSQL) is tested in
 * ai-backend/tests/test_checkpoint_postgres_integration.py; here: what Node sends, what it charges and how it maps.
 */

const THREADS = '/api/v1/workouts/plans/ai/threads';
const PY = '/internal/v1/ai/workout-planner/threads';

interface FakeThread {
  thread_id: string;
  owner: string;
  status: string;
  version: number;
  revision_count: number;
  last_decision: string | null;
}

const PLAN = {
  plan_id: 'plan-1',
  title: '3-Day Strength',
  description: 'Draft',
  goal: 'strength',
  level: 'beginner',
  total_days_per_week: 3,
  environment: 'gym',
  schedule_days: [
    {
      session_id: 's1',
      day_name: 'Day 1',
      focus: 'Full body',
      estimated_duration_minutes: 45,
      difficulty: 'beginner',
      warmup: { exercises: [], duration_minutes: 5 },
      exercises: [
        {
          exercise_id: 'a1111111-1111-4111-8111-111111111101',
          name: 'Push-Up',
          target_muscle: 'chest',
          equipment: 'bodyweight',
          target_sets: 3,
          target_reps: '8-12',
          rest_seconds: 60,
          target_weight_kg: 0,
          intensity: 'Moderate',
          order_index: 0,
          alternatives: [],
        },
      ],
      cooldown: { exercises: [], duration_minutes: 5 },
    },
  ],
  recovery_days: ['Day 2'],
  rationale: ['Draft'],
  language: 'en',
};

const VALIDATION = {
  is_valid: true,
  errors: [],
  warnings: [],
  safety_score: 1,
  repaired: false,
  medical_red_flags: [],
};

/** The `sub` of the service token Node signed: the only member identity Python ever trusts. */
const claimsOf = (req: CapturedRequest): { sub: string; scope: string } => {
  const token = String(req.headers.authorization ?? '').replace('Bearer ', '');
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { sub: string; scope: string };
};
const subjectOf = (req: CapturedRequest): string => claimsOf(req).sub;

const summary = (t: FakeThread) => ({
  thread_id: t.thread_id,
  workflow: 'workout_plan',
  status: t.status,
  version: t.version,
  revision_count: t.revision_count,
  error_code: null,
  created_at: '2026-11-27T10:00:00+00:00',
  updated_at: '2026-11-27T10:00:01+00:00',
  expires_at: '2026-11-30T10:00:00+00:00',
});

const view = (t: FakeThread) => ({
  ...summary(t),
  max_revisions: 2,
  allowed_decisions: t.status === 'awaiting_review' ? ['approve', 'reject', 'revise'] : [],
  last_decision: t.last_decision,
  plan: PLAN,
  validation: VALIDATION,
  trace_id: 'trace-thread',
});

describe('AI workout plan drafts over HTTP', () => {
  let ctx: TestContext;
  let python: FakePythonServer;
  // A fresh member per test: the AI burst limiter is per member and action, and tests must not share a budget.
  let alice: LoggedIn;
  let aliceId: string;
  let bob: LoggedIn;
  const threads = new Map<string, FakeThread>();

  /** A small, honest stand-in for the Python thread endpoints (owner-scoped, versioned). */
  const pythonThreads: FakeHandler = (req, res) => {
    const body = req.body as Record<string, unknown>;
    const sub = subjectOf(req);
    const action = req.url?.split('/').pop();
    if (action === 'start') {
      const thread: FakeThread = {
        thread_id: randomUUID(),
        owner: sub,
        status: 'awaiting_review',
        version: 2,
        revision_count: 0,
        last_decision: null,
      };
      threads.set(thread.thread_id, thread);
      return json(res, 200, view(thread));
    }
    if (action === 'list') {
      const mine = [...threads.values()].filter((t) => t.owner === sub);
      return json(res, 200, { threads: mine.map(summary) });
    }
    const thread = threads.get(String(body.thread_id));
    if (!thread || thread.owner !== sub) {
      return json(res, 404, pythonError('THREAD_NOT_FOUND', 'Workflow thread not found.', { dispatched: false }));
    }
    if (action === 'get') return json(res, 200, view(thread));
    if (action === 'delete') {
      threads.delete(thread.thread_id);
      return json(res, 200, { deleted: true });
    }
    if (action === 'review') {
      if (body.expected_version !== thread.version) {
        return json(res, 409, pythonError('THREAD_VERSION_CONFLICT', 'stale', { dispatched: false, currentVersion: thread.version }));
      }
      const decision = String(body.decision);
      thread.version += 2;
      thread.last_decision = decision;
      if (decision === 'revise') thread.revision_count += 1;
      thread.status = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'awaiting_review';
      return json(res, 200, view(thread));
    }
    return json(res, 409, pythonError('THREAD_STATE_CONFLICT', 'This action is not allowed while the plan is awaiting_review.', { dispatched: false }));
  };

  const api = () => request(ctx.app);
  const calls = (action: string) => python.requests.filter((r) => r.url === `${PY}/${action}`);
  const usage = async () =>
    Number(
      (
        await ctx.db.pool.query<{ n: string }>(
          "SELECT COALESCE(SUM(request_count),0) AS n FROM user_ai_usage WHERE action_type = 'workout_generator'",
        )
      ).rows[0]!.n,
    );
  const startDraft = () =>
    api()
      .post(THREADS)
      .set(alice.auth)
      .send({ goal: 'strength', experienceLevel: 'beginner', availableEquipment: ['bodyweight'], physicalLimitations: ['mild knee pain'] });

  beforeAll(async () => {
    python = await startFakePythonServer(pythonThreads);
    ctx = await createTestContext({ AI_BACKEND_URL: python.url });
  }, 180_000);

  afterAll(async () => {
    await python?.close();
    await ctx?.close();
  });

  beforeEach(async () => {
    python.respond(pythonThreads);
    python.requests.length = 0;
    await ctx.db.pool.query('DELETE FROM user_ai_usage');
    const aliceUser = await seedUser(ctx.db.pool);
    aliceId = aliceUser.id;
    alice = await login(ctx.app, aliceUser);
    bob = await login(ctx.app, await seedUser(ctx.db.pool));
  });

  it('starts a draft for the signed-in member only, charging one workout_generator unit', async () => {
    const res = await startDraft();
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'awaiting_review',
      version: 2,
      revisionCount: 0,
      allowedDecisions: ['approve', 'reject', 'revise'],
      validation: { isValid: true, safetyScore: 1, medicalRedFlags: [] },
    });
    expect(res.body.data.plan.schedule_days).toHaveLength(1);
    const [sent] = calls('start');
    expect(subjectOf(sent!)).toBe(aliceId);
    expect(claimsOf(sent!).scope).toBe('ai:workout:plan');
    expect(sent!.body).toMatchObject({ user_id: aliceId, goal: 'strength', physical_limitations: ['mild knee pain'] });
    expect(await usage()).toBe(1);
  });

  it('lists and reads drafts, and approval or rejection never use quota', async () => {
    const started = (await startDraft()).body.data as { threadId: string; version: number };
    const listed = await api().get(THREADS).set(alice.auth);
    expect(listed.status).toBe(200);
    expect(listed.body.data.map((t: { threadId: string }) => t.threadId)).toContain(started.threadId);
    expect(listed.body.data[0]).not.toHaveProperty('plan');

    const read = await api().get(`${THREADS}/${started.threadId}`).set(alice.auth);
    expect(read.status).toBe(200);
    expect(read.body.data.threadId).toBe(started.threadId);

    const approved = await api()
      .post(`${THREADS}/${started.threadId}/review`)
      .set(alice.auth)
      .send({ expectedVersion: started.version, decision: 'approve', feedback: 'ignored' });
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ status: 'approved', lastDecision: 'approve', version: 4 });
    expect(calls('review')[0]!.body).toEqual({
      thread_id: started.threadId,
      expected_version: 2,
      decision: 'approve',
      feedback: null, // free text is only forwarded for a revision
    });
    expect(await usage()).toBe(1); // the start only
  });

  it('a revision is charged, needs feedback, and a stale version is a refunded 409', async () => {
    const started = (await startDraft()).body.data as { threadId: string };
    const url = `${THREADS}/${started.threadId}/review`;

    const missing = await api().post(url).set(alice.auth).send({ expectedVersion: 2, decision: 'revise' });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('VALIDATION_FAILED');
    expect(calls('review')).toHaveLength(0);

    const revised = await api()
      .post(url)
      .set(alice.auth)
      .send({ expectedVersion: 2, decision: 'revise', feedback: 'No jumping, please' });
    expect(revised.status).toBe(200);
    expect(revised.body.data).toMatchObject({ status: 'awaiting_review', revisionCount: 1, version: 4 });
    expect(calls('review')[0]!.body).toMatchObject({ feedback: 'No jumping, please' });
    expect(await usage()).toBe(2);

    const stale = await api()
      .post(url)
      .set(alice.auth)
      .send({ expectedVersion: 2, decision: 'revise', feedback: 'again' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    expect(await usage()).toBe(2); // Python reported dispatched=false: the unit was refunded
  });

  it("another member's draft does not exist for them, and Node never sends the owner's identity", async () => {
    const started = (await startDraft()).body.data as { threadId: string };
    const res = await api().get(`${THREADS}/${started.threadId}`).set(bob.auth);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('AI_PLAN_THREAD_NOT_FOUND');
    expect(subjectOf(calls('get')[0]!)).not.toBe(aliceId);
    const removed = await api().delete(`${THREADS}/${started.threadId}`).set(bob.auth);
    expect(removed.status).toBe(404);
  });

  it('refuses malformed ids and anonymous callers before reaching Python', async () => {
    expect((await api().get(`${THREADS}/not-a-uuid`).set(alice.auth)).status).toBe(400);
    expect((await api().get(THREADS)).status).toBe(401);
    expect((await api().post(THREADS).send({})).status).toBe(401);
    expect(python.requests).toHaveLength(0);
  });

  it('deletes a draft, passing the expected version through', async () => {
    const started = (await startDraft()).body.data as { threadId: string };
    const res = await api().delete(`${THREADS}/${started.threadId}?expectedVersion=2`).set(alice.auth);
    expect(res.status).toBe(204);
    expect(calls('delete')[0]!.body).toEqual({ thread_id: started.threadId, expected_version: 2 });
    expect((await api().get(`${THREADS}/${started.threadId}`).set(alice.auth)).status).toBe(404);
  });

  // [Python code, Python status, Node status, public code, dispatched]
  it.each([
    ['PLAN_NOT_APPROVABLE', 409, 409, 'AI_PLAN_NOT_APPROVABLE', false],
    ['REVISION_LIMIT_REACHED', 409, 409, 'AI_PLAN_REVISION_LIMIT_REACHED', false],
    ['THREAD_BUSY', 409, 409, 'AI_PLAN_THREAD_BUSY', false],
    ['THREAD_STATE_CONFLICT', 409, 409, 'INVALID_STATE_TRANSITION', false],
    ['THREAD_LIMIT_REACHED', 409, 409, 'AI_PLAN_THREAD_LIMIT_REACHED', false],
    ['THREAD_NOT_RECOVERABLE', 409, 409, 'AI_PLAN_THREAD_NOT_RECOVERABLE', false],
    ['THREAD_LEASE_LOST', 409, 409, 'VERSION_CONFLICT', false],
    ['CHECKPOINTER_UNAVAILABLE', 503, 503, 'SERVICE_UNAVAILABLE', false],
    ['WORKFLOW_RUN_FAILED', 503, 503, 'SERVICE_UNAVAILABLE', true],
    ['WORKFLOW_TIMEOUT', 504, 503, 'SERVICE_UNAVAILABLE', true], // AiTimeoutError, like every AI timeout
  ] as const)(
    'maps Python %s (%i) to %i %s and charges only what reached the model',
    async (code, pythonStatus, nodeStatus, publicCode, dispatched) => {
      python.respond((_req, res) => json(res, pythonStatus, pythonError(code, `python says ${code}`, { dispatched })));
      const res = await startDraft();
      expect(res.status).toBe(nodeStatus);
      expect(res.body.error.code).toBe(publicCode);
      expect(JSON.stringify(res.body)).not.toContain('python says'); // Python's wording never leaks for 5xx
      expect(await usage()).toBe(dispatched ? 1 : 0);
    },
  );

  it('recovering is charged like a draft and forwards the optional version', async () => {
    const started = (await startDraft()).body.data as { threadId: string };
    python.respond((_req, res) => json(res, 200, view({ ...threads.get(started.threadId)!, status: 'awaiting_review', version: 6 })));
    const res = await api().post(`${THREADS}/${started.threadId}/recover`).set(alice.auth).send({});
    expect(res.status).toBe(200);
    expect(calls('recover')[0]!.body).toEqual({ thread_id: started.threadId, expected_version: null });
    expect(await usage()).toBe(2);
  });
});
