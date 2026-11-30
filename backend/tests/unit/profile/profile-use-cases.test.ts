import { beforeEach, describe, expect, it } from 'vitest';
import { CompleteOnboardingUseCase } from '../../../src/modules/profile/application/use-cases/complete-onboarding.js';
import { GetUserProfileUseCase } from '../../../src/modules/profile/application/use-cases/get-profile.js';
import { GetUserSettingsUseCase } from '../../../src/modules/profile/application/use-cases/get-settings.js';
import { SaveOnboardingStepUseCase } from '../../../src/modules/profile/application/use-cases/save-onboarding-step.js';
import { UpdateUserProfileUseCase } from '../../../src/modules/profile/application/use-cases/update-profile.js';
import { UpdateUserSettingsUseCase } from '../../../src/modules/profile/application/use-cases/update-settings.js';
import { GetConsentStatusUseCase, RecordConsentUseCase } from '../../../src/modules/profile/application/use-cases/consents.js';
import type {
  ConsentRepository,
  ProfileRepository,
  ProfileWithIdentity,
  SettingsRepository,
  UpdateProfileParams,
  UpdateSettingsParams,
} from '../../../src/modules/profile/application/ports.js';
import {
  type ExperienceLevel,
  type FitnessGoal,
  type OnboardingStep,
  UserProfile,
  type UserProfileProps,
} from '../../../src/modules/profile/domain/fitness-profile.js';
import { UserSettings, type UserSettingsProps } from '../../../src/modules/profile/domain/user-settings.js';
import type { ConsentRecord, ConsentSource, ConsentType } from '../../../src/modules/profile/domain/consent.js';
import { actorFor } from '../../helpers/fakes.js';

class InMemoryProfileRepository implements ProfileRepository {
  readonly profiles = new Map<string, { profile: UserProfile; name: string }>();

  findByUserId(userId: string): Promise<ProfileWithIdentity | null> {
    const found = this.profiles.get(userId);
    return Promise.resolve(found ? { profile: found.profile, name: found.name } : null);
  }

  ensureProfile(userId: string): Promise<ProfileWithIdentity> {
    const existing = this.profiles.get(userId);
    if (existing) return Promise.resolve(existing);
    const defaultProfile = UserProfile.createDefault(userId);
    const item = { profile: defaultProfile, name: 'Default User' };
    this.profiles.set(userId, item);
    return Promise.resolve(item);
  }

  updateProfile(
    userId: string,
    expectedVersion: number,
    changes: UpdateProfileParams,
  ): Promise<ProfileWithIdentity | null> {
    const current = this.profiles.get(userId);
    if (!current) return Promise.resolve(null);
    if (current.profile.version !== expectedVersion) return Promise.resolve(null);

    const props: UserProfileProps = {
      ...current.profile.copy(),
      ...changes,
      version: current.profile.version + 1,
      updatedAt: new Date(),
    };
    const updated = {
      profile: UserProfile.reconstruct(props),
      name: changes.name ?? current.name,
    };
    this.profiles.set(userId, updated);
    return Promise.resolve(updated);
  }

  async saveOnboardingStep(
    userId: string,
    step: OnboardingStep,
    data: Record<string, unknown>,
  ): Promise<ProfileWithIdentity> {
    const current = await this.ensureProfile(userId);
    const changes: Partial<UserProfileProps> = {
      currentOnboardingStep: step,
      version: current.profile.version + 1,
      updatedAt: new Date(),
    };

    if (typeof data.dob === 'string') changes.dateOfBirth = data.dob;
    if (typeof data.heightCm === 'number') changes.heightCm = data.heightCm;
    if (typeof data.weightKg === 'number') changes.currentWeightKg = data.weightKg;
    if (typeof data.goal === 'string') changes.primaryGoal = data.goal as FitnessGoal;
    if (typeof data.experience === 'string') changes.experienceLevel = data.experience as ExperienceLevel;
    if (typeof data.daysPerWeek === 'number') changes.workoutDaysPerWeek = data.daysPerWeek;

    let updatedName = current.name;
    if (typeof data.name === 'string') {
      updatedName = data.name;
    }

    const updated = {
      profile: UserProfile.reconstruct({ ...current.profile.copy(), ...changes }),
      name: updatedName,
    };
    this.profiles.set(userId, updated);
    return updated;
  }

