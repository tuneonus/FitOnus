/**
 * The three onboarding screens. Everything else (equipment, session length, food preferences, health connections)
 * is collected later, where it is used: the Home "Finish your profile" card, Fitness and Nutrition preferences, and
 * the workout generator.
 */
export type OnboardingStepId = 'about' | 'bodyGoal' | 'training';

export const onboardingSteps: {
  id: OnboardingStepId;
  label: string;
  title: string;
  subtitle: string;
  hint: string;
  skippable?: boolean;
}[] = [
  {
    id: 'about',
    label: 'About you',
    title: 'First, let’s meet.',
    subtitle: 'Your coach uses these to personalize your targets.',
    hint: 'Private to you. Edit anytime in your profile.',
  },
  {
    id: 'bodyGoal',
    label: 'Body & goal',
    title: 'Your starting point',
    subtitle: 'Sets your calorie and protein targets.',
    hint: 'A starting point, not a judgment.',
  },
  {
    id: 'training',
    label: 'Training',
    title: 'How do you train?',
    subtitle: 'Helps your coach plan your sessions.',
    hint: 'Not sure yet? Tap Skip and add it later.',
    skippable: true,
  },
];
