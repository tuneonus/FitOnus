import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AxiosRequestConfig } from 'axios';
import { saveWorkoutSessionRequest } from '../../backend/src/modules/workouts/interface/workouts.schemas';
import { apiClient } from '../src/services/api-client';
import { toSessionRequestBody, workoutApi } from '../src/features/workouts/api/workout-api';
import type { SaveWorkoutSessionInput } from '../src/features/workouts/types/workout';

const EXERCISE = '757db721-d309-4bf9-82d3-6a3a90927cf5';
const payload = (rpe: number | null | undefined): SaveWorkoutSessionInput => ({
  clientSessionId: 'd9e98b11-a696-48c1-a706-217bcff23390',
  workoutName: 'Push day',
  planId: null,
  startedAt: '2026-12-01T07:00:00.000Z',
  completedAt: '2026-12-01T07:30:00.000Z',
  durationSeconds: 1800,
  sets: [{ exerciseId: EXERCISE, setNumber: 1, weightKg: 40, reps: 8, isWarmup: false, rpe }],
});

describe('saving a completed workout session', () => {
  it('a set without RPE is accepted by the real backend schema (no rpe: null)', () => {
    const body = toSessionRequestBody(payload(null));
    assert.equal('rpe' in body.sets[0]!, false);
    assert.equal(saveWorkoutSessionRequest.body.safeParse(body).success, true);
  });

  it('keeps a valid RPE and drops values the backend would reject', () => {
    assert.equal(toSessionRequestBody(payload(8)).sets[0]!.rpe, 8);
    for (const bad of [0, 11, 7.5, undefined]) {
      const body = toSessionRequestBody(payload(bad));
      assert.equal('rpe' in body.sets[0]!, false, `rpe ${bad}`);
      assert.equal(saveWorkoutSessionRequest.body.safeParse(body).success, true, `rpe ${bad}`);
    }
  });

  describe('over HTTP', () => {
    const original = apiClient.defaults.adapter;
    let sent: unknown;
    beforeEach(() => {
      apiClient.defaults.adapter = (async (config: AxiosRequestConfig) => {
        sent = JSON.parse(String(config.data));
        return { data: { data: { id: 'saved' } }, status: 201, statusText: 'Created', headers: {}, config };
      }) as never;
    });
    afterEach(() => {
      apiClient.defaults.adapter = original;
    });

    it('sends a body the backend validates, including sessions queued offline with rpe: null', async () => {
      await workoutApi.saveWorkoutSession(payload(null));
      assert.equal(saveWorkoutSessionRequest.body.safeParse(sent).success, true);
    });
  });
});
