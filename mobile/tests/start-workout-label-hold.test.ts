import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (relative: string) => readFileSync(path.join(__dirname, '..', 'src', relative), 'utf8');

describe('starting a workout does not flip the card to "Resume Workout" during the push', () => {
  for (const file of [
    'features/home/components/TodayWorkout.tsx',
    'features/workouts/components/TrainingPlanCard.tsx',
  ]) {
    it(`${path.basename(file)} shows the held status and holds it before starting the session`, () => {
      const source = read(file);
      assert.match(source, /useHoldWhileLeaving\(useWorkoutStore\(\(\w+\) => \w+\.todayStatus\)\)/);
      const hold = source.indexOf('holdStatus();');
      const start = source.indexOf('startSession();');
      assert.ok(hold > 0 && start > hold, 'holdStatus() must run before startSession()');
    });
  }

  it('the hold ends once the page has slid out of view, or when it is focused again', () => {
    const hook = read('app/navigation/useHoldWhileLeaving.ts');
    assert.match(hook, /addListener\('transitionEnd'/);
    assert.match(hook, /event\.data\?\.closing/);
    assert.match(hook, /if \(isFocused\) setHeld\(null\)/);
  });
});