  async completeOnboarding(
    userId: string,
    targets: { dailyCalorieTarget: number; dailyProteinGrams: number },
  ): Promise<ProfileWithIdentity> {
    const current = await this.ensureProfile(userId);
    const updated = {
      profile: UserProfile.reconstruct({
        ...current.profile.copy(),
        onboardingCompleted: true,
        currentOnboardingStep: 'done',
        dailyCalorieTarget: targets.dailyCalorieTarget,
        dailyProteinGrams: targets.dailyProteinGrams,
        version: current.profile.version + 1,
        updatedAt: new Date(),
      }),
      name: current.name,
    };
    this.profiles.set(userId, updated);
    return updated;
  }
}

class InMemoryConsentRepository implements ConsentRepository {
  readonly rows: (ConsentRecord & { userId: string; source: ConsentSource })[] = [];
  private tick = 0;

  record(
    userId: string,
    entry: { type: ConsentType; version: string; granted: boolean; source: ConsentSource },
  ): Promise<ConsentRecord> {
    // Strictly increasing timestamps so "latest" is unambiguous within one test.
    const row = { ...entry, userId, recordedAt: new Date(Date.UTC(2026, 10, 30, 0, 0, this.tick++)) };
    this.rows.push(row);
    return Promise.resolve({ type: row.type, version: row.version, granted: row.granted, recordedAt: row.recordedAt });
  }

  latest(userId: string): Promise<{ terms: ConsentRecord | null; healthData: ConsentRecord | null }> {
    const newest = (type: ConsentType) =>
      this.rows.filter((row) => row.userId === userId && row.type === type).at(-1) ?? null;
    return Promise.resolve({ terms: newest('terms'), healthData: newest('health_data') });
  }
}

class InMemorySettingsRepository implements SettingsRepository {
  readonly settings = new Map<string, UserSettings>();

  findByUserId(userId: string): Promise<UserSettings | null> {
    return Promise.resolve(this.settings.get(userId) ?? null);
  }

  ensureSettings(userId: string): Promise<UserSettings> {
    const existing = this.settings.get(userId);
    if (existing) return Promise.resolve(existing);
    const def = UserSettings.createDefault(userId);
    this.settings.set(userId, def);
    return Promise.resolve(def);
  }

  async updateSettings(userId: string, changes: UpdateSettingsParams): Promise<UserSettings> {
    const current = await this.ensureSettings(userId);
    const props: UserSettingsProps = {
      ...current.copy(),
      ...changes,
      updatedAt: new Date(),
    };
    const updated = UserSettings.reconstruct(props);
    this.settings.set(userId, updated);
    return updated;
  }
}

