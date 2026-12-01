import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { ArrowDown, ArrowUp, Settings } from 'lucide-react-native';
import { CardSheen } from '@/shared/components/glass';
import { WEARABLES_ENABLED } from '@/shared/constants/featureFlags';
import type { MetricKey } from '../constants/progress-metrics';
import { useProgressStyles } from '../screens/progress.styles';
import { METRIC_ICONS } from './ProgressHero';
import { TrendChart } from './TrendChart';

type Props = {
  metric: MetricKey;
  label: string;
  rangeLabel: string;
  unit: string;
  chart: 'line' | 'bar';
  points: { label: string; value: number }[];
  /** Formatted latest value, or null when there is no honest value to show. */
  latest: string | null;
  delta: number;
  deltaText: string;
  improving: boolean;
  blocked: boolean;
  empty: boolean;
  emptyBody: string;
  summary?: { label: string; value: string }[] | undefined;
  onSettings: () => void;
  onConnect: () => void;
};

export function MetricCard(props: Props) {
  const { s, u, g: p } = useProgressStyles();
  const Icon = METRIC_ICONS[props.metric];
  const valueUnit = props.unit === 'h' || props.unit === 'sessions' || props.unit === '' ? '' : props.unit;
  const firstLabel = props.points[0]?.label;

  return (
    <View style={s.card}>
      <CardSheen />
      <View style={s.cardHeader}>
        <Icon size={u(18)} color={p.amber} strokeWidth={2.2} />
        <Text accessibilityRole="header" style={s.cardTitle}>
          {props.label}
        </Text>
        <Text style={s.cardMeta} numberOfLines={1}>
          {props.rangeLabel}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Goal settings"
          onPress={props.onSettings}
          style={({ pressed }) => [s.gear, pressed && s.pressed]}
        >
          <Settings size={u(15)} color={p.ink} strokeWidth={2} />
        </Pressable>
      </View>

      {props.blocked ? (
        <View style={s.empty}>
          <Text style={s.emptyTitle}>
            {WEARABLES_ENABLED ? `${props.label} needs a wearable` : `${props.label} data unavailable`}
          </Text>
          <Text style={s.emptyBody}>
            {WEARABLES_ENABLED
              ? 'Connect Apple Health or Health Connect to see this trend.'
              : 'No records available to display for this metric.'}
          </Text>
          {WEARABLES_ENABLED ? (
            <Pressable accessibilityRole="button" onPress={props.onConnect} style={({ pressed }) => [s.emptyAction, pressed && s.pressed]}>
              <Text style={s.emptyActionText}>Connect</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <>
          <View style={s.current}>
            <View>
              <Text style={s.currentLabel}>Current {props.label}</Text>
              <Text style={s.currentValue}>
                {props.latest ?? '—'}
                {props.latest && valueUnit ? <Text style={s.currentUnit}> {valueUnit}</Text> : null}
              </Text>
            </View>
            {props.latest && props.delta !== 0 ? (
              <View style={s.deltaRow}>
                <View style={[s.deltaPill, { backgroundColor: props.improving ? p.goodSoft : 'rgba(255, 178, 30, 0.16)' }]}>
                  {props.delta < 0 ? (
                    <ArrowDown size={u(12)} color={props.improving ? p.good : p.warnText} strokeWidth={2.6} />
                  ) : (
                    <ArrowUp size={u(12)} color={props.improving ? p.good : p.warnText} strokeWidth={2.6} />
                  )}
                  <Text style={[s.deltaText, { color: props.improving ? p.good : p.warnText }]}>{props.deltaText}</Text>
                </View>
                {firstLabel ? <Text style={s.deltaSince}>since {firstLabel}</Text> : null}
              </View>
            ) : null}
          </View>

          {props.empty ? (
            <View style={s.empty}>
              <Text style={s.emptyTitle}>
                No {props.label.toLowerCase()} data for {props.rangeLabel.toLowerCase()}
              </Text>
              <Text style={s.emptyBody}>{props.emptyBody}</Text>
            </View>
          ) : (
            <View style={s.chart}>
              <TrendChart key={`${props.metric}-${props.rangeLabel}`} points={props.points} mode={props.chart} />
            </View>
          )}

          {props.summary && props.summary.length > 0 && !props.empty ? (
            <View style={s.summaryRow}>
              {props.summary.map((item) => (
                <View key={item.label} style={s.summaryItem}>
                  <Text style={s.summaryLabel}>{item.label}</Text>
                  <Text style={s.summaryValue}>{item.value}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}
