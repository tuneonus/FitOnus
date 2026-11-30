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
    title: 'Where are you starting?',
    subtitle: 'An estimate is fine. This sets your daily calorie and protein targets.',
    hint: 'A starting point, not a judgment.',
  },
  {
    id: 'training',
    label: 'Training',
    title: 'How do you like to train?',
    subtitle: 'Helps your coach plan sessions you can keep up with.',
    hint: 'Not sure yet? Skip for now and add it later.',
    skippable: true,
  },
];
