import { describe, expect, it } from 'vitest';
import { assessDateOfBirth } from '../../../src/modules/profile/domain/age-eligibility.js';
import { ageFrom, savedTargetsFor } from '../../../src/modules/profile/domain/onboarding-targets.js';

const today = new Date(Date.UTC(2026, 10, 30, 12));

describe('assessDateOfBirth', () => {
  it('counts whole years in UTC and accepts the birthday itself', () => {
    expect(assessDateOfBirth('2008-11-30', 18, today)).toEqual({ ok: true, age: 18 });
    expect(assessDateOfBirth('2008-12-01', 18, today)).toEqual({ ok: false, reason: 'below_minimum_age' });
    expect(assessDateOfBirth('2008-12-01', 13, today)).toEqual({ ok: true, age: 17 });
  });

  it('rejects impossible, malformed, future and pre-1920 dates', () => {
    expect(assessDateOfBirth('2000-02-29', 18, today)).toEqual({ ok: true, age: 26 });
    expect(assessDateOfBirth('2001-02-29', 18, today)).toEqual({ ok: false, reason: 'invalid' });
    expect(assessDateOfBirth('2001-2-9', 18, today)).toEqual({ ok: false, reason: 'invalid' });
    expect(assessDateOfBirth('2027-01-01', 0, today)).toEqual({ ok: false, reason: 'out_of_range' });
    expect(assessDateOfBirth('1919-12-31', 18, today)).toEqual({ ok: false, reason: 'out_of_range' });
    expect(assessDateOfBirth('1920-01-01', 18, today).ok).toBe(true);
  });
});

describe('savedTargetsFor', () => {
  const inputs = {
    dateOfBirth: '1990-05-05',
    heightCm: 170,
    weightKg: 70,
    sex: 'female' as const,
    goal: 'maintain' as const,
    workoutDaysPerWeek: null,
  };

  it('never assumes an age: no date of birth means no targets', () => {
    expect(ageFrom(null, today)).toBeNull();
    expect(savedTargetsFor({ ...inputs, dateOfBirth: null }, today)).toBeNull();
    expect(savedTargetsFor({ ...inputs, goal: null }, today)).toBeNull();
  });

  it('treats unknown training days as sedentary, below any training frequency', () => {
    const sedentary = savedTargetsFor(inputs, today)!;
    const training = savedTargetsFor({ ...inputs, workoutDaysPerWeek: 3 }, today)!;
    expect(sedentary.dailyCalorieTarget).toBeLessThan(training.dailyCalorieTarget);
  });
});
