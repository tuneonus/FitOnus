import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { Image } from 'expo-image';
import {
  Activity,
  Apple,
  ArrowRight,
  BookMarked,
  ChartNoAxesColumn,
  Dumbbell,
  Goal,
  HeartPulse,
  Moon,
  Scale,
  ShieldCheck,
  Sparkles,
  Utensils,
  type LucideIcon,
} from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useHealthStore } from '@/features/health-integration/store/healthStore';
import { useMemoryStore } from '@/features/ai-memory/store/memoryStore';
import { CardSheen, GlassGradient } from '@/shared/components/glass';
import { WEARABLES_ENABLED } from '@/shared/constants/featureFlags';
import { welcomePrompts } from '../data/conversationsMock';
import { useCoachStyles } from '../screens/coach.styles';

type Topic = {
  icon: LucideIcon;
  tint: string;
  filled: boolean;
  from: string;
  to: string;
  border: string;
  art: number;
};

const TOPICS: Record<string, Topic> = {
  Recovery: {
    icon: Moon,
    tint: '#B49CFF',
    filled: true,
    from: '#2B1F57',
    to: '#181433',
    border: 'rgba(150, 120, 255, 0.45)',
    art: require('../../../../assets/images/coach-recovery.jpg'),
  },
  Training: {
    icon: Dumbbell,
    tint: '#FF9414',
    filled: false,
    from: '#4A2E12',
    to: '#22180F',
    border: 'rgba(255, 160, 60, 0.45)',
    art: require('../../../../assets/images/coach-training.jpg'),
  },
  Nutrition: {
    icon: Apple,
    tint: '#4CD964',
    filled: true,
    from: '#15402B',
    to: '#0E2318',
    border: 'rgba(60, 200, 120, 0.45)',
    art: require('../../../../assets/images/coach-nutrition.jpg'),
  },
  Progress: {
    icon: ChartNoAxesColumn,
    tint: '#3DA9F5',
    filled: false,
    from: '#16335E',
    to: '#0E1D37',
    border: 'rgba(70, 150, 255, 0.45)',
    art: require('../../../../assets/images/coach-progress.jpg'),
  },
};

const TRY_ASKING: { label: string; icon: LucideIcon; muted?: boolean }[] = [
  { label: 'Plan my week', icon: Goal },
  { label: 'Analyze my progress', icon: ChartNoAxesColumn },
  { label: 'Suggest a meal', icon: Utensils },
  { label: 'Improve my sleep', icon: Moon, muted: true },
];

/** The empty-conversation screen: what the coach can see, topic questions and quick prompts. */
export function CoachWelcome({ onAsk }: { onAsk: (q: string) => void }) {
  const { navigate } = useNavigation();
  const { s, u, g: p } = useCoachStyles();
  const status = useHealthStore((st) => st.status);
  const memoryCount = useMemoryStore((st) => (st.enabled ? st.items.length : 0));
  const hasDevice =
    WEARABLES_ENABLED && (status === 'synced' || status === 'offline' || status === 'error');
  const access: { label: string; icon: LucideIcon }[] = [
    ...(hasDevice
      ? [
          { label: 'Sleep', icon: Moon },
          { label: 'HRV', icon: Activity },
          { label: 'Heart rate', icon: HeartPulse },
        ]
      : []),
    { label: 'Workouts', icon: Dumbbell },
    { label: 'Meals', icon: Utensils },
    { label: 'Weight', icon: Scale },
    { label: `${memoryCount} ${memoryCount === 1 ? 'Memory' : 'Memories'}`, icon: BookMarked },
  ];
  const rows = [welcomePrompts.slice(0, 2), welcomePrompts.slice(2, 4)];

  return (
    <View style={s.sections}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Your coach can see ${access.map((a) => a.label).join(', ')}`}
        onPress={() =>
          navigate(hasDevice ? 'aiMemory' : WEARABLES_ENABLED ? 'healthIntegration' : 'aiMemory')
        }
        style={({ pressed }) => [s.access, pressed && s.pressed]}
      >
        <CardSheen />
        <View style={s.accessLabel}>
          <ShieldCheck size={u(14)} color={p.muted} />
          <Text style={s.accessLabelText}>Your coach can see</Text>
        </View>
        {access.map(({ label, icon: Icon }) => (
          <View key={label} style={s.chip}>
            <Icon size={u(12)} color={p.ink} strokeWidth={2.1} />
            <Text style={s.chipText}>{label}</Text>
          </View>
        ))}
        {!hasDevice && WEARABLES_ENABLED ? (
          <Text style={s.accessHint}>Connect a device to unlock recovery and sleep answers →</Text>
        ) : null}
      </Pressable>

      <Text accessibilityRole="header" style={s.sectionTitle}>
        Quick Questions
      </Text>
      <View style={s.grid}>
        {rows.map((row, r) => (
          <View key={r} style={s.gridRow}>
            {row.map((group) => {
              const topic = TOPICS[group.topic] ?? TOPICS.Progress!;
              const Icon = topic.icon;
              return (
                <View key={group.topic} style={[s.topic, { borderColor: topic.border }]}>
                  <GlassGradient
                    direction="diagonal"
                    stops={[
                      [0, p.tint(topic.from), 1],
                      [1, p.tint(topic.to), 1],
                    ]}
                  />
                  <View pointerEvents="none" style={s.topicArt}>
                    <Image source={topic.art} style={s.fill} contentFit="cover" accessible={false} />
                    <GlassGradient
                      direction="right"
                      stops={[
                        [0, p.tint(topic.from), 1],
                        [0.55, p.tint(topic.from), 0],
                      ]}
                    />
                    <GlassGradient
                      stops={[
                        [0.55, p.tint(topic.from), 0],
                        [1, p.tint(topic.from), 1],
                      ]}
                    />
                  </View>
                  <View style={s.topicHeader}>
                    <Icon
                      size={u(18)}
                      color={p.fg(topic.tint)}
                      strokeWidth={2.4}
                      {...(topic.filled ? { fill: p.fg(topic.tint) } : {})}
                    />
                    <Text accessibilityRole="header" style={s.topicTitle} numberOfLines={1}>
                      {group.topic}
                    </Text>
                  </View>
                  <View style={s.topicList}>
                    {group.questions.map((q, i) => (
                      <React.Fragment key={q}>
                        {i > 0 ? <View style={s.topicDivider} /> : null}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Ask: ${q}`}
                          onPress={() => onAsk(q)}
                          style={({ pressed }) => [s.topicRow, pressed && s.pressed]}
                        >
                          <Text style={s.topicQuestion}>{q}</Text>
                          <ArrowRight size={u(12)} color={p.ink} strokeWidth={2} />
                        </Pressable>
                      </React.Fragment>
                    ))}
                  </View>
                </View>
              );
            })}
          </View>
        ))}
      </View>

      <View style={s.tryCard}>
        <CardSheen />
        <View style={s.tryHeader}>
          <Sparkles size={u(15)} color={p.amber} />
          <Text accessibilityRole="header" style={s.tryTitle}>
            Try asking...
          </Text>
        </View>
        <View style={s.tryChips}>
          {TRY_ASKING.map(({ label, icon: Icon, muted }) => (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityLabel={`Ask: ${label}`}
              onPress={() => onAsk(label)}
              style={({ pressed }) => [s.tryChip, pressed && s.pressed]}
            >
              <Icon size={u(13)} color={muted ? p.muted : p.amber} strokeWidth={2.2} />
              <Text style={s.chipText}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </View>
  );
}
