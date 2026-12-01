import React, { useEffect } from 'react';
import { View, Text, Pressable, StatusBar } from 'react-native';
import Animated from 'react-native-reanimated';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowRight,
  BookOpen,
  CalendarPlus,
  ChartNoAxesColumn,
  ChevronRight,
  Clock,
  Dumbbell,
  Flame,
  History,
  Layers,
  Sparkles,
  Trophy,
  type LucideIcon,
} from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { useTabBarScroll } from '@/app/navigation/TabBarScroll';
import { CardSheen, GlassGradient, GlassHeader, PillGradient, tabBarClearance } from '@/shared/components/glass';
import { TrainingPlanCard } from '../components/TrainingPlanCard';
import { useWorkoutStore } from '../store/workoutStore';
import { useTrainingStyles } from './training.styles';
import { glassAccents as A } from '@/shared/theme/glass';

type Tile = {
  title: string;
  body: string;
  icon: LucideIcon;
  fg: string;
  bg: string;
  art: number;
  route: 'exerciseLibrary' | 'workoutHistory' | 'personalRecords' | 'workoutAnalytics';
};

const TILES: Tile[] = [
  {
    title: 'Exercise Library',
    body: 'Find movements by muscle and equipment.',
    icon: BookOpen,
    fg: A.blue,
    bg: '#16335E',
    art: require('../../../../assets/images/training-library.jpg'),
    route: 'exerciseLibrary',
  },
  {
    title: 'Workout History',
    body: 'Review sessions, sets and training volume.',
    icon: History,
    fg: A.amber,
    bg: '#16335E',
    art: require('../../../../assets/images/training-history.jpg'),
    route: 'workoutHistory',
  },
  {
    title: 'Personal Records',
    body: 'See your recorded best performances.',
    icon: Trophy,
    fg: A.amber,
    bg: '#16335E',
    art: require('../../../../assets/images/training-records.jpg'),
    route: 'personalRecords',
  },
  {
    title: 'Training Analytics',
    body: 'Explore your volume, frequency and progress.',
    icon: ChartNoAxesColumn,
    fg: A.green,
    bg: '#15402B',
    art: require('../../../../assets/images/training-analytics.jpg'),
    route: 'workoutAnalytics',
  },
];

