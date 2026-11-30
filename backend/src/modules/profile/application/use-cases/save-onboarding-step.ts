import type { Actor } from '../../../../shared/auth/actor.js';
import type { LegalVersions } from '../../domain/consent.js';
import type { OnboardingStep } from '../../domain/fitness-profile.js';
import { assertEligibleDateOfBirth } from '../eligibility.js';
import { assertHealthDataConsent } from '../health-consent.js';
import type { ConsentRepository, ProfileRepository } from '../ports.js';
import { toProfileView, type UserProfileView } from '../profile-view.js';

/** The date of birth a step carries, as YYYY-MM-DD: either `dob` or the `dobYear`/`dobMonth`/`dobDay` parts. */
export function onboardingDateOfBirth(data: Record<string, unknown>): string | undefined {
  if (typeof data.dob === 'string') return data.dob;
  const { dobYear, dobMonth, dobDay } = data;
  if (typeof dobYear !== 'number' || typeof dobMonth !== 'number' || typeof dobDay !== 'number') return undefined;
  return `${String(dobYear).padStart(4, '0')}-${String(dobMonth).padStart(2, '0')}-${String(dobDay).padStart(2, '0')}`;
}

export class SaveOnboardingStepUseCase {
  constructor(
    private readonly deps: {
      profileRepo: ProfileRepository;
      consents: ConsentRepository;
      versions: LegalVersions;
      minimumAge: number;
    },
  ) {}

  async execute(actor: Actor, step: OnboardingStep, data: Record<string, unknown>): Promise<UserProfileView> {
    const payload = { ...data };
    const dateOfBirth = onboardingDateOfBirth(data);
    if (dateOfBirth !== undefined) {
      assertEligibleDateOfBirth(dateOfBirth, this.deps.minimumAge);
      delete payload.dobYear;
      delete payload.dobMonth;
      delete payload.dobDay;
      payload.dob = dateOfBirth;
    }
    // Older app builds still send these from their health and device steps.
    if (data.healthAllowed === true || data.deviceConnected === true) {
      await assertHealthDataConsent(this.deps.consents, this.deps.versions, actor.userId);
    }
    const updated = await this.deps.profileRepo.saveOnboardingStep(actor.userId, step, payload);
    return toProfileView(updated);
  }
}
