import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { Image } from 'expo-image';
import { CalendarDays, CircleCheck, Dumbbell, List, Play } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useHoldWhileLeaving } from '@/app/navigation/useHoldWhileLeaving';
import { GlassBar, GlassGradient, PillGradient } from '@/shared/components/glass';
import { usePlannedWorkout } from '../hooks/use-planned-workout';
import { useWorkoutStore } from '../store/workoutStore';
import { WorkoutCover } from './workout-cover';
import { useTrainingStyles } from '../screens/training.styles';

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The Training screen's planned / in-progress / completed session card. */
export function TrainingPlanCard() {
  usePlannedWorkout();
  const { s, u, g: p } = useTrainingStyles();
  const { navigate } = useNavigation();
  const plannedSession = useWorkoutStore((st) => st.plannedSession);
  // Starting a session flips the status at once; keep the card as it was until Training has slid out of view.
  const [todayStatus, holdStatus] = useHoldWhileLeaving(useWorkoutStore((st) => st.todayStatus));
  const startSession = useWorkoutStore((st) => st.startSession);
  const getExerciseById = useWorkoutStore((st) => st.getExerciseById);
  const lastCompleted = useWorkoutStore((st) => st.lastCompleted);
  const active = useWorkoutStore((st) => st.active);
  const currentIndex = useWorkoutStore((st) => st.currentIndex);
  const completed = todayStatus === 'completed' && lastCompleted !== null;
  const inProgress = todayStatus === 'inProgress';
  const exerciseCount = plannedSession?.exercises?.length ?? 0;
  const hasExercises = exerciseCount > 0;
  const empty = !completed && !inProgress && !hasExercises;

  const status = completed
    ? { text: 'SESSION COMPLETE', color: p.green, icon: CircleCheck }
    : inProgress
      ? { text: 'IN PROGRESS', color: p.amber, icon: Play }
      : empty
        ? { text: 'NO WORKOUT PLANNED', color: p.muted, icon: Dumbbell }
        : { text: 'WORKOUT PLAN', color: p.amber, icon: Dumbbell };
  const StatusIcon = status.icon;

  const title = completed
    ? lastCompleted.title
    : empty
      ? 'Ready to train?'
      : [plannedSession?.title ?? 'Workout Plan', plannedSession?.intensity ? capitalize(plannedSession.intensity) : null]
          .filter(Boolean)
          .join(' · ');

  // The exercise to show under the title: the current one while training, else the first planned one.
  const current = inProgress ? active[currentIndex] : undefined;
  const planned = plannedSession?.exercises?.[0];
  const exerciseId = current?.exerciseId ?? planned?.exerciseId;
  const exerciseName = exerciseId ? getExerciseById(exerciseId)?.name || 'Exercise' : null;
  const exerciseSets = current
    ? `${current.sets.length} × ${current.targetReps}`
    : planned
      ? `${planned.sets} × ${planned.reps}`
      : '';
  const totalSets = active.reduce((sum, ex) => sum + ex.sets.length, 0);
  const doneSets = active.reduce((sum, ex) => sum + ex.sets.filter((set) => set.done || set.isCompleted).length, 0);

  const action = completed ? 'View Summary' : inProgress ? 'Resume Workout' : hasExercises ? 'Start Workout' : 'Build a Workout';
  const onPrimary = () => {
    if (completed) return navigate('workoutComplete');
    if (inProgress) return navigate('activeWorkout');
    if (!hasExercises) return navigate('workoutGenerator');
    holdStatus();
    startSession();
    navigate('activeWorkout');
  };

  return (
    <View style={s.plan}>
      <GlassGradient
        direction="diagonal"
        stops={[
          [0, p.cardTop, 1],
          [1, p.card, 1],
        ]}
      />
      <View pointerEvents="none" style={s.planArt}>
        <Image
          source={require('../../../../assets/images/training-dumbbells.jpg')}
          style={s.fill}
          contentFit="cover"
          accessible={false}
        />
        <GlassGradient direction="right" stops={[[0, p.cardTop, 1], [0.45, p.cardTop, 0]]} />
        <GlassGradient stops={[[0.55, p.card, 0], [1, p.card, 1]]} />
      </View>

      {!completed && !empty ? <WorkoutCover uri={plannedSession?.coverImageUrl} style={s.cover} /> : null}

      <View style={s.planCopy}>
        <View style={[s.status, { borderColor: `${status.color}66`, backgroundColor: `${status.color}1F` }]}>
          <StatusIcon size={u(11)} color={status.color} strokeWidth={2.6} />
          <Text style={[s.statusText, { color: p.fg(status.color) }]}>{status.text}</Text>
        </View>
        <Text accessibilityRole="header" style={s.planTitle}>
          {title}
        </Text>
        <View style={s.planMeta}>
          {completed ? (
            <Text style={s.planMetaText}>
              {lastCompleted.durationMin} min · {lastCompleted.sets} sets logged
            </Text>
          ) : empty ? (
            <Text style={s.planMetaText}>Build a session that fits your time, energy and equipment today.</Text>
          ) : (
            <>
              <CalendarDays size={u(13)} color={p.ink} strokeWidth={2} />
              <Text style={s.planMetaText}>{plannedSession?.durationMin ?? 0} min plan</Text>
              <View style={s.metaDivider} />
              <Dumbbell size={u(13)} color={p.ink} strokeWidth={2} />
              <Text style={s.planMetaText}>
                {exerciseCount} {exerciseCount === 1 ? 'exercise' : 'exercises'}
                {inProgress ? ' (in progress)' : ''}
              </Text>
            </>
          )}
        </View>
      </View>

      {!completed && exerciseName ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`View ${exerciseName}, ${exerciseSets}`}
          onPress={() => exerciseId && navigate('exerciseDetail', { id: exerciseId })}
          style={({ pressed }) => [s.exercise, pressed && s.pressed]}
        >
          <View style={s.exerciseRow}>
            <Text style={s.exerciseName} numberOfLines={1}>
              {exerciseName}
            </Text>
            <Text style={s.exerciseSets}>{exerciseSets}</Text>
          </View>
          {inProgress && totalSets > 0 ? (
            <GlassBar value={doneSets / totalSets} color={p.amber} style={s.progress} />
          ) : null}
        </Pressable>
      ) : null}

      <View style={s.planActions}>
        <Pressable
          accessibilityRole="button"
          onPress={onPrimary}
          style={({ pressed }) => [s.primary, pressed && s.pressed]}
        >
          <PillGradient from={p.amberLight} to={p.orange} />
          {completed ? (
            <CircleCheck size={u(15)} color={p.onAccent} strokeWidth={2.4} />
          ) : (
            <Play size={u(14)} color={p.onAccent} fill={p.onAccent} />
          )}
          <Text style={s.primaryText} numberOfLines={1}>
            {action}
          </Text>
        </Pressable>
        {empty ? null : (
          <Pressable
            accessibilityRole="button"
            onPress={() => navigate('workoutPlan')}
            style={({ pressed }) => [s.secondary, pressed && s.pressed]}
          >
            <List size={u(15)} color={p.ink} strokeWidth={2.2} />
            <Text style={s.secondaryText} numberOfLines={1}>
              View Plan
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}
