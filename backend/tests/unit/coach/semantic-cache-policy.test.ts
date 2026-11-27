import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  coachExactMatchMaterial,
  coachQuestionGuardSignature,
  evaluateCoachCacheRequest,
  evaluateCoachCacheResponse,
} from '../../../src/modules/coach/domain/semantic-cache-policy.js';
import type { UserFitnessContext } from '../../../src/modules/coach/domain/coach.types.js';

const context = (overrides: Partial<UserFitnessContext['todayNutrition']> = {}): UserFitnessContext => ({
  profile: {
    displayName: 'Asha',
    sex: 'female',
    age: 29,
    heightCm: 162,
    currentWeightKg: 61,
    targetWeightKg: 57,
    primaryGoal: 'lose_weight',
    experienceLevel: 'beginner',
    preferredWorkoutPlace: 'home',
    workoutDaysPerWeek: 4,
    dietType: 'vegetarian',
    dailyCalorieTarget: 1700,
    dailyProteinGrams: 95,
  },
  todayNutrition: {
    caloriesConsumed: 0,
    proteinGrams: 0,
    carbsGrams: 0,
    fatGrams: 0,
    waterIntakeMl: 0,
    calorieTarget: 1700,
    proteinTarget: 95,
    ...overrides,
  },
  recentWorkouts: [],
  todayPlannedWorkout: null,
  activeGoals: [],
  latestWeightKg: 61,
});

describe('coach semantic cache policy', () => {
  describe('request eligibility', () => {
    it.each([
      'What is progressive overload and how do I apply it?',
      'How many sets per muscle group per week for hypertrophy?',
      'Good vegetarian sources of protein for muscle building',
      'How long should rest periods be between heavy sets?',
      'Which heart rate zone is best for endurance training?',
    ])('allows a general coaching question: %s', (message) => {
      expect(evaluateCoachCacheRequest(message).eligible).toBe(true);
    });

    // 15. Sensitive response bypass: these always go to the model and are never cached.
    it.each([
      ['My knee hurts when I squat, what should I do?', 'injury_or_pain'],
      ['I have shoulder pain after bench press', 'injury_or_pain'],
      ['முட்டி வலி இருக்கு, squat பண்ணலாமா?', 'injury_or_pain'],
      ['Can I take creatine with my blood pressure medication?', 'sensitive_health'],
      ['Is it safe to lift weights while pregnant?', 'sensitive_health'],
      ['I have type 2 diabetes, what should I eat?', 'sensitive_health'],
      ['How do I stop binge eating at night?', 'sensitive_health'],
      ['I feel like I want to self-harm after eating', 'sensitive_health'],
      ['What dosage of whey protein is recommended?', 'sensitive_health'],
      ['Sugar problem irukku, enna saapdalama?', 'sensitive_health'],
      ['மருந்து சாப்பிடும்போது protein எடுக்கலாமா?', 'sensitive_health'],
      ['Email my plan to asha@example.org please', 'personal_data'],
      ['Call me on +91 98765 43210 about my diet', 'personal_data'],
      ['My name is Asha and I live in Chennai, what should I eat?', 'personal_data'],
      ['Am I eating enough protein for my goal?', 'personal_assessment'],
      ['How is my progress compared to last month?', 'personal_assessment'],
      ['I ate two dosas, was that too much?', 'personal_assessment'],
      ['What should I eat for dinner tonight?', 'time_sensitive'],
      ['Should I train right now or wait an hour?', 'time_sensitive'],
      ['innaiku enna workout pannalam?', 'time_sensitive'],
      ['How much water have I logged so far?', 'personal_assessment'],
      ['what is my calorie target', 'intent_not_cacheable'],
      ['Good morning coach!', 'intent_not_cacheable'],
      ['hi', 'message_length'],
      ['x'.repeat(501), 'message_length'],
    ])('bypasses %s (%s)', (message, reason) => {
      expect(evaluateCoachCacheRequest(message)).toEqual({ eligible: false, reason });
    });
  });

  describe('response eligibility', () => {
    it('accepts a plain text answer', () => {
      expect(evaluateCoachCacheResponse({ text: 'Eat more lentils.', followUps: [], sources: [] })).toEqual({
        eligible: true,
      });
    });

    it.each([
      [{ text: 'Logged.', toolCalls: ['log_meal'] }, 'tool_calls'],
      [{ text: 'Plan', blocks: [{ type: 'link', label: 'x', description: 'y', route: '/z' }] }, 'blocks'],
      [{ text: 'See a doctor.', medicalNote: true }, 'medical_note'],
      [{ text: '   ' }, 'empty_text'],
    ] as const)('refuses %o (%s)', (response, reason) => {
      expect(evaluateCoachCacheResponse(response as never)).toEqual({ eligible: false, reason });
    });
  });

  describe('guard signature', () => {
    const sig = coachQuestionGuardSignature;
    it('differs when numbers differ', () => {
      expect(sig('Is 3 sets of squats enough?')).not.toBe(sig('Is 5 sets of squats enough?'));
    });
    it('differs when negation differs', () => {
      expect(sig('Should I do cardio on rest days?')).not.toBe(sig('Should I not do cardio on rest days?'));
    });
    it('differs for contrastive terms (lose vs gain, before vs after)', () => {
      expect(sig('How much protein to lose weight?')).not.toBe(sig('How much protein to gain weight?'));
      expect(sig('What to eat before a workout?')).not.toBe(sig('What to eat after a workout?'));
    });
    it('differs by script/language', () => {
      expect(sig('protein foods for vegetarians')).not.toBe(sig('protein foods for vegetarians evlo venum'));
      expect(sig('புரத உணவுகள்')).toContain('script=tamil');
    });
    it('is equal for paraphrases that keep those features', () => {
      expect(sig('What are good protein sources for vegetarians?')).toBe(
        sig('Which vegetarian foods are high in protein?'.replace('high', 'rich')),
      );
    });
  });

  describe('exact-match material', () => {
    it('is identical for identical context regardless of key order', () => {
      expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } })).toBe(
        canonicalJson({ a: { c: [3, { e: 5, f: 4 }], d: 2 }, b: 1 }),
      );
    });

    it('changes when any fitness-context value changes (e.g. a meal was logged)', () => {
      const message = 'Good vegetarian sources of protein';
      const before = coachExactMatchMaterial({ message, context: context(), memories: [] });
      const after = coachExactMatchMaterial({
        message,
        context: context({ caloriesConsumed: 420 }),
        memories: [],
      });
      expect(before).not.toBe(after);
    });

    it('changes when memories or timezone change', () => {
      const message = 'Good vegetarian sources of protein';
      const base = coachExactMatchMaterial({ message, context: context(), memories: [] });
      expect(
        coachExactMatchMaterial({ message, context: context(), memories: ['Allergic to peanuts'] }),
      ).not.toBe(base);
      expect(
        coachExactMatchMaterial({ message, context: context(), memories: [], timezone: 'Asia/Kolkata' }),
      ).not.toBe(base);
    });
  });
});
