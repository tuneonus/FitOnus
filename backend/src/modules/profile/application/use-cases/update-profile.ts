import type { Actor } from '../../../../shared/auth/actor.js';
import { conflict, notFound } from '../../../../shared/errors/app-error.js';
import type { UserProfile } from '../../domain/fitness-profile.js';
import { savedTargetsFor, type SavedTargets } from '../../domain/onboarding-targets.js';
import { assertEligibleDateOfBirth } from '../eligibility.js';
import type { ProfileRepository, UpdateProfileParams } from '../ports.js';
import { toProfileView, type UserProfileView } from '../profile-view.js';

export interface UpdateProfileInput extends UpdateProfileParams {
  version: number;
}

const TARGET_INPUTS = ['dateOfBirth', 'heightCm', 'currentWeightKg', 'sex', 'primaryGoal', 'workoutDaysPerWeek'] as const;

/**
 * The saved calorie and protein targets after this edit, or undefined to leave them as they are. Saved targets are
 * always derived from the profile (members cannot enter their own), so once onboarding has saved them they follow
 * the inputs: a member who skipped Training Preferences and adds their training days later gets targets for them.
 */
function refreshedTargets(profile: UserProfile, changes: UpdateProfileParams): SavedTargets | undefined {
  if (!profile.onboardingCompleted || profile.dailyCalorieTarget === null) return undefined;
  if (!TARGET_INPUTS.some((key) => changes[key] !== undefined)) return undefined;
  const pick = <T>(next: T | undefined, current: T): T => (next !== undefined ? next : current);
  return (
    savedTargetsFor({
      dateOfBirth: pick(changes.dateOfBirth, profile.dateOfBirth),
      heightCm: pick(changes.heightCm, profile.heightCm),
      weightKg: pick(changes.currentWeightKg, profile.currentWeightKg),
      sex: pick(changes.sex, profile.sex),
      goal: pick(changes.primaryGoal, profile.primaryGoal),
      workoutDaysPerWeek: pick(changes.workoutDaysPerWeek, profile.workoutDaysPerWeek),
    }) ?? undefined
  );
}

export class UpdateUserProfileUseCase {
  constructor(private readonly deps: { profileRepo: ProfileRepository; minimumAge: number }) {}

  async execute(actor: Actor, input: UpdateProfileInput): Promise<UserProfileView> {
    const { version, ...changes } = input;
    if (typeof changes.dateOfBirth === 'string') {
      assertEligibleDateOfBirth(changes.dateOfBirth, this.deps.minimumAge);
    }

    const existing = await this.deps.profileRepo.findByUserId(actor.userId);
    if (!existing) {
      throw notFound('NOT_FOUND', 'Profile does not exist');
    }

    const targets = refreshedTargets(existing.profile, changes);
    const updated = await this.deps.profileRepo.updateProfile(
      actor.userId,
      version,
      targets ? { ...changes, ...targets } : changes,
    );
    if (!updated) {
      throw conflict(
        'VERSION_CONFLICT',
        'Profile was modified concurrently. Please reload the latest data and retry.',
      );
    }

    return toProfileView(updated);
  }
}
