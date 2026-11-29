import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { Image } from 'expo-image';
import { ChevronRight, Dumbbell, Play } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { usePlannedWorkout } from '@/features/workouts/hooks/use-planned-workout';
import { useWorkoutStore } from '@/features/workouts/store/workoutStore';
import { useHomeStyles } from '../screens/home.styles';
import { GlassGradient, PillGradient } from '@/shared/components/glass';

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** Today's planned session with the same start / resume / summary flow as the Training screen's TrainingPlanCard. */
export function TodayWorkout() {
  usePlannedWorkout();
  const { navigate } = useNavigation();
  const { s: styles, u, g } = useHomeStyles();
  const plannedSession = useWorkoutStore((s) => s.plannedSession);
  const todayStatus = useWorkoutStore((s) => s.todayStatus);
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
  const meta = completed
    ? `${lastCompleted.durationMin} min • ${lastCompleted.sets} sets logged`
    : hasExercises && plannedSession
      ? [
          plannedSession.intensity ? capitalize(plannedSession.intensity) : null,
          `${plannedSession.durationMin} min`,
          `${exerciseCount} exercises`,
        ]
          .filter(Boolean)
          .join(' • ')
      : 'Build a session for your time and energy';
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
    startSession();
    navigate('activeWorkout');
  };
  const cover = !completed ? plannedSession?.coverImageUrl : null;

  return (
    <View style={styles.workout}>
      <View pointerEvents="none" style={styles.workoutPhoto}>
        <Image
          source={cover ? { uri: cover } : require('../../../../assets/images/home-workout.jpg')}
          style={styles.fill}
          contentFit="cover"
          accessible={false}
        />
        <GlassGradient
          direction="right"
          stops={[
            [0, g.card, 1],
            [0.3, g.card, 0],
          ]}
        />
      </View>
      <View style={styles.workoutCopy}>
        <View style={styles.eyebrowRow}>
          <Dumbbell size={u(13)} color={g.amber} strokeWidth={2.4} />
          <Text style={styles.eyebrow}>{completed ? 'Session Complete' : 'Today’s Workout'}</Text>
        </View>
        <Text accessibilityRole="header" style={styles.workoutTitle} numberOfLines={2}>
          {title}
        </Text>
        <Text style={styles.workoutMeta} numberOfLines={2}>
          {meta}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={onStart}
          style={({ pressed }) => [styles.startButton, pressed && styles.pressed]}
        >
          <PillGradient from={g.amberLight} to={g.orange} />
          <Play size={u(10)} color={g.onAccent} fill={g.onAccent} />
          <Text style={styles.startText}>{action}</Text>
        </Pressable>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Customize your workout plan"
        onPress={() => navigate('workoutPlan')}
        style={({ pressed }) => [styles.chevron, pressed && styles.pressed]}
      >
        <ChevronRight size={u(12)} strokeWidth={2.4} color={g.ink} />
      </Pressable>
    </View>
  );
}
