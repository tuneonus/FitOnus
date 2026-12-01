import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { Image } from 'expo-image';
import {
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Dumbbell,
  Play,
  Sparkles,
  Timer,
  type LucideIcon,
} from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useHoldWhileLeaving } from '@/app/navigation/useHoldWhileLeaving';
import { usePlannedWorkout } from '@/features/workouts/hooks/use-planned-workout';
import { useWorkoutStore } from '@/features/workouts/store/workoutStore';
import { useHomeStyles } from '../screens/home.styles';
import { GlassGradient, PillGradient } from '@/shared/components/glass';
import { darkGlassTheme } from '@/shared/theme/glass';

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** Today's planned session with the same start / resume / summary flow as the Training screen's TrainingPlanCard. */
export function TodayWorkout() {
  usePlannedWorkout();
  const { navigate } = useNavigation();
  const { s: styles, u } = useHomeStyles();
  // Always the dark palette: this is a dark photo card in both themes (see home.styles).
  const g = darkGlassTheme;
  const plannedSession = useWorkoutStore((s) => s.plannedSession);
  // Starting a session flips the status at once; keep the card as it was until Home has slid out of view.
  const [todayStatus, holdStatus] = useHoldWhileLeaving(useWorkoutStore((s) => s.todayStatus));
  const startSession = useWorkoutStore((s) => s.startSession);
  const lastCompleted = useWorkoutStore((s) => s.lastCompleted);
  const completed = todayStatus === 'completed' && lastCompleted !== null;
  const inProgress = todayStatus === 'inProgress';
  const exerciseCount = plannedSession?.exercises?.length ?? 0;
  const hasExercises = exerciseCount > 0;

  const title = completed
    ? lastCompleted.title
    : hasExercises || inProgress
      ? (plannedSession?.title ?? 'Workout Plan')
      : 'Ready to train?';
  // The last word of the title is set in the accent colour, as in the approved mockup ("Full Body / Strength").
  const words = title.trim().split(/\s+/);
  const titleLead = words.slice(0, -1).join(' ');
  const titleAccent = words[words.length - 1] ?? '';
  const description = completed
    ? 'Session logged. Great work today!'
    : hasExercises && plannedSession
      ? plannedSession.focus.trim() || `${exerciseCount} exercises picked for today.`
      : 'Build a session for your time and energy.';
  const stats: { icon: LucideIcon; value: string; label: string }[] = completed
    ? [
        { icon: Timer, value: `${lastCompleted.durationMin} min`, label: 'Duration' },
        { icon: Dumbbell, value: String(lastCompleted.sets), label: 'Sets' },
        ...(lastCompleted.volumeKg > 0
          ? [{ icon: BarChart3, value: `${Math.round(lastCompleted.volumeKg)} kg`, label: 'Volume' }]
          : []),
      ]
    : hasExercises && plannedSession
      ? [
          { icon: Timer, value: `${plannedSession.durationMin} min`, label: 'Duration' },
          ...(plannedSession.intensity
            ? [{ icon: BarChart3, value: capitalize(plannedSession.intensity), label: 'Difficulty' }]
            : []),
          { icon: Dumbbell, value: String(exerciseCount), label: 'Exercises' },
        ]
      : [];
  const action = completed
    ? 'View Summary'
    : inProgress
      ? 'Resume Workout'
      : hasExercises
        ? 'Start Workout'
        : 'Build a Workout';

  const onStart = () => {
    if (completed) return navigate('workoutComplete');
    if (inProgress) return navigate('activeWorkout');
    if (!hasExercises) return navigate('workoutGenerator');
    holdStatus();
    startSession();
    navigate('activeWorkout');
  };
  const cover = !completed ? plannedSession?.coverImageUrl : null;
  const ActionIcon = completed ? CheckCircle2 : hasExercises || inProgress ? Play : Sparkles;

  return (
    <View style={styles.workout}>
      {/* Photo on the right, so the person sits beside the copy; its left part fades gradually into the card. */}
      <View pointerEvents="none" style={styles.workoutPhoto}>
        <Image
          // Default: the high-res athlete on a dark navy backdrop (shared with Login), which blends into this card.
          source={cover ? { uri: cover } : require('../../../../assets/images/login-athlete.png')}
          style={styles.fill}
          contentFit="cover"
          // The athlete stands on the right of the default photo; plan covers are centred.
          contentPosition={cover ? 'center' : 'right'}
          accessible={false}
        />
        <GlassGradient
          direction="right"
          stops={[
            // Long eased fade in small steps: the photo dissolves into the card with no visible edge, and only a
            // faint tint is left by the time it reaches the face.
            [0, g.card, 1],
            [0.1, g.card, 0.94],
            [0.2, g.card, 0.8],
            [0.3, g.card, 0.58],
            [0.4, g.card, 0.34],
            [0.5, g.card, 0.15],
            [0.6, g.card, 0.05],
            [0.68, g.card, 0],
          ]}
        />
      </View>
      {/* Darkens the bottom so the stats and button read over the photo. */}
      <View pointerEvents="none" style={styles.fill}>
        <GlassGradient
          stops={[
            [0.6, g.card, 0],
            [1, g.card, 0.8],
          ]}
        />
      </View>

      <View style={styles.workoutTop}>
        <View style={styles.eyebrowPill}>
          {completed ? (
            <CheckCircle2 size={u(11)} color={g.onAccent} strokeWidth={2.4} />
          ) : (
            <CalendarDays size={u(11)} color={g.onAccent} strokeWidth={2.4} />
          )}
          <Text style={styles.eyebrow}>{completed ? 'Session Complete' : 'Today’s Workout'}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Customize your workout plan"
          onPress={() => navigate('workoutPlan')}
          hitSlop={u(10)}
          style={({ pressed }) => [styles.chevron, pressed && styles.pressed]}
        >
          <ChevronRight size={u(14)} strokeWidth={2.4} color={g.ink} />
        </Pressable>
      </View>

      <View style={styles.workoutCopy}>
        <Text accessibilityRole="header" style={styles.workoutTitle} numberOfLines={3}>
          {titleLead ? `${titleLead}\n` : ''}
          <Text style={{ color: g.amberText }}>{titleAccent}</Text>
        </Text>
        <Text style={styles.workoutMeta} numberOfLines={2}>
          {description}
        </Text>
      </View>

      {stats.length > 0 ? (
        <View style={styles.workoutStats}>
          {stats.map((stat) => (
            <View key={stat.label} style={styles.workoutStat}>
              <stat.icon size={u(14)} color={g.amber} strokeWidth={2.2} />
              <View style={styles.workoutStatCopy}>
                <Text style={styles.workoutStatValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                  {stat.value}
                </Text>
                <Text style={styles.workoutStatLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                  {stat.label}
                </Text>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        onPress={onStart}
        style={({ pressed }) => [styles.startButton, pressed && styles.pressed]}
      >
        <PillGradient from={g.amberLight} to={g.orange} />
        <ActionIcon
          size={u(14)}
          color={g.onAccent}
          fill={ActionIcon === Play ? g.onAccent : 'none'}
          strokeWidth={2.4}
        />
        <Text style={styles.startText}>{action}</Text>
      </Pressable>
    </View>
  );
}
