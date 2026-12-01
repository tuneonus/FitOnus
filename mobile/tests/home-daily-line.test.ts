import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { homeDailyLine, workoutStreakDays } from '../src/features/home/utils/daily-line';

describe('homeDailyLine', () => {
  it('follows today’s training state', () => {
    assert.deepEqual(homeDailyLine({ status: 'completed', hasPlan: true }), {
      kind: 'done',
      text: 'Workout done today. Nice work!',
    });
    assert.deepEqual(homeDailyLine({ status: 'inProgress', hasPlan: true }), {
      kind: 'active',
      text: 'Workout underway. Finish strong!',
    });
    assert.deepEqual(homeDailyLine({ status: 'notStarted', hasPlan: true }), {
      kind: 'ready',
      text: 'Today’s session is ready. Let’s go!',
    });
    assert.deepEqual(homeDailyLine({ status: 'notStarted', hasPlan: false }), {
      kind: 'empty',
      text: 'No plan yet. Build today’s session.',
    });
  });
});

describe('workoutStreakDays', () => {
  const now = new Date(2026, 10, 30, 18, 0);
  const at = (day: number, hour = 9) => new Date(2026, 10, day, hour).toISOString();

  it('counts consecutive days ending today, once per day', () => {
    assert.equal(workoutStreakDays([at(30), at(30, 7), at(29), at(28), at(26)], now), 3);
  });

  it('keeps a streak that ended yesterday alive until today is over', () => {
    assert.equal(workoutStreakDays([at(29), at(28)], now), 2);
  });

  it('is zero once a full day is missed', () => {
    assert.equal(workoutStreakDays([at(28), at(27)], now), 0);
  });

  it('crosses month boundaries and ignores missing or invalid times', () => {
    const times = [at(1), new Date(2026, 9, 31, 9).toISOString(), undefined, 'not a date'];
    assert.equal(workoutStreakDays(times, new Date(2026, 10, 1, 20)), 2);
  });

  it('is zero with no history', () => {
    assert.equal(workoutStreakDays([], now), 0);
  });
});
