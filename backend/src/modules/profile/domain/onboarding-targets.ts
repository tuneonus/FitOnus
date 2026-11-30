import { wholeYearsBetween } from './age-eligibility.js';
import type { FitnessGoal, Sex } from './fitness-profile.js';
import { MetabolicCalculator } from './metabolic-calculator.js';

/** The profile fields the saved daily calorie and protein targets are derived from. */
export interface TargetInputs {
  dateOfBirth: string | null;
  heightCm: number | null;
  weightKg: number | null;
  sex: Sex;
  goal: FitnessGoal | null;
  workoutDaysPerWeek: number | null;
}

export interface SavedTargets {
  dailyCalorieTarget: number;
  dailyProteinGrams: number;
}

/** Whole years from a YYYY-MM-DD date of birth, or null when it is missing or unreadable. Never a guessed age. */
export function ageFrom(dateOfBirth: string | null, today: Date = new Date()): number | null {
  const match = dateOfBirth ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOfBirth) : null;
  if (!match) return null;
  const age = wholeYearsBetween(Number(match[1]), Number(match[2]), Number(match[3]), today);
  return age > 0 ? age : null;
}

/**
 * The calorie and protein targets onboarding saves, or null when any input is missing. An unknown training frequency
 * counts as sedentary (the calculator's lowest multiplier), so a member who skipped Training Preferences gets a
 * conservative target that rises once they add their training days.
 */
export function savedTargetsFor(inputs: TargetInputs, today: Date = new Date()): SavedTargets | null {
  const age = ageFrom(inputs.dateOfBirth, today);
  if (age === null || !inputs.heightCm || !inputs.weightKg || !inputs.goal) return null;
  const metrics = MetabolicCalculator.calculateTargets({
    weightKg: inputs.weightKg,
    heightCm: inputs.heightCm,
    age,
    sex: inputs.sex,
    goal: inputs.goal,
    workoutDaysPerWeek: inputs.workoutDaysPerWeek,
  });
  return { dailyCalorieTarget: metrics.dailyCalorieTarget, dailyProteinGrams: metrics.dailyProteinGrams };
}
