import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  generateWorkoutPlan,
  WorkoutGenerationRefusedError,
} from '../src/features/workouts/services/workoutPlanGenerator';
import { workoutApi } from '../src/features/workouts/api/workout-api';
import { WorkoutService } from '../src/features/workouts/services/workout-service';
import {
  DATA_EXPORT_ENABLED,
  SLEEP_RECOVERY_ENABLED,
  WEARABLES_ENABLED,
  isRouteFeatureEnabled,
} from '../src/shared/constants/featureFlags';

const params = { goal: 'Strength', durationMin: 45, equipment: ['bodyweight'], level: 'Beginner' };

/** An Axios-shaped server refusal, as the API client rejects it. */
function serverError(status: number, code: string, message = 'refused') {
  return Object.assign(new Error(message), {
    response: { status, data: { error: { code, message } }, headers: {} },
  });
}

async function withAiFailure<T>(error: unknown, run: () => Promise<T>): Promise<{ result: T; catalogCalls: number }> {
  const originalGenerate = workoutApi.generateAiWorkoutPlan;
  const originalExercises = WorkoutService.getExercises;
  let catalogCalls = 0;
  workoutApi.generateAiWorkoutPlan = async () => {
    throw error;
  };
  WorkoutService.getExercises = async () => {
    catalogCalls += 1;
    return [{ id: 'ex-plank', name: 'Plank', equipment: 'bodyweight', muscle: 'core' }] as never;
  };
  try {
    return { result: await run(), catalogCalls };
  } finally {
    workoutApi.generateAiWorkoutPlan = originalGenerate;
    WorkoutService.getExercises = originalExercises;
  }
}

describe('UT03: workout generator surfaces server refusals instead of a silent catalog fallback', () => {
  for (const [status, code, pattern] of [
    [429, 'AI_QUOTA_EXCEEDED', /daily AI workout generation limit reached/i],
    [429, 'AI_ALLOWANCE_EXCEEDED', /AI allowance/i],
    [422, 'FEATURE_DISABLED', /AI Workout Generator is currently disabled/],
    [429, 'RATE_LIMITED', /too many requests/i],
  ] as const) {
    it(`${code} rejects with a member-facing message and never assembles a catalog plan`, async () => {
      const message = code === 'FEATURE_DISABLED' ? 'AI Workout Generator is currently disabled by system administrators.' : 'refused';
      const { result, catalogCalls } = await withAiFailure(serverError(status, code, message), async () => {
        try {
          await generateWorkoutPlan(params);
          return null;
        } catch (err) {
          return err;
        }
      });
      assert.ok(result instanceof WorkoutGenerationRefusedError, 'expected a WorkoutGenerationRefusedError');
      assert.equal(result.code, code);
      assert.match(result.message, pattern);
      assert.equal(catalogCalls, 0, 'the catalog fallback must not run');
    });
  }

  it('a provider outage still falls back to the catalog plan, marked as not AI-generated', async () => {
    const { result, catalogCalls } = await withAiFailure(serverError(503, 'AI_UNAVAILABLE'), () =>
      generateWorkoutPlan(params),
    );
    assert.equal(result.isAiGenerated, false);
    assert.equal(catalogCalls, 1);
  });
});

describe('UT03: unfinished features are hidden and unreachable', () => {
  it('keeps wearables, Health Connect, sleep/recovery and data export off', () => {
    assert.equal(WEARABLES_ENABLED, false);
    assert.equal(SLEEP_RECOVERY_ENABLED, false);
    assert.equal(DATA_EXPORT_ENABLED, false);
  });

  it('the navigation guard ignores the hidden routes and allows the rest', () => {
    for (const route of ['healthIntegration', 'appleWatch', 'wearOs', 'sleep', 'recovery']) {
      assert.equal(isRouteFeatureEnabled(route), false, route);
    }
    for (const route of ['home', 'weight', 'progress', 'privacy', 'workoutGenerator']) {
      assert.equal(isRouteFeatureEnabled(route), true, route);
    }
  });
});

describe('UT03: Android configuration', () => {
  const app = JSON.parse(readFileSync(join(__dirname, '..', 'app.json'), 'utf8')).expo;

  it('declares no foreground-service permission and blocks them from library manifests', () => {
    const requested: string[] = app.android.permissions;
    const blocked: string[] = app.android.blockedPermissions;
    for (const permission of ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MEDIA_PLAYBACK']) {
      assert.ok(!requested.includes(`android.permission.${permission}`), permission);
      assert.ok(blocked.includes(`android.permission.${permission}`), permission);
    }
  });

  it('turns off expo-audio background playback, whose plugin default re-adds those permissions', () => {
    const audio = app.plugins.find((p: unknown) => Array.isArray(p) && p[0] === 'expo-audio');
    assert.ok(audio, 'expo-audio must be configured with options');
    assert.equal(audio[1].enableBackgroundPlayback, false);
  });

  it('exports an app-wide ErrorBoundary from the root layout', () => {
    const layout = readFileSync(join(__dirname, '..', 'src', 'app', '_layout.tsx'), 'utf8');
    assert.match(layout, /export \{ AppErrorFallback as ErrorBoundary \}/);
  });
});
