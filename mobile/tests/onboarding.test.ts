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

describe('date-of-birth calendar', async () => {
  const cal = await import('../src/features/onboarding/utils/birthday-calendar.ts');
  const today = { year: 2026, month: 11, day: 30 };

  it('lays out a month as full Sunday-first weeks', () => {
    const feb2000 = cal.monthGrid(2000, 2); // 1 Feb 2000 was a Tuesday; 2000 is a leap year
    assert.deepEqual(feb2000[0], [null, null, 1, 2, 3, 4, 5]);
    assert.ok(feb2000.every((week) => week.length === 7));
    assert.equal(feb2000.flat().filter((d) => d !== null).length, 29);
    assert.equal(cal.daysInMonth(2001, 2), 28);
  });

  it('only allows days from 1920 up to today', () => {
    assert.equal(cal.isSelectableBirthday({ year: 2026, month: 11, day: 30 }, today), true);
    assert.equal(cal.isSelectableBirthday({ year: 2026, month: 12, day: 1 }, today), false);
    assert.equal(cal.isSelectableBirthday({ year: 1919, month: 12, day: 31 }, today), false);
    assert.equal(cal.birthYears(today)[0], 2026);
    assert.equal(cal.birthYears(today).at(-1), 1920);
  });

  it('pages months within range and formats the chosen day', () => {
    assert.deepEqual(cal.shiftMonth({ year: 1999, month: 12 }, 1, today), { year: 2000, month: 1 });
    assert.deepEqual(cal.shiftMonth({ year: 2026, month: 11 }, 1, today), { year: 2026, month: 11 });
    assert.deepEqual(cal.shiftMonth({ year: 1920, month: 1 }, -1, today), { year: 1920, month: 1 });
    assert.equal(cal.formatBirthday({ year: 1997, month: 3, day: 14 }), '14 March 1997');
  });
});

describe('Body & goal starting values', async () => {
  const { startingMeasurements, bodyGoalStartingValues } = await import(
    '../src/features/onboarding/utils/onboarding.ts'
  );

  it('starts height and weight at typical values for the chosen gender', () => {
    assert.deepEqual(startingMeasurements('male'), { heightCm: 175, weightKg: 75 });
    assert.deepEqual(startingMeasurements('female'), { heightCm: 160, weightKg: 60 });
    assert.deepEqual(startingMeasurements('unspecified'), { heightCm: 170, weightKg: 70 });
  });

  it('keeps a member’s own valid values and only fills missing or out-of-range ones', () => {
    assert.deepEqual(bodyGoalStartingValues({ sex: 'female', heightCm: 0, weightKg: NaN }), {
      heightCm: 160,
      weightKg: 60,
    });
    assert.deepEqual(bodyGoalStartingValues({ sex: 'female', heightCm: 182, weightKg: 0 }), {
      heightCm: 182,
      weightKg: 60,
    });
    assert.deepEqual(bodyGoalStartingValues({ sex: 'male', heightCm: 168, weightKg: 64.5 }), {
      heightCm: 168,
      weightKg: 64.5,
    });
  });
});