export function WorkoutsScreen() {
  const insets = useSafeAreaInsets();
  // Scrolling down slides the bottom tab bar away; scrolling up brings it back.
  const onTabBarScroll = useTabBarScroll();
  const { s, u, g: p } = useTrainingStyles();
  const { navigate, goBack, canGoBack } = useNavigation();
  const { history, loadHistoryFromBackend, loadExercises, syncOfflineSessions, pendingSyncCount } =
    useWorkoutStore();
  // When nothing is planned the plan card already offers "Build a Workout"; avoid a duplicate CTA.
  const hasPlan = useWorkoutStore(
    (st) => (st.plannedSession?.exercises?.length ?? 0) > 0 || st.todayStatus !== 'notStarted',
  );
  useEffect(() => {
    void loadHistoryFromBackend();
    void loadExercises();
    void syncOfflineSessions();
  }, [loadHistoryFromBackend, loadExercises, syncOfflineSessions]);

  const log: { label: string; icon: LucideIcon; color: string; value: string; unit: string }[] = [
    { label: 'Saved Sessions', icon: Dumbbell, color: p.purple, value: String(history.length), unit: '' },
    {
      label: 'Logged Sets',
      icon: Layers,
      color: p.green,
      value: history.reduce((sum, l) => sum + l.sets, 0).toLocaleString(),
      unit: '',
    },
    {
      label: 'Total Burn',
      icon: Flame,
      color: p.orange,
      value: Math.round(history.reduce((sum, l) => sum + (l.calories || 0), 0)).toLocaleString(),
      unit: 'kcal',
    },
    {
      label: 'Total Time',
      icon: Clock,
      color: p.ink,
      value: Math.round(history.reduce((sum, l) => sum + (l.durationMin || 0), 0)).toLocaleString(),
      unit: 'min',
    },
  ];

  return (
    <View style={s.root}>
      <StatusBar barStyle={p.statusBar} />
      <Animated.ScrollView
        onScroll={onTabBarScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[s.content, { paddingBottom: tabBarClearance(insets.bottom) }]}
      >
        <GlassHeader
          title="Training"
          subtitle="Your plan. Your pace. Every set counts."
          subtitleStyle={s.subtitle}
          onBack={canGoBack ? goBack : undefined}
          photo={{
            source: require('../../../../assets/images/training-hero.jpg'),
            width: '50%',
            contentPosition: 'top',
          }}
        />

        <View style={s.sections}>
          <Text accessibilityRole="header" style={s.sectionTitle}>
            Your Training
          </Text>
          <TrainingPlanCard />

          {hasPlan ? (
            <View style={s.build}>
              <GlassGradient
                direction="diagonal"
                stops={[
                  [0, p.tint('#2A2154'), 1],
                  [0.6, p.tint('#1B1A33'), 1],
                  [1, p.tint('#173A66'), 1],
                ]}
              />
              <View style={s.buildTop}>
                <View style={s.buildIcon}>
                  <CalendarPlus size={u(24)} color={p.amber} strokeWidth={2} />
                </View>
                <View style={s.flex}>
                  <Text accessibilityRole="header" style={s.buildTitle}>
                    Build Your Next Session
                  </Text>
                  <Text style={s.buildBody}>
                    Choose your goal, time and equipment. Review your generated plan before you train.
                  </Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => navigate('workoutGenerator')}
                style={({ pressed }) => [s.buildButton, pressed && s.pressed]}
              >
                <PillGradient from={p.amberLight} to={p.orange} />
                <Sparkles size={u(15)} color={p.onAccent} strokeWidth={2.2} />
                <Text style={s.primaryText}>Create a Workout</Text>
              </Pressable>
            </View>
          ) : null}

          <View style={s.sectionHeader}>
            <Text accessibilityRole="header" style={s.sectionTitle}>
              Your Training Log
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Workout history"
              onPress={() => navigate('workoutHistory')}
              style={({ pressed }) => [s.link, pressed && s.pressed]}
            >
              <Text style={s.linkText}>History</Text>
              <ArrowRight size={u(13)} color={p.muted} strokeWidth={2.2} />
            </Pressable>
          </View>
          <View style={s.log}>
            <CardSheen />
            {log.map(({ label, icon: Icon, color, value, unit }, i) => (
              <React.Fragment key={label}>
                {i > 0 ? <View style={s.logDivider} /> : null}
                <View style={s.logItem} accessible accessibilityLabel={`${label}: ${value} ${unit}`}>
                  <Icon size={u(17)} color={color} strokeWidth={2.1} />
                  <Text style={s.logValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                    {value}
                    {unit ? <Text style={s.logUnit}> {unit}</Text> : null}
                  </Text>
                  <Text style={s.logLabel} numberOfLines={2}>
                    {label}
                  </Text>
                </View>
              </React.Fragment>
            ))}
          </View>
          {pendingSyncCount > 0 ? (
            <Text accessibilityLiveRegion="polite" style={s.caption}>
              {pendingSyncCount} saved session(s) waiting to sync.
            </Text>
          ) : null}

          <Text accessibilityRole="header" style={s.sectionTitle}>
            Keep Progressing
          </Text>
          <View style={s.grid}>
            {[TILES.slice(0, 2), TILES.slice(2, 4)].map((row, r) => (
              <View key={r} style={s.gridRow}>
                {row.map(({ title, body, icon: Icon, fg, bg, art, route }) => (
                  <Pressable
                    key={title}
                    accessibilityRole="button"
                    accessibilityLabel={`${title}. ${body}`}
                    onPress={() => navigate(route)}
                    style={({ pressed }) => [s.tile, pressed && s.pressed]}
                  >
                    <CardSheen />
                    <View pointerEvents="none" style={s.tileArt}>
                      <Image source={art} style={s.fill} contentFit="cover" accessible={false} />
                      <GlassGradient direction="right" stops={[[0, p.cardTop, 1], [0.5, p.cardTop, 0]]} />
                    </View>
                    <View style={[s.tileIcon, { backgroundColor: p.tint(bg) }]}>
                      <Icon size={u(18)} color={p.fg(fg)} strokeWidth={2.1} />
                    </View>
                    <View style={s.tileChevron}>
                      <ChevronRight size={u(15)} color={p.ink} strokeWidth={2.2} />
                    </View>
                    <Text style={s.tileTitle} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                      {title}
                    </Text>
                    <Text style={s.tileBody}>{body}</Text>
                  </Pressable>
                ))}
              </View>
            ))}
          </View>
        </View>
      </Animated.ScrollView>
    </View>
  );
}
