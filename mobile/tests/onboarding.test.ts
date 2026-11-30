import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidBirthday,
  birthdayString,
  canContinueOnboarding,
  getStepPayload,
  resumeStepIndex,
  profileGaps,
  gapFillPatch,
  onboardingErrorMessage,
  PROFILE_GAP_TOTAL,
  type OnboardingProfile,
} from '../src/features/onboarding/utils/onboarding.ts';
import { useProfileSetupStore } from '../src/features/onboarding/store/profileSetupStore.ts';
import { onboardingSteps } from '../src/features/onboarding/constants/steps.ts';

afterEach(() => useProfileSetupStore.getState().reset());

const emptyProfile: OnboardingProfile = {
  name: '',
  dateOfBirth: null,
  heightCm: null,
  currentWeightKg: null,
  primaryGoal: null,
  experienceLevel: null,
  preferredWorkoutPlace: null,
  workoutDaysPerWeek: null,
  preferredWorkoutDurationMin: null,
  availableEquipment: [],
  dietType: null,
};

describe('three-screen onboarding', () => {
  it('has exactly About you, Body & goal and a skippable Training screen', () => {
    assert.deepEqual(
      onboardingSteps.map((step) => step.id),
      ['about', 'bodyGoal', 'training'],
    );
    assert.deepEqual(
      onboardingSteps.map((step) => Boolean(step.skippable)),
      [false, false, true],
    );
    // The placeholder health and device setup screens are gone.
    assert.ok(!onboardingSteps.some((step) => /health|device/i.test(step.id)));
  });

  it('starts with no birthday and no goal, so neither can be submitted as a guess', () => {
    const setup = useProfileSetupStore.getState();
    assert.equal(birthdayString(setup), null);
    assert.equal(setup.goal, '');
    assert.equal(canContinueOnboarding('about', { ...setup, name: 'Sam' }), false);
    assert.equal(canContinueOnboarding('bodyGoal', setup), false);
  });

  it('requires a name and a real past birthday on About you', () => {
    const setup = { ...useProfileSetupStore.getState(), dobDay: 20, dobMonth: 11, dobYear: 1998 };
    assert.equal(canContinueOnboarding('about', { ...setup, name: '  ' }), false);
    assert.equal(canContinueOnboarding('about', { ...setup, name: 'Sam' }), true);
    assert.equal(canContinueOnboarding('about', { ...setup, name: 'Sam', dobDay: 31, dobMonth: 2 }), false);
    assert.equal(isValidBirthday(29, 2, 2000), true);
    assert.equal(isValidBirthday(29, 2, 2001), false);
    assert.equal(isValidBirthday(1, 1, new Date().getFullYear() + 1), false);
    assert.equal(isValidBirthday(1, 1, 1919), false);
    assert.equal(isValidBirthday(NaN, 1, 2000), false);
  });

  it('requires in-range height and weight and a chosen goal on Body & goal', () => {
    const setup = { ...useProfileSetupStore.getState(), goal: 'lose' };
    assert.equal(canContinueOnboarding('bodyGoal', setup), true);
    for (const heightCm of [NaN, 0, 119, 231]) {
      assert.equal(canContinueOnboarding('bodyGoal', { ...setup, heightCm }), false);
    }
    for (const weightKg of [NaN, 0, 34, 221]) {
      assert.equal(canContinueOnboarding('bodyGoal', { ...setup, weightKg }), false);
    }
    assert.equal(canContinueOnboarding('training', setup), true);
  });

  it('sends each screen under backend-supported field names', () => {
    const setup = {
      ...useProfileSetupStore.getState(),
      name: '  Sam  ',
      sex: 'female' as const,
      dobYear: 1998,
      dobMonth: 1,
      dobDay: 5,
      heightCm: 165,
      weightKg: 60.5,
      goal: 'strength',
      experience: 'intermediate',
      place: 'home',
      daysPerWeek: 4,
    };
    assert.deepEqual(getStepPayload('about', setup), { name: 'Sam', sex: 'female', dob: '1998-01-05' });
    assert.deepEqual(getStepPayload('bodyGoal', setup), { heightCm: 165, weightKg: 60.5, goal: 'strength' });
    assert.deepEqual(getStepPayload('training', setup), { experience: 'intermediate', place: 'home', daysPerWeek: 4 });
  });
});

describe('resume and existing members', () => {
  it('resumes on the first screen that still needs an answer, whatever older step was saved', () => {
    assert.equal(resumeStepIndex(emptyProfile), 0);
    assert.equal(resumeStepIndex({ ...emptyProfile, name: 'Sam' }), 0);
    const aboutDone = { ...emptyProfile, name: 'Sam', dateOfBirth: '1990-01-01' };
    assert.equal(resumeStepIndex(aboutDone), 1);
    // A member who paused in the old flow after height and weight, but before the goal.
    assert.equal(resumeStepIndex({ ...aboutDone, heightCm: 170, currentWeightKg: 70 }), 1);
    assert.equal(
      resumeStepIndex({ ...aboutDone, heightCm: 170, currentWeightKg: 70, primaryGoal: 'maintain' }),
      2,
    );
  });
});

describe('progressive profile completion', () => {
  it('lists the optional details still missing, each opening the screen that edits it', () => {
    const gaps = profileGaps(emptyProfile);
    assert.equal(gaps.length, PROFILE_GAP_TOTAL);
    assert.deepEqual(
      gaps.map((gap) => [gap.key, gap.route]),
      [
        ['training', 'fitnessPreferences'],
        ['equipment', 'fitnessPreferences'],
        ['duration', 'fitnessPreferences'],
        ['food', 'nutritionPreferences'],
      ],
    );
    const complete = {
      ...emptyProfile,
      experienceLevel: 'beginner',
      preferredWorkoutPlace: 'gym',
      workoutDaysPerWeek: 3,
      preferredWorkoutDurationMin: 45,
      availableEquipment: ['None'],
      dietType: 'none',
    };
    assert.deepEqual(profileGaps(complete), []);
  });

  it('fills only empty preferences from choices made in the workout generator', () => {
    assert.deepEqual(gapFillPatch(emptyProfile, { equipment: ['Dumbbells'], durationMin: 30 }), {
      availableEquipment: ['Dumbbells'],
      preferredWorkoutDurationMin: 30,
    });
    assert.equal(
      gapFillPatch(
        { availableEquipment: ['Barbell'], preferredWorkoutDurationMin: 60 },
        { equipment: ['Dumbbells'], durationMin: 30 },
      ),
      null,
    );
    assert.deepEqual(
      gapFillPatch({ availableEquipment: [], preferredWorkoutDurationMin: 60 }, { equipment: [], durationMin: 30 }),
      null,
    );
  });
});

describe('onboarding errors', () => {
  it('shows the server’s age-eligibility message and a generic one for anything else', () => {
    const refusal = {
      response: {
        data: {
          error: { code: 'AGE_NOT_ELIGIBLE', message: 'You must be at least 18 years old to use this app.' },
        },
      },
    };
    assert.equal(onboardingErrorMessage(refusal, 'fallback'), 'You must be at least 18 years old to use this app.');
    assert.equal(
      onboardingErrorMessage({ response: { data: { error: { code: 'INTERNAL_ERROR', message: 'boom' } } } }, 'fallback'),
      'fallback',
    );
    assert.equal(onboardingErrorMessage(new Error('offline'), 'fallback'), 'fallback');
  });
});
