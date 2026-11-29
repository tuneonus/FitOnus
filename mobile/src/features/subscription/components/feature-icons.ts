import { Camera, Dumbbell, MessageSquare, Mic, Sparkles, type LucideIcon } from 'lucide-react-native';

/** Icon tile per AI feature code (dark tints; adapted for light mode by the glass theme). */
const FEATURE_ICONS: Record<string, { icon: LucideIcon; color: string; tint: string }> = {
  coach_chat: { icon: MessageSquare, color: '#3DA9F5', tint: '#16335E' },
  voice_meal: { icon: Mic, color: '#A98BFA', tint: '#2B1F57' },
  meal_photo: { icon: Camera, color: '#2ED47A', tint: '#15402B' },
  workout_generator: { icon: Dumbbell, color: '#FF9414', tint: '#4A2E12' },
};

const FALLBACK = { icon: Sparkles, color: '#FFB21E', tint: '#4A2E12' };

export function featureIcon(feature: string) {
  return FEATURE_ICONS[feature] ?? FALLBACK;
}
