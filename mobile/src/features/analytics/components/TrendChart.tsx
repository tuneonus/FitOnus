import React, { useId, useState } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { useProgressStyles } from '../screens/progress.styles';

type Point = { label: string; value: number };

/** Up to `max` evenly spaced indexes, always including the first and last. */
function sampleIndexes(count: number, max: number) {
  if (count <= max) return Array.from({ length: count }, (_, i) => i);
  const step = (count - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => Math.round(i * step));
}

function niceTicks(min: number, max: number, count: number) {
  const span = max - min || 1;
  const raw = span / (count - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; ticks.length < count + 2 && v <= max + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1]! < max) ticks.push(ticks[ticks.length - 1]! + step);
  return ticks;
}

const compact = (v: number) =>
  Math.abs(v) >= 10000 ? `${Math.round(v / 1000)}k` : Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v * 10) / 10}`;

/** The Progress trend: an orange area line (line metrics) or rounded bars, drawn at the measured width. */
export function TrendChart({ points, mode }: { points: Point[]; mode: 'line' | 'bar' }) {
  const { u, g: p } = useProgressStyles();
  const id = `trend-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [width, setWidth] = useState(0);
  const height = u(140);

  const values = points.map((pt) => pt.value);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const pad = mode === 'line' ? Math.max((rawMax - rawMin) * 0.2, 1) : 0;
  const ticks = niceTicks(mode === 'bar' ? 0 : rawMin - pad, rawMax + pad, 5);
  const min = ticks[0]!;
  const max = ticks[ticks.length - 1]!;

  const axisW = u(26);
  const left = axisW;
  const right = width - u(8);
  const top = u(8);
  const bottom = height - u(20);
  const plotW = Math.max(1, right - left);
  const y = (v: number) => bottom - ((v - min) / (max - min || 1)) * (bottom - top);
  const slot = plotW / Math.max(points.length, 1);
  const x = (i: number) =>
    mode === 'bar' ? left + slot * (i + 0.5) : left + (points.length === 1 ? plotW / 2 : (plotW * i) / (points.length - 1));

  const line = points.map((pt, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(pt.value).toFixed(1)}`).join(' ');
  const area = points.length
    ? `${line} L${x(points.length - 1).toFixed(1)},${bottom} L${x(0).toFixed(1)},${bottom} Z`
    : '';
  const labelIdx = sampleIndexes(points.length, 6);
  const showDots = points.length <= 14;
  const barW = Math.min(u(14), slot * 0.55);

  return (
    <View style={{ height }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} accessible={false}>
      {width > 0 ? (
        <Svg width={width} height={height} aria-hidden>
          <Defs>
            <LinearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={p.orange} stopOpacity={0.6} />
              <Stop offset="1" stopColor={p.orange} stopOpacity={0.04} />
            </LinearGradient>
            <LinearGradient id={`${id}-bar`} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={p.amberLight} />
              <Stop offset="1" stopColor={p.orangeDeep} />
            </LinearGradient>
          </Defs>
          {ticks.map((t) => (
            <React.Fragment key={t}>
              <Line x1={left} x2={right} y1={y(t)} y2={y(t)} stroke={p.line} strokeWidth={1} />
              <SvgText x={axisW - u(6)} y={y(t) + u(3)} fontSize={u(9)} fill={p.muted} textAnchor="end">
                {compact(t)}
              </SvgText>
            </React.Fragment>
          ))}
          {mode === 'line' ? (
            <>
              <Path d={area} fill={`url(#${id}-fill)`} />
              <Path d={line} stroke={p.amber} strokeWidth={u(2.5)} fill="none" strokeLinejoin="round" />
              {showDots
                ? points.map((pt, i) => (
                    <Circle key={i} cx={x(i)} cy={y(pt.value)} r={u(3.5)} fill="#FFFFFF" stroke={p.amber} strokeWidth={u(1.5)} />
                  ))
                : null}
            </>
          ) : (
            points.map((pt, i) => {
              const h = Math.max(0, bottom - y(pt.value));
              return (
                <Rect
                  key={i}
                  x={x(i) - barW / 2}
                  y={bottom - h}
                  width={barW}
                  height={h}
                  rx={Math.min(barW / 2, u(4))}
                  fill={`url(#${id}-bar)`}
                />
              );
            })
          )}
          {labelIdx.map((i) => (
            <SvgText key={i} x={x(i)} y={height - u(5)} fontSize={u(9)} fill={p.muted} textAnchor="middle">
              {points[i]!.label}
            </SvgText>
          ))}
        </Svg>
      ) : null}
    </View>
  );
}
