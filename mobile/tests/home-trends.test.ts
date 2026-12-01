import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { weekTraining, weightTrend } from '../src/features/home/utils/home-trends';

describe('weekTraining', () => {
  // Wednesday 2 December 2026, evening.
  const now = new Date(2026, 11, 2, 20, 0);
  const at = (month: number, day: number, hour = 9) =>
    new Date(2026, month, day, hour).toISOString();

  it('lays out Monday to Sunday and marks today and the days still ahead', () => {
    const week = weekTraining([], now);
    assert.deepEqual(
      week.days.map((d) => d.letter),
      ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
    );
    assert.equal(week.days[0]!.key, '2026-11-30');
    assert.equal(week.days[6]!.key, '2026-12-06');
    assert.deepEqual(
      week.days.map((d) => [d.isToday, d.isFuture]),
      [
        [false, false],
        [false, false],
        [true, false],
        [false, true],
        [false, true],
        [false, true],
        [false, true],
      ],
    );
  });

  it('counts distinct training days, sessions and minutes inside this week only', () => {
    const week = weekTraining(
      [
        { completedAt: at(11, 2, 7), durationMin: 30 },
        { completedAt: at(11, 2, 18), durationMin: 20.4 },
        { completedAt: at(10, 30), durationMin: 45 },
        { completedAt: at(10, 29), durationMin: 60 }, // Sunday of last week
        { completedAt: undefined, durationMin: 50 },
        { completedAt: 'not a date', durationMin: 50 },
        { completedAt: at(11, 1), durationMin: Number.NaN },
      ],
      now,
    );
    assert.equal(week.activeDays, 3);
    assert.equal(week.sessions, 4);
    assert.equal(week.minutes, 95);
    assert.deepEqual(
      week.days.map((d) => d.trained),
      [true, true, true, false, false, false, false],
    );
  });

  it('starts the week on Monday when today is Sunday', () => {
    const sunday = new Date(2026, 11, 6, 12);
    assert.equal(weekTraining([], sunday).days[0]!.key, '2026-11-30');
    assert.equal(weekTraining([], sunday).days[6]!.isToday, true);
  });
});

describe('weightTrend', () => {
  const entries = [{ value: 80 }, { value: 79.2 }, { value: 78.5 }];

  it('uses the server summary and measures progress toward the goal', () => {
    const trend = weightTrend({ entries, currentKg: 78.5, startingKg: 80, goalKg: 75 });
    assert.equal(trend.currentKg, 78.5);
    assert.equal(trend.changeKg, -1.5);
    assert.equal(trend.toGoalKg, 3.5);
    assert.equal(trend.goalProgress, 0.3);
    assert.deepEqual(trend.series, [80, 79.2, 78.5]);
  });

  it('falls back to the logged entries without a summary', () => {
    const trend = weightTrend({ entries });
    assert.equal(trend.currentKg, 78.5);
    assert.equal(trend.changeKg, -1.5);
    assert.equal(trend.goalKg, null);
    assert.equal(trend.goalProgress, null);
  });

  it('clamps progress when moving away from or past the goal', () => {
    assert.equal(
      weightTrend({ entries: [], currentKg: 82, startingKg: 80, goalKg: 75 }).goalProgress,
      0,
    );
    assert.equal(
      weightTrend({ entries: [], currentKg: 74, startingKg: 80, goalKg: 75 }).goalProgress,
      1,
    );
    // Gaining toward a higher goal counts the same way.
    assert.equal(
      weightTrend({ entries: [], currentKg: 62, startingKg: 60, goalKg: 64 }).goalProgress,
      0.5,
    );
  });

  it('is empty with no weigh-ins and ignores invalid values', () => {
    const trend = weightTrend({ entries: [{ value: 0 }, { value: Number.NaN }], currentKg: null });
    assert.equal(trend.currentKg, null);
    assert.equal(trend.changeKg, null);
    assert.deepEqual(trend.series, []);
  });

  it('keeps only the latest points for the sparkline', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ value: 70 + i }));
    assert.deepEqual(weightTrend({ entries: many, points: 3 }).series, [87, 88, 89]);
  });
});
