import React from 'react';
import { View, Text, Pressable, ScrollView, ActivityIndicator } from 'react-native';
import {
  Activity,
  Award,
  ChartNoAxesColumn,
  ChevronRight,
  CircleCheck,
  Dumbbell,
  Eye,
  FileText,
  Flame,
  Info,
  Lock,
  Medal,
  Moon,
  Scale,
  Sparkles,
  Target,
  Trophy,
  type LucideIcon,
} from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import { CardSheen, GlassGradient } from '@/shared/components/glass';
import type { AchievementItem } from '@/features/progress/types/progress';
import type { InsightCardItem } from './InsightCard';
import { useProgressStyles } from '../screens/progress.styles';
import { glassAccents as A } from '@/shared/theme/glass';

export type ComparisonItem = readonly [label: string, current: string, previous: string, better: boolean];

export function ComparisonCard({ title, items }: { title: string; items: readonly ComparisonItem[] }) {
  const { s, u, g: p } = useProgressStyles();
  return (
    <View style={s.card}>
      <CardSheen />
      <View style={[s.cardHeader, { marginBottom: u(6) }]}>
        <ChartNoAxesColumn size={u(18)} color={p.amber} strokeWidth={2.6} />
        <Text accessibilityRole="header" style={[s.cardTitle, s.flex]}>
          {title}
        </Text>
      </View>
      {items.map(([label, current, previous, better]) => (
        <View key={label} style={s.compareRow}>
          <Text style={s.compareLabel} numberOfLines={1}>
            {label}
          </Text>
          <Text
            style={[s.compareCurrent, { color: better && current !== '—' ? p.good : p.ink }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.8}
          >
            {current}
          </Text>
          <Text style={s.comparePrevious} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
            {previous}
          </Text>
        </View>
      ))}
    </View>
  );
}

const SEVERITY: Record<string, { icon: LucideIcon; color: string }> = {
  positive: { icon: CircleCheck, color: A.good },
  watch: { icon: Eye, color: A.amber },
  info: { icon: Info, color: A.blue },
};

export function InsightsCard({
  insights,
  loading,
  error,
  onRetry,
  onAsk,
}: {
  insights: InsightCardItem[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onAsk: (question: string) => void;
}) {
  const { s, u, g: p } = useProgressStyles();
  return (
    <View style={s.insights}>
      <GlassGradient
        direction="diagonal"
        stops={[
          [0, p.cardTop, 1],
          [1, p.tint('#4A2E12'), 1],
        ]}
      />
      <View style={s.cardHeader}>
        <Sparkles size={u(18)} color={p.amber} fill={p.amber} />
        <Text accessibilityRole="header" style={s.cardTitle}>
          AI Insights
        </Text>
      </View>
      {loading ? (
        <View style={s.empty}>
          <ActivityIndicator color={p.amber} />
          <Text style={s.emptyBody}>Analyzing your progress patterns...</Text>
        </View>
      ) : error ? (
        <Pressable accessibilityRole="button" onPress={onRetry} style={s.empty}>
          <Text style={s.emptyBody}>Unable to load AI insights right now.</Text>
          <Text style={s.emptyActionText}>Tap to retry</Text>
        </Pressable>
      ) : insights.length === 0 ? (
        <Text style={[s.emptyBody, { paddingVertical: u(10) }]}>
          No insights available yet. Log workouts, nutrition, or weight to generate AI progress insights.
        </Text>
      ) : (
        insights.map((insight) => {
          const sev = SEVERITY[insight.severity] ?? SEVERITY.info!;
          const Icon = insight.title.toLowerCase().includes('kcal') ? Flame : sev.icon;
          const color = Icon === Flame ? p.orange : sev.color;
          const body = ('explanation' in insight ? insight.explanation : insight.description) || '';
          const high = insight.confidence === 'high';
          return (
            <Pressable
              key={insight.id}
              accessibilityRole="button"
              accessibilityLabel={`${insight.title}. ${body}. Ask coach`}
              onPress={() => onAsk(insight.question)}
              style={({ pressed }) => [s.insight, pressed && s.pressed]}
            >
              <Icon size={u(20)} color={color} strokeWidth={2.2} />
              <View style={s.flex}>
                <Text style={s.insightTitle}>{insight.title}</Text>
                {body ? <Text style={[s.body, { marginTop: u(2) }]}>{body}</Text> : null}
                <View style={[s.confidence, { backgroundColor: high ? p.goodSoft : 'rgba(255, 178, 30, 0.16)' }]}>
                  <Text style={[s.confidenceText, { color: high ? p.goodText : p.amberText }]}>
                    {insight.confidence.charAt(0).toUpperCase() + insight.confidence.slice(1)} confidence
                  </Text>
                </View>
              </View>
              <ChevronRight size={u(15)} color={p.ink} strokeWidth={2.2} />
            </Pressable>
          );
        })
      )}
      <Text style={s.footnote}>Insights are patterns in your data, not diagnoses.</Text>
    </View>
  );
}

function achievementIcon(title: string): LucideIcon {
  const t = title.toLowerCase();
  if (t.includes('streak')) return Flame;
  if (t.includes('weight')) return Scale;
  if (t.includes('sleep')) return Moon;
  if (t.includes('active') || t.includes('step')) return Activity;
  if (t.includes('workout') || t.includes('session')) return Dumbbell;
  return Medal;
}

export function AchievementsCard({ achievements }: { achievements: AchievementItem[] }) {
  const { s, u, g: p } = useProgressStyles();
  const { navigate } = useNavigation();
  const sorted = [...achievements].sort((a, b) => Number(b.earned) - Number(a.earned));
  return (
    <View style={s.achievements}>
      <CardSheen />
      <View style={[s.cardHeader, s.achievementsHeader]}>
        <Trophy size={u(18)} color={p.amber} fill={p.amber} />
        <Text accessibilityRole="header" style={s.cardTitle}>
          Achievements
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="View all challenges and badges"
          onPress={() => navigate('challenges')}
          style={({ pressed }) => [s.link, pressed && s.pressed]}
        >
          <Text style={s.linkText}>View All</Text>
          <ChevronRight size={u(12)} color={p.muted} strokeWidth={2.4} />
        </Pressable>
      </View>
      {sorted.length === 0 ? (
        <Text style={[s.emptyBody, { paddingHorizontal: u(15), paddingTop: u(10) }]}>
          No achievements earned yet. Log workouts, nutrition and weigh-ins to unlock milestones.
        </Text>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.tilesBleed} contentContainerStyle={s.tiles}>
          {sorted.map((a) => {
            const Icon = achievementIcon(a.title);
            return (
              <View
                key={a.title}
                accessible
                accessibilityLabel={`${a.title}. ${a.earned ? 'Earned' : 'Locked'}. ${a.detail}`}
                style={[s.tile, a.earned && s.tileEarned]}
              >
                {a.earned ? (
                  <GlassGradient
                    stops={[
                      [0, p.tint('#5A3A16'), 1],
                      [1, p.tint('#2A1E12'), 1],
                    ]}
                  />
                ) : (
                  <View style={s.tileLock}>
                    <Lock size={u(11)} color={p.muted} />
                  </View>
                )}
                <Icon size={u(24)} color={a.earned ? p.amber : p.muted} strokeWidth={1.8} />
                <Text style={[s.tileTitle, !a.earned && s.tileLocked]} numberOfLines={2}>
                  {a.title}
                </Text>
                {a.earned ? (
                  <Text style={s.tileDetail} numberOfLines={2}>
                    {a.detail}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

const LINKS: { title: string; subtitle: string; icon: LucideIcon; route: 'challenges' | 'reports' | 'goals' | 'weight' | 'personalRecords' }[] = [
  { title: 'Challenges & Badges', subtitle: 'Earn points, level up, and unlock rewards', icon: Award, route: 'challenges' },
  { title: 'AI Reports', subtitle: 'Weekly every Sunday · Monthly on the 1st', icon: FileText, route: 'reports' },
  { title: 'Goals', subtitle: 'View and track your targets', icon: Target, route: 'goals' },
  { title: 'Weight & Body', subtitle: 'Log and manage your weight and body measurements', icon: Scale, route: 'weight' },
  { title: 'Personal Records', subtitle: 'Your best performance and milestones', icon: Trophy, route: 'personalRecords' },
];

export function ProgressLinks() {
  const { s, u, g: p } = useProgressStyles();
  const { navigate } = useNavigation();
  return (
    <View style={s.links}>
      <CardSheen />
      {LINKS.map(({ title, subtitle, icon: Icon, route }, i) => (
        <React.Fragment key={title}>
          {i > 0 ? <View style={s.linkDivider} /> : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${title}. ${subtitle}`}
            onPress={() => navigate(route)}
            style={({ pressed }) => [s.linkRow, pressed && s.pressed]}
          >
            <View style={s.linkIcon}>
              <Icon size={u(17)} color={p.ink} strokeWidth={1.9} />
            </View>
            <View style={s.flex}>
              <Text style={s.linkTitle}>{title}</Text>
              <Text style={s.linkSubtitle}>{subtitle}</Text>
            </View>
            <ChevronRight size={u(15)} color={p.ink} strokeWidth={2.2} />
          </Pressable>
        </React.Fragment>
      ))}
    </View>
  );
}