describe('Profile Module Use Cases', () => {
  let profileRepo: InMemoryProfileRepository;
  let settingsRepo: InMemorySettingsRepository;
  let getProfile: GetUserProfileUseCase;
  let updateProfile: UpdateUserProfileUseCase;
  let saveStep: SaveOnboardingStepUseCase;
  let completeOnboarding: CompleteOnboardingUseCase;
  let getSettings: GetUserSettingsUseCase;
  let updateSettings: UpdateUserSettingsUseCase;
  let consents: InMemoryConsentRepository;
  let getConsents: GetConsentStatusUseCase;
  let recordConsent: RecordConsentUseCase;

  const versions = { terms: '2026-11-30', healthData: '2026-11-30' };
  const minimumAge = 18;
  const uow = { run: <T>(work: () => Promise<T>) => work() };
  /** A YYYY-MM-DD date of birth that makes someone exactly `years` old today (UTC). */
  const bornYearsAgo = (years: number, dayOffset = 0): string => {
    const now = new Date();
    const date = new Date(Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate() + dayOffset));
    return date.toISOString().slice(0, 10);
  };

  const actor = actorFor('member', '11111111-1111-4111-8111-111111111111');

  beforeEach(() => {
    profileRepo = new InMemoryProfileRepository();
    settingsRepo = new InMemorySettingsRepository();
    consents = new InMemoryConsentRepository();
    getProfile = new GetUserProfileUseCase({ profileRepo });
    updateProfile = new UpdateUserProfileUseCase({ profileRepo, minimumAge });
    saveStep = new SaveOnboardingStepUseCase({ profileRepo, consents, versions, minimumAge });
    completeOnboarding = new CompleteOnboardingUseCase({ profileRepo, minimumAge });
    getSettings = new GetUserSettingsUseCase({ settingsRepo });
    updateSettings = new UpdateUserSettingsUseCase({ settingsRepo, consents, versions });
    getConsents = new GetConsentStatusUseCase({ consents, versions });
    recordConsent = new RecordConsentUseCase({ consents, settingsRepo, versions, uow });
  });

  describe('GetUserProfileUseCase', () => {
    it('creates and returns default profile for first-time caller', async () => {
      const profile = await getProfile.execute(actor);
      expect(profile).toMatchObject({
        userId: actor.userId,
        name: 'Default User',
        sex: 'unspecified',
        heightCm: null,
        currentWeightKg: null,
        primaryGoal: null,
        onboardingCompleted: false,
        currentOnboardingStep: 'intro',
        calculatedTargets: null,
        version: 1,
      });
    });

    it('returns calculated metabolic targets when biometrics are present', async () => {
      await profileRepo.ensureProfile(actor.userId);
      await profileRepo.updateProfile(actor.userId, 1, {
        heightCm: 180,
        currentWeightKg: 80,
        dateOfBirth: '1995-06-15',
        primaryGoal: 'lose',
        workoutDaysPerWeek: 4,
        sex: 'male',
      });

      const profile = await getProfile.execute(actor);
      expect(profile.calculatedTargets).not.toBeNull();
      expect(profile.calculatedTargets?.dailyCalorieTarget).toBeGreaterThan(1500);
      expect(profile.calculatedTargets?.dailyProteinGrams).toBe(160);
    });
  });

  describe('UpdateUserProfileUseCase', () => {
    it('updates profile fields and increments version', async () => {
      await profileRepo.ensureProfile(actor.userId);
      const updated = await updateProfile.execute(actor, {
        version: 1,
        name: 'Jane Doe',
        heightCm: 168,
        currentWeightKg: 62.5,
        primaryGoal: 'gain',
      });

      expect(updated.name).toBe('Jane Doe');
      expect(updated.heightCm).toBe(168);
      expect(updated.currentWeightKg).toBe(62.5);
      expect(updated.primaryGoal).toBe('gain');
      expect(updated.version).toBe(2);
    });

    it('throws VERSION_CONFLICT on stale optimistic locking update', async () => {
      await profileRepo.ensureProfile(actor.userId);
      // Simulate concurrent update advancing version to 2
      await profileRepo.updateProfile(actor.userId, 1, { heightCm: 175 });

      // Stale update with version 1 must reject
      await expect(updateProfile.execute(actor, { version: 1, heightCm: 180 })).rejects.toMatchObject({
        code: 'VERSION_CONFLICT',
      });
    });
  });

  describe('SaveOnboardingStepUseCase', () => {
    it('saves intermediate step progress and preserves prior fields', async () => {
      await saveStep.execute(actor, 'height', { heightCm: 175 });
      const afterHeight = await getProfile.execute(actor);
      expect(afterHeight.heightCm).toBe(175);
      expect(afterHeight.currentOnboardingStep).toBe('height');

      await saveStep.execute(actor, 'weight', { weightKg: 70 });
      const afterWeight = await getProfile.execute(actor);
      expect(afterWeight.heightCm).toBe(175); // preserved
      expect(afterWeight.currentWeightKg).toBe(70);
      expect(afterWeight.currentOnboardingStep).toBe('weight');
    });
  });

  describe('CompleteOnboardingUseCase', () => {
    it('throws VALIDATION_FAILED if mandatory metrics are missing', async () => {
      await profileRepo.ensureProfile(actor.userId);
      await expect(completeOnboarding.execute(actor)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    });

    it('calculates plan and completes onboarding when fields are valid', async () => {
      await profileRepo.ensureProfile(actor.userId);
      await profileRepo.updateProfile(actor.userId, 1, {
        heightCm: 178,
        currentWeightKg: 78,
        primaryGoal: 'lose',
        targetWeightKg: 75,
        sex: 'male',
        dateOfBirth: '1997-03-14',
        workoutDaysPerWeek: 5,
      });

      const result = await completeOnboarding.execute(actor);
      expect(result.onboardingCompleted).toBe(true);
      expect(result.calculatedPlan.dailyCalorieTarget).toBeGreaterThan(1500);
      expect(result.calculatedPlan.dailyProteinGrams).toBeGreaterThan(100);
      expect(result.calculatedPlan.projectedMilestone).toContain('75 kg');

      // Profile in storage should be marked completed
      const profile = await getProfile.execute(actor);
      expect(profile.onboardingCompleted).toBe(true);
      expect(profile.currentOnboardingStep).toBe('done');
    });

    it('is idempotent on repeat calls', async () => {
      await profileRepo.ensureProfile(actor.userId);
      await profileRepo.updateProfile(actor.userId, 1, {
        heightCm: 178,
        currentWeightKg: 78,
        primaryGoal: 'lose',
        targetWeightKg: 75,
        sex: 'male',
        dateOfBirth: '1997-03-14',
      });

      const first = await completeOnboarding.execute(actor);
      const second = await completeOnboarding.execute(actor);
      expect(first).toEqual(second);
    });
  });

  describe('UserSettings Use Cases', () => {
    it('fetches default settings', async () => {
      const settings = await getSettings.execute(actor);
      expect(settings).toMatchObject({
        userId: actor.userId,
        themeMode: 'system',
        unitSystem: 'metric',
        healthConnectEnabled: false,
        smartwatchConnected: false,
        notificationsEnabled: true,
      });
    });

    it('updates preferences', async () => {
      await recordConsent.execute(actor, { type: 'health_data', version: versions.healthData, granted: true });
      const updated = await updateSettings.execute(actor, {
        themeMode: 'dark',
        unitSystem: 'imperial',
        healthConnectEnabled: true,
      });
      expect(updated.themeMode).toBe('dark');
      expect(updated.unitSystem).toBe('imperial');
      expect(updated.healthConnectEnabled).toBe(true);
    });
  });

  describe('three-screen onboarding', () => {
    const aboutYou = (dob: string) => ({ name: 'Asha', sex: 'female', dob });

    it('saves each screen under its new step id and completes once Body & Goal is saved', async () => {
      await saveStep.execute(actor, 'about', aboutYou('1996-04-02'));
      await saveStep.execute(actor, 'bodyGoal', { heightCm: 165, weightKg: 60, goal: 'maintain' });
      const before = await getProfile.execute(actor);
      expect(before.currentOnboardingStep).toBe('bodyGoal');
      expect(before.dateOfBirth).toBe('1996-04-02');

      // Training Preferences skipped: completion still works and the targets use the sedentary multiplier.
      const result = await completeOnboarding.execute(actor);
      expect(result.onboardingCompleted).toBe(true);
      const profile = await getProfile.execute(actor);
      expect(profile.experienceLevel).toBeNull();
      expect(profile.workoutDaysPerWeek).toBeNull();
    });

    it('turns the date-of-birth parts older builds send into one checked date', async () => {
      const view = await saveStep.execute(actor, 'dob', { dobYear: 1990, dobMonth: 2, dobDay: 9 });
      expect(view.dateOfBirth).toBe('1990-02-09');
      expect(view.currentOnboardingStep).toBe('dob');
    });
  });

  describe('age eligibility (18+ DEV policy)', () => {
    it('accepts a member on their 18th birthday and refuses one a day younger, on every path', async () => {
      await expect(saveStep.execute(actor, 'about', { dob: bornYearsAgo(18, 1) })).rejects.toMatchObject({
        code: 'AGE_NOT_ELIGIBLE',
        details: { minimumAge: 18 },
      });
      await saveStep.execute(actor, 'about', { dob: bornYearsAgo(18) });

      const profile = await getProfile.execute(actor);
      await expect(
        updateProfile.execute(actor, { version: profile.version, dateOfBirth: bornYearsAgo(17) }),
      ).rejects.toMatchObject({ code: 'AGE_NOT_ELIGIBLE' });
      // Nothing was written by the refused update.
      expect((await getProfile.execute(actor)).version).toBe(profile.version);
    });

    it('refuses impossible and out-of-range dates as validation errors, not database errors', async () => {
      for (const dob of ['2001-02-29', '1919-12-31', '2001-13-01']) {
        await expect(saveStep.execute(actor, 'about', { dob })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      }
    });

    it('re-checks a paused member whose date of birth was stored before the policy', async () => {
      await profileRepo.ensureProfile(actor.userId);
      await profileRepo.updateProfile(actor.userId, 1, {
        dateOfBirth: bornYearsAgo(15),
        heightCm: 160,
        currentWeightKg: 50,
        primaryGoal: 'maintain',
      });
      await expect(completeOnboarding.execute(actor)).rejects.toMatchObject({ code: 'AGE_NOT_ELIGIBLE' });
      expect((await getProfile.execute(actor)).onboardingCompleted).toBe(false);
    });
  });

  describe('no assumed age', () => {
    it('shows no calculated targets and cannot complete onboarding without a date of birth', async () => {
      await profileRepo.ensureProfile(actor.userId);
      await profileRepo.updateProfile(actor.userId, 1, { heightCm: 180, currentWeightKg: 80, primaryGoal: 'lose' });

      expect((await getProfile.execute(actor)).calculatedTargets).toBeNull();
      await expect(completeOnboarding.execute(actor)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { missing: ['dateOfBirth'] },
      });
    });
  });

  describe('saved targets follow later profile completion', () => {
    it('raises the sedentary targets of a member who skipped Training once they add training days', async () => {
      await saveStep.execute(actor, 'about', { dob: '1994-08-20', sex: 'male' });
      await saveStep.execute(actor, 'bodyGoal', { heightCm: 180, weightKg: 80, goal: 'maintain' });
      const sedentary = (await completeOnboarding.execute(actor)).calculatedPlan.dailyCalorieTarget;

      const profile = await getProfile.execute(actor);
      const updated = await updateProfile.execute(actor, { version: profile.version, workoutDaysPerWeek: 4 });
      const stored = (await profileRepo.findByUserId(actor.userId))!.profile;
      expect(stored.dailyCalorieTarget).toBeGreaterThan(sedentary);
      expect(stored.dailyCalorieTarget).toBe(updated.calculatedTargets!.dailyCalorieTarget);
    });

    it('leaves saved targets alone for edits that do not affect them, and before onboarding is complete', async () => {
      await saveStep.execute(actor, 'about', { dob: '1994-08-20' });
      await saveStep.execute(actor, 'bodyGoal', { heightCm: 180, weightKg: 80, goal: 'maintain' });
      let profile = await getProfile.execute(actor);
      await updateProfile.execute(actor, { version: profile.version, workoutDaysPerWeek: 3 });
      expect((await profileRepo.findByUserId(actor.userId))!.profile.dailyCalorieTarget).toBeNull();

      const plan = (await completeOnboarding.execute(actor)).calculatedPlan;
      profile = await getProfile.execute(actor);
      await updateProfile.execute(actor, { version: profile.version, allergies: ['Peanuts'] });
      expect((await profileRepo.findByUserId(actor.userId))!.profile.dailyCalorieTarget).toBe(plan.dailyCalorieTarget);
    });
  });

  describe('consents', () => {
    it('keeps Terms and health-data consent independent and versioned', async () => {
      let status = await getConsents.execute(actor);
      expect(status.terms).toMatchObject({ acceptedVersion: null, upToDate: false });
      expect(status.healthData).toMatchObject({ granted: false, version: null });

      status = await recordConsent.execute(actor, { type: 'terms', version: versions.terms });
      expect(status.terms).toMatchObject({ acceptedVersion: versions.terms, upToDate: true });
      expect(status.healthData.granted).toBe(false);

      await expect(
        recordConsent.execute(actor, { type: 'health_data', version: '2020-01-01', granted: true }),
      ).rejects.toMatchObject({ code: 'CONSENT_VERSION_MISMATCH', details: { currentVersion: versions.healthData } });
      expect(consents.rows).toHaveLength(1);
    });

    it('needs health-data consent to switch health or wearable syncing on, and withdrawing switches both off', async () => {
      await expect(updateSettings.execute(actor, { healthConnectEnabled: true })).rejects.toMatchObject({
        code: 'HEALTH_CONSENT_REQUIRED',
      });
      await expect(saveStep.execute(actor, 'health', { healthAllowed: true })).rejects.toMatchObject({
        code: 'HEALTH_CONSENT_REQUIRED',
      });
      // Turning off never needs consent.
      await updateSettings.execute(actor, { smartwatchConnected: false });

      await recordConsent.execute(actor, { type: 'health_data', version: versions.healthData, granted: true });
      const on = await updateSettings.execute(actor, { healthConnectEnabled: true, smartwatchConnected: true });
      expect(on).toMatchObject({ healthConnectEnabled: true, smartwatchConnected: true });

      const status = await recordConsent.execute(actor, {
        type: 'health_data',
        version: versions.healthData,
        granted: false,
      });
      expect(status.healthData).toMatchObject({ granted: false, version: versions.healthData });
      expect(await getSettings.execute(actor)).toMatchObject({ healthConnectEnabled: false, smartwatchConnected: false });
    });
  });
});
