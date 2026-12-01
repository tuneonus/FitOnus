import React, { useMemo } from 'react';
import { View, Text, Pressable } from 'react-native';
import { CalendarCheck, Check, ChevronRight, Dumbbell, Timer } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useProfile } from '@/features/profile/hooks/use-profile';
import { useWorkoutStore } from '@/features/workouts/store/workoutStore';
import { CardSheen, GlassBar } from '@/shared/components/glass';
import { useHomeStyles } from '../screens/home.styles';
import { weekTraining } from '../utils/home-trends';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Monday–Sunday training days against the profile's days-per-week goal. Reads the session history AppShell loads at
 * sign-in; `date` (Home's local day) recomputes the week after midnight.
 */
export function ThisWeek({ date }: { date: string }) {
  const { navigate } = useNavigation();
  const { s: styles, u, g } = useHomeStyles();
  const history = useWorkoutStore((s) => s.history);
  const { data: profile } = useProfile();
  const week = useMemo(() => {
    const [y, m, d] = date.split('-').map(Number);
    return weekTraining(history, new Date(y!, m! - 1, d!, 12));
  }, [history, date]);
  const goal =
    profile?.workoutDaysPerWeek && profile.workoutDaysPerWeek > 0
      ? profile.workoutDaysPerWeek
      : null;
  const left = goal === null ? 0 : Math.max(0, goal - week.activeDays);
  const note =
    goal !== null
      ? left === 0
        ? 'Weekly goal reached. Great consistency!'
        : `${plural(left, 'more day')} to hit your weekly goal.`
      : week.activeDays > 0
        ? 'Keep the momentum going.'
        : 'Your first session this week is waiting.';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`This week: ${plural(week.activeDays, 'day')} trained${goal ? ` of ${goal}` : ''}. Open workout history`}
      onPress={() => navigate('workoutHistory')}
      style={({ pressed }) => [styles.trendCard, pressed && styles.pressed]}
    >
      <CardSheen />
      <View style={styles.cardHeader}>
        <CalendarCheck size={u(17)} color={g.amber} strokeWidth={2.2} />
        <Text style={styles.cardTitle}>This Week</Text>
        <View style={styles.link}>
          <Text style={styles.linkText}>History</Text>
          <ChevronRight size={u(12)} color={g.muted} strokeWidth={2.4} />
        </View>
      </View>

      <View style={styles.trendBody}>
        <View style={styles.trendLead}>
          <Text style={styles.trendValue}>
            {week.activeDays}
            {goal !== null ? <Text style={styles.trendValueSoft}> / {goal}</Text> : null}
          </Text>
          <Text style={styles.trendCaption}>days trained</Text>
        </View>
        <View style={styles.weekDays}>
          {week.days.map((day) => (
            <View
              key={day.key}
              style={styles.weekDay}
              accessible
              accessibilityLabel={`${day.name}${day.isToday ? ', today' : ''}: ${day.trained ? 'trained' : day.isFuture ? 'ahead' : 'rest'}`}
            >
              <Text style={[styles.weekLetter, day.isToday && styles.weekLetterToday]}>
                {day.letter}
              </Text>
              <View
                style={[
                  styles.weekDot,
                  day.trained
                    ? styles.weekDotDone
                    : day.isToday
                      ? styles.weekDotToday
                      : day.isFuture
                        ? styles.weekDotAhead
                        : styles.weekDotMissed,
                ]}
              >
                {day.trained ? <Check size={u(12)} color={g.onAccent} strokeWidth={3} /> : null}
              </View>
            </View>
          ))}
        </View>
      </View>

      {goal !== null ? (
        <GlassBar value={week.activeDays / goal} color={g.amber} style={styles.weightBar} />
      ) : null}
      <Text style={styles.trendNote}>{note}</Text>
      {week.sessions > 0 ? (
        <View style={styles.trendChips}>
          <View style={styles.trendChip}>
            <Dumbbell size={u(12)} color={g.fg(g.green)} strokeWidth={2.4} />
            <Text style={styles.trendChipText}>{plural(week.sessions, 'workout')}</Text>
          </View>
          <View style={styles.trendChip}>
            <Timer size={u(12)} color={g.fg(g.blue)} strokeWidth={2.4} />
            <Text style={styles.trendChipText}>{week.minutes} min</Text>
          </View>
        </View>
      ) : null}
    </Pressable>
  );
}
