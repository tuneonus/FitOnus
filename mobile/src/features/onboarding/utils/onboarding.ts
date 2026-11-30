import type { ProfileSetup } from '../store/profileSetupStore';
import type { OnboardingStepId } from '../constants/steps';

/** The subset of the server profile onboarding reads (kept structural so tests need no full profile). */
export interface OnboardingProfile {
  name: string;
  dateOfBirth: string | null;
  heightCm: number | null;
  currentWeightKg: number | null;
  primaryGoal: string | null;
  experienceLevel: string | null;
  preferredWorkoutPlace: string | null;
  workoutDaysPerWeek: number | null;
  preferredWorkoutDurationMin: number | null;
  availableEquipment: string[];
  dietType: string | null;
}

export function isValidBirthday(day: number, month: number, year: number) {
  if (![day, month, year].every(Number.isInteger) || year < 1920) return false;
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    date <= new Date()
  );
}

/** YYYY-MM-DD from the setup store's date-of-birth parts, or null when they are not a real past date. */
export function birthdayString(s: Pick<ProfileSetup, 'dobDay' | 'dobMonth' | 'dobYear'>): string | null {
  if (!isValidBirthday(s.dobDay, s.dobMonth, s.dobYear)) return null;
  return `${s.dobYear}-${String(s.dobMonth).padStart(2, '0')}-${String(s.dobDay).padStart(2, '0')}`;
}

export const isValidHeight = (cm: number) => Number.isFinite(cm) && cm >= 120 && cm <= 230;
export const isValidWeight = (kg: number) => Number.isFinite(kg) && kg >= 35 && kg <= 220;

/**
 * Typical starting values for the height and weight steppers, by the gender chosen on About you, so the member
 * adjusts from a sensible number instead of typing from empty. Shown on screen and confirmed with Continue; a value
 * already on the profile always wins.
 */
export function startingMeasurements(sex: ProfileSetup['sex']): { heightCm: number; weightKg: number } {
  if (sex === 'male') return { heightCm: 175, weightKg: 75 };
  if (sex === 'female') return { heightCm: 160, weightKg: 60 };
  return { heightCm: 170, weightKg: 70 };
}

/** The store values to show on Body & goal: the member's own where valid, otherwise the starting values. */
export function bodyGoalStartingValues(
  s: Pick<ProfileSetup, 'sex' | 'heightCm' | 'weightKg'>,
): { heightCm: number; weightKg: number } {
  const start = startingMeasurements(s.sex);
  return {
    heightCm: isValidHeight(s.heightCm) ? s.heightCm : start.heightCm,
    weightKg: isValidWeight(s.weightKg) ? s.weightKg : start.weightKg,
  };
}

/**
 * Whether a screen's required answers are complete. Nothing is pre-filled with a guess: date of birth and goal start
 * empty, because both change the calorie target. The minimum age is the server's policy and is checked there.
 */
export function canContinueOnboarding(step: OnboardingStepId, s: ProfileSetup) {
  if (step === 'about') return s.name.trim().length > 0 && birthdayString(s) !== null;
  if (step === 'bodyGoal') return isValidHeight(s.heightCm) && isValidWeight(s.weightKg) && s.goal.length > 0;
  return true;
}

// Field names consumed by POST /profile/onboarding/step.
export function getStepPayload(step: OnboardingStepId, s: ProfileSetup): Record<string, unknown> {
  switch (step) {
    case 'about':
      return { name: s.name.trim(), sex: s.sex, dob: birthdayString(s) };
    case 'bodyGoal':
      return { heightCm: s.heightCm, weightKg: s.weightKg, goal: s.goal };
    case 'training':
      return { experience: s.experience, place: s.place, daysPerWeek: s.daysPerWeek };
  }
}

/**
 * The screen to resume on, from what the profile already holds rather than the last saved step id, so members who
 * paused part-way through the older 15-step flow land on the first screen that still needs an answer.
 */
export function resumeStepIndex(p: OnboardingProfile): number {
  if (!p.name.trim() || !p.dateOfBirth) return 0;
  if (p.heightCm === null || p.currentWeightKg === null || !p.primaryGoal) return 1;
  return 2;
}

export type ProfileGapKey = 'training' | 'equipment' | 'duration' | 'food';

export interface ProfileGap {
  key: ProfileGapKey;
  label: string;
  route: 'fitnessPreferences' | 'nutritionPreferences';
}

/** Optional details still missing after onboarding, in the order the Home card offers them. */
export function profileGaps(p: OnboardingProfile): ProfileGap[] {
  const gaps: ProfileGap[] = [];
  if (!p.experienceLevel || !p.preferredWorkoutPlace || p.workoutDaysPerWeek === null) {
    gaps.push({ key: 'training', label: 'Training style', route: 'fitnessPreferences' });
  }
  if (p.availableEquipment.length === 0) {
    gaps.push({ key: 'equipment', label: 'Equipment', route: 'fitnessPreferences' });
  }
  if (p.preferredWorkoutDurationMin === null) {
    gaps.push({ key: 'duration', label: 'Session length', route: 'fitnessPreferences' });
  }
  if (!p.dietType) gaps.push({ key: 'food', label: 'Food preferences', route: 'nutritionPreferences' });
  return gaps;
}

export const PROFILE_GAP_TOTAL = 4;

/**
 * Contextual profile completion: the equipment and session length a member just chose somewhere else (the workout
 * generator) become their profile preferences only where the profile has none yet. Never overwrites a saved choice.
 */
export function gapFillPatch(
  p: Pick<OnboardingProfile, 'availableEquipment' | 'preferredWorkoutDurationMin'>,
  chosen: { equipment: string[]; durationMin: number },
): { availableEquipment?: string[]; preferredWorkoutDurationMin?: number } | null {
  const patch: { availableEquipment?: string[]; preferredWorkoutDurationMin?: number } = {};
  if (p.availableEquipment.length === 0 && chosen.equipment.length > 0) patch.availableEquipment = chosen.equipment;
  if (p.preferredWorkoutDurationMin === null) patch.preferredWorkoutDurationMin = chosen.durationMin;
  return Object.keys(patch).length > 0 ? patch : null;
}

/** The message to show for a failed onboarding request: the server's own words for a known refusal. */
export function onboardingErrorMessage(error: unknown, fallback: string): string {
  const body = (error as { response?: { data?: { error?: { code?: string; message?: string } } } })?.response?.data
    ?.error;
  if (body?.message && ['AGE_NOT_ELIGIBLE', 'VALIDATION_FAILED'].includes(body.code ?? '')) return body.message;
  return fallback;
}
