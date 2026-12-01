import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { Image } from 'expo-image';
import { ChevronRight, Dumbbell, HeartPulse, Moon, Scale, type LucideIcon } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { CardSheen, GlassGradient } from '@/shared/components/glass';
import { useActivityStyles } from '../screens/activity.styles';
import { SLEEP_RECOVERY_ENABLED } from '@/shared/constants/featureFlags';

type Props = {
  workoutLine: string;
  recovery: string;
  sleep: string;
  weight: string;
};

/** Workouts, Recovery, Sleep and Weight & Body entry cards. */
export function ActivityLinks({ workoutLine, recovery, sleep, weight }: Props) {
  const { navigate, switchTab } = useNavigation();
  const { s, u, g: p } = useActivityStyles();
  const chevron = <ChevronRight size={u(14)} color={p.ink} strokeWidth={2.2} style={s.chevronCenter} />;
  const halfChevron = (
    <View style={s.halfChevron}>
      <ChevronRight size={u(14)} color={p.ink} strokeWidth={2.2} />
    </View>
  );

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Workouts. ${workoutLine}`}
        onPress={() => switchTab('train')}
        style={({ pressed }) => [s.workoutsCard, pressed && s.pressed]}
      >
        <CardSheen />
        <Photo source={require('../../../../assets/images/activity-workouts.jpg')} width="40%" />
        <IconBox icon={Dumbbell} bg="#16335E" fg={p.orange} size={u(20)} large />
        <View style={s.linkCopy}>
          <Text style={s.linkTitle}>Workouts</Text>
          <Text style={s.linkBody} numberOfLines={1}>
            {workoutLine}
          </Text>
          <Text style={s.linkBody}>Plans, library and records</Text>
        </View>
        {chevron}
      </Pressable>

      {SLEEP_RECOVERY_ENABLED && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Recovery. ${recovery}`}
          onPress={() => navigate('recovery')}
          style={({ pressed }) => [s.recoveryCard, pressed && s.pressed]}
        >
          <CardSheen />
          <Photo source={require('../../../../assets/images/activity-recovery.jpg')} width="38%" />
          <IconBox icon={HeartPulse} bg="#1F4D35" fg="#3DDC84" size={u(20)} large />
          <View style={s.linkCopy}>
            <Text style={s.linkTitle}>Recovery</Text>
            <Text style={s.linkBody} numberOfLines={1}>
              {recovery}
            </Text>
          </View>
          {chevron}
        </Pressable>
      )}

      <View style={s.halfRow}>
        {SLEEP_RECOVERY_ENABLED && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Sleep. ${sleep}`}
            onPress={() => navigate('sleep')}
            style={({ pressed }) => [s.halfCard, pressed && s.pressed]}
          >
            <GlassGradient stops={[[0, p.tint('#162544'), 1], [1, p.tint('#0F1A30'), 1]]} />
            <Photo source={require('../../../../assets/images/activity-sleep.jpg')} width="56%" fade={p.tint('#162544')} />
            <IconBox icon={Moon} bg="#2A3C7A" fg="#A7B0FF" size={u(17)} filled />
            <View style={s.halfCopy}>
              <Text style={s.linkTitle}>Sleep</Text>
              <Text style={s.linkBody} numberOfLines={2}>
                {sleep}
              </Text>
            </View>
            {halfChevron}
          </Pressable>
        )}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Weight and body. ${weight}`}
          onPress={() => navigate('weight')}
          style={({ pressed }) => [s.halfCard, { borderColor: 'rgba(96, 194, 255, 0.38)' }, pressed && s.pressed]}
        >
          <GlassGradient direction="right" stops={[[0, p.tint('#1C1E28'), 1], [1, p.tint('#1A3D6E'), 1]]} />
          <IconBox icon={Scale} bg="#16335E" fg={p.amber} size={u(17)} />
          <View style={s.halfCopy}>
            <Text style={s.linkTitle} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              Weight & Body
            </Text>
            <Text style={s.linkBody} numberOfLines={2}>
              {weight}
            </Text>
          </View>
          {halfChevron}
        </Pressable>
      </View>
    </>
  );
}

function IconBox({
  icon: Icon,
  bg,
  fg,
  size,
  filled = false,
  large = false,
}: {
  icon: LucideIcon;
  bg: string;
  fg: string;
  size: number;
  filled?: boolean;
  large?: boolean;
}) {
  const { s, g: p } = useActivityStyles();
  return (
    <View style={[large ? s.linkIcon : s.halfIcon, { backgroundColor: p.tint(bg) }]}>
      <Icon size={size} color={p.fg(fg)} strokeWidth={2.2} {...(filled ? { fill: p.fg(fg) } : {})} />
    </View>
  );
}

function Photo({
  source,
  width,
  fade,
}: {
  source: number;
  width: `${number}%`;
  fade?: string;
}) {
  const { s, g: p } = useActivityStyles();
  return (
    <View pointerEvents="none" style={[s.linkPhoto, { width }]}>
      <Image source={source} style={s.fill} contentFit="cover" accessible={false} />
      <GlassGradient direction="right" stops={[[0, fade ?? p.card, 1], [0.4, fade ?? p.card, 0]]} />
    </View>
  );
}
