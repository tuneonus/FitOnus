import { z } from 'zod';
import {
  DIET_TYPES,
  EXPERIENCE_LEVELS,
  FITNESS_GOALS,
  ONBOARDING_STEPS,
  SEXES,
  WORKOUT_PLACES,
} from '../domain/fitness-profile.js';
import { SUPPORTED_LANGUAGES, THEME_MODES, UNIT_SYSTEMS } from '../domain/user-settings.js';

const legalVersion = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be a YYYY-MM-DD document version');

export const metabolicMetricsSchema = z.object({
  bmr: z.number().int(),
  tdee: z.number().int(),
  dailyCalorieTarget: z.number().int(),
  dailyProteinGrams: z.number().int(),
  dailyCarbGrams: z.number().int(),
  dailyFatGrams: z.number().int(),
});

export const userProfileSchema = z.object({
  userId: z.string().uuid(),
  name: z.string(),
  sex: z.enum(SEXES),
  dateOfBirth: z.string().nullable(),
  age: z.number().int().nullable(),
  heightCm: z.number().nullable(),
  currentWeightKg: z.number().nullable(),
  targetWeightKg: z.number().nullable(),
  primaryGoal: z.enum(FITNESS_GOALS).nullable(),
  experienceLevel: z.enum(EXPERIENCE_LEVELS).nullable(),
  preferredWorkoutPlace: z.enum(WORKOUT_PLACES).nullable(),
  workoutDaysPerWeek: z.number().int().nullable(),
  preferredWorkoutDurationMin: z.number().int().nullable(),
  availableEquipment: z.array(z.string()),
  dietType: z.enum(DIET_TYPES).nullable(),
  allergies: z.array(z.string()),
  preferredCuisines: z.array(z.string()),
  onboardingCompleted: z.boolean(),
  currentOnboardingStep: z.enum(ONBOARDING_STEPS),
  calculatedTargets: metabolicMetricsSchema.nullable(),
  version: z.number().int(),
  updatedAt: z.string().datetime(),
});

export const notificationScheduleSchema = z.record(
  z.string().min(1).max(100),
  z.union([
    z
      .object({
        enabled: z.boolean().optional(),
        time: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM in 24h format')
          .optional(),
        days: z.array(z.number().int().min(0).max(6)).optional(),
      })
      .passthrough(),
    z.boolean(),
    z.string(),
    z.number(),
  ]),
);

export const userSettingsSchema = z.object({
  userId: z.string().uuid(),
  themeMode: z.enum(THEME_MODES),
  unitSystem: z.enum(UNIT_SYSTEMS),
  healthConnectEnabled: z.boolean(),
  smartwatchConnected: z.boolean(),
  notificationsEnabled: z.boolean(),
  language: z.enum(SUPPORTED_LANGUAGES),
  privacyAnalytics: z.boolean(),
  privacyPhotoRetention: z.boolean(),
  privacyCoachSharing: z.boolean(),
  notificationSchedule: z.record(z.string(), z.unknown()),
  updatedAt: z.string().datetime(),
});

export const onboardingCompleteSchema = z.object({
  onboardingCompleted: z.literal(true),
  calculatedPlan: z.object({
    dailyCalorieTarget: z.number().int(),
    dailyProteinGrams: z.number().int(),
    workoutsPerWeek: z.number().int(),
    projectedMilestone: z.string(),
  }),
});

export const updateProfileRequest = {
  body: z.strictObject({
    version: z.number().int().positive(),
    name: z.string().trim().min(1).max(100).optional(),
    sex: z.enum(SEXES).optional(),
    dateOfBirth: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
      .optional(),
    heightCm: z.number().min(50).max(260).optional(),
    currentWeightKg: z.number().min(25).max(450).optional(),
    targetWeightKg: z.number().min(25).max(450).optional(),
    primaryGoal: z.enum(FITNESS_GOALS).optional(),
    experienceLevel: z.enum(EXPERIENCE_LEVELS).optional(),
    preferredWorkoutPlace: z.enum(WORKOUT_PLACES).optional(),
    workoutDaysPerWeek: z.number().int().min(1).max(7).optional(),
    preferredWorkoutDurationMin: z.number().int().min(15).max(180).optional(),
    availableEquipment: z.array(z.string().trim().max(50)).max(30).optional(),
    dietType: z.enum(DIET_TYPES).optional(),
    allergies: z.array(z.string().trim().max(50)).max(20).optional(),
    preferredCuisines: z.array(z.string().trim().max(50)).max(20).optional(),
  }),
};

/**
 * The fields an onboarding step may carry, with the same bounds as PATCH /profile/me and the user_profiles CHECK
 * constraints, so a bad value is a 400 instead of a database error. Unknown keys are dropped (not rejected) so older
 * app builds keep working. Date of birth and health/device choices get further checks in the use case.
 */
export const onboardingStepDataSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  sex: z.enum(SEXES).optional(),
  dob: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
    .optional(),
  dobYear: z.number().int().min(1900).max(9999).optional(),
  dobMonth: z.number().int().min(1).max(12).optional(),
  dobDay: z.number().int().min(1).max(31).optional(),
  heightCm: z.number().min(50).max(260).optional(),
  weightKg: z.number().min(25).max(450).optional(),
  targetWeightKg: z.number().min(25).max(450).optional(),
  experience: z.enum(EXPERIENCE_LEVELS).optional(),
  goal: z.enum(FITNESS_GOALS).optional(),
  place: z.enum(WORKOUT_PLACES).optional(),
  daysPerWeek: z.number().int().min(1).max(7).optional(),
  durationMin: z.number().int().min(15).max(180).optional(),
  equipment: z.array(z.string().trim().max(50)).max(30).optional(),
  diet: z.enum(DIET_TYPES).optional(),
  allergies: z.array(z.string().trim().max(50)).max(20).optional(),
  cuisines: z.array(z.string().trim().max(50)).max(20).optional(),
  healthAllowed: z.boolean().optional(),
  deviceConnected: z.boolean().optional(),
});

export const saveOnboardingStepRequest = {
  body: z.strictObject({
    step: z.enum(ONBOARDING_STEPS),
    data: onboardingStepDataSchema,
  }),
};

export const consentStatusSchema = z.object({
  terms: z.object({
    currentVersion: z.string(),
    acceptedVersion: z.string().nullable(),
    acceptedAt: z.string().datetime().nullable(),
    upToDate: z.boolean(),
  }),
  healthData: z.object({
    currentVersion: z.string(),
    version: z.string().nullable(),
    recordedAt: z.string().datetime().nullable(),
    granted: z.boolean(),
  }),
});

export const recordConsentRequest = {
  body: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('terms'), version: legalVersion }),
    z.strictObject({ type: z.literal('health_data'), version: legalVersion, granted: z.boolean() }),
  ]),
};

export const updateSettingsRequest = {
  body: z.strictObject({
    themeMode: z.enum(THEME_MODES).optional(),
    unitSystem: z.enum(UNIT_SYSTEMS).optional(),
    healthConnectEnabled: z.boolean().optional(),
    smartwatchConnected: z.boolean().optional(),
    notificationsEnabled: z.boolean().optional(),
    language: z.enum(SUPPORTED_LANGUAGES).optional(),
    privacyAnalytics: z.boolean().optional(),
    privacyPhotoRetention: z.boolean().optional(),
    privacyCoachSharing: z.boolean().optional(),
    notificationSchedule: notificationScheduleSchema.optional(),
  }),
};
