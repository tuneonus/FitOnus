'use client';

import React, { useMemo, useState } from 'react';
import { TrendingUp, Activity, BarChart3, Sparkles } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import type { RegistrationTrendPoint, DashboardTimeframe } from '../types';
import { timeframeLabel } from '../utils/timeframe';
import { formatTrendDate, summarizeTrendPoints } from '../utils/chart-metrics';

interface UserGrowthChartProps {
  /** Daily registrations exactly as the backend returned them for `timeframe`. */
  trend: RegistrationTrendPoint[];
  /** The timeframe `trend` and `newRegistrations` were requested for. */
  timeframe: DashboardTimeframe;
  newRegistrations: number;
  activeUsers: number;
  /** The window the backend counted active users over (7D or 30D), which can be shorter than `timeframe`. */
  activeWindowLabel: string;
  /** True while a new timeframe is being fetched. */
  isSwitching?: boolean;
}

function niceMax(value: number) {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const steps = [1, 2, 2.5, 5, 10];
  for (const s of steps) {
    if (s * magnitude >= value) return s * magnitude;
  }
  return 10 * magnitude;
}

function tooltipAlignmentClass(index: number, total: number): string {
  if (total <= 2) return 'left-1/2 -translate-x-1/2';
  const ratio = index / (total - 1);
  if (index === 0 || ratio < 0.14) return 'left-0 translate-x-0';
  if (index === total - 1 || ratio > 0.86) return 'right-0 left-auto translate-x-0';
  return 'left-1/2 -translate-x-1/2';
}

export function UserGrowthChart({
  trend,
  timeframe,
  newRegistrations,
  activeUsers,
  activeWindowLabel,
  isSwitching = false,
}: UserGrowthChartProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const displayPoints = trend;
  const stats = useMemo(() => summarizeTrendPoints(displayPoints), [displayPoints]);

  const dataMax = displayPoints.length > 0 ? Math.max(...displayPoints.map((p) => p.count)) : 0;
  const axisMax = niceMax(dataMax);
  const gridLines = [axisMax, axisMax / 2, 0];
  const avgPercent = axisMax > 0 ? Math.min(100, (stats.averagePerDay / axisMax) * 100) : 0;

  const windowLabel = timeframeLabel(timeframe);
  const labelEvery = displayPoints.length > 16 ? 5 : displayPoints.length > 10 ? 2 : 1;

  return (
    <Panel
      className="lg:col-span-2"
      title="Registrations"
      description="New member accounts created per day"
      icon={<BarChart3 />}
      bodyClassName="flex flex-col"
      actions={
        isSwitching ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-brand-500/30 bg-brand-500/10 px-2.5 py-1 text-[11px] font-medium text-brand-300">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-400" />
            Updating…
          </span>
        ) : stats.peak ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-ink-800 bg-ink-950/80 px-2.5 py-1 text-[11px] font-medium text-ink-300 tabular-nums">
            <Sparkles className="h-3 w-3 text-brand-300" />
            Peak: <strong className="text-white">{stats.peak.count}</strong> on{' '}
            {formatTrendDate(stats.peak.date, { month: 'short', day: 'numeric' })}
          </span>
        ) : undefined
      }
    >
      <div
        className={`grid grid-cols-2 gap-4 sm:grid-cols-3 transition-opacity duration-200 ${
          isSwitching ? 'opacity-65' : 'opacity-100'
        }`}
      >
        <div>
          <p className="eyebrow">New in {windowLabel}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-white">
            {newRegistrations.toLocaleString()}
          </p>
        </div>
        <div>
          <p className="eyebrow">Daily average</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-white">
            {stats.averagePerDay.toFixed(1)}
            <span className="ml-1 text-xs font-normal text-ink-400">/ day</span>
          </p>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <p className="eyebrow">Active in {activeWindowLabel}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-white">
            {activeUsers.toLocaleString()}
          </p>
        </div>
      </div>

      {displayPoints.length === 0 ? (
        <div className="mt-6 flex h-52 items-center justify-center rounded-lg border border-dashed border-ink-700 text-[13px] text-ink-400">
          No registration activity recorded in this period.
        </div>
      ) : (
        <div className={`mt-6 transition-opacity duration-200 ${isSwitching ? 'opacity-65' : 'opacity-100'}`}>
          <div className="relative flex h-56">
            {/* Y axis labels */}
            <div className="flex w-8 shrink-0 flex-col justify-between pb-6 text-right text-[10px] tabular-nums text-ink-500">
              {gridLines.map((g) => (
                <span key={g} className="-translate-y-1/2 leading-none first:translate-y-0 last:translate-y-0">
                  {Number.isInteger(g) ? g : g.toFixed(1)}
                </span>
              ))}
            </div>

            <div className="relative ml-3 flex-1">
              {/* Gridlines */}
              <div aria-hidden="true" className="absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between">
                {gridLines.map((g, i) => (
                  <div
                    key={g}
                    className={`h-px w-full ${i === gridLines.length - 1 ? 'bg-ink-700' : 'bg-ink-800/80'}`}
                  />
                ))}
              </div>

              {/* Daily average reference line */}
              {stats.averagePerDay > 0 && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-6 z-10 border-t border-dashed border-brand-300/35"
                  style={{ height: `${avgPercent}%` }}
                >
                  <span className="absolute right-0 -top-4 rounded bg-ink-900/90 px-1 text-[10px] font-medium tabular-nums text-brand-300/80">
                    avg {stats.averagePerDay.toFixed(1)}
                  </span>
                </div>
              )}

              {/* Bars */}
              <div
                role="img"
                aria-label={`Daily registrations, ${displayPoints.length} days, ${newRegistrations} total in ${windowLabel}.`}
                className="absolute inset-x-0 top-0 bottom-6 flex items-end gap-[3px]"
                onMouseLeave={() => setActiveIndex(null)}
              >
                {displayPoints.map((point, i) => {
                  const heightPercent = axisMax > 0 ? (point.count / axisMax) * 100 : 0;
                  const isActive = activeIndex === i;
                  const isPeak = stats.peak?.date === point.date && point.count > 0;
                  const dateLabel = formatTrendDate(point.date, {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                  });

                  return (
                    <button
                      key={point.date}
                      type="button"
                      aria-label={`${dateLabel}: ${point.count} new account${point.count === 1 ? '' : 's'}`}
                      onMouseEnter={() => setActiveIndex(i)}
                      onFocus={() => setActiveIndex(i)}
                      onBlur={() => setActiveIndex((prev) => (prev === i ? null : prev))}
                      onClick={() => setActiveIndex((prev) => (prev === i ? null : i))}
                      className={`group relative flex h-full flex-1 items-end rounded-t-sm transition-colors focus:outline-none ${
                        isActive ? 'bg-ink-800/45' : 'hover:bg-ink-800/25'
                      }`}
                    >
                      {isActive && (
                        <div
                          className={`pointer-events-none absolute bottom-full z-20 mb-2 whitespace-nowrap rounded-lg border border-ink-700 bg-ink-900/95 px-2.5 py-1.5 text-left text-[11px] shadow-pop backdrop-blur-sm ${tooltipAlignmentClass(i, displayPoints.length)}`}
                        >
                          <span className="block text-ink-400">{dateLabel}</span>
                          <span className="font-semibold text-white tabular-nums">
                            {point.count} new account{point.count === 1 ? '' : 's'}
                          </span>
                        </div>
                      )}
                      <div
                        className={`w-full rounded-t-[4px] transition-all duration-150 ${
                          isActive
                            ? 'bg-gradient-to-t from-brand-500 to-brand-300 shadow-[0_0_12px_-2px_rgba(79,138,230,0.45)]'
                            : isPeak
                              ? 'bg-gradient-to-t from-brand-600/90 to-brand-400'
                              : 'bg-gradient-to-t from-brand-600/75 to-brand-500/85'
                        } ${activeIndex !== null && !isActive ? 'opacity-50' : ''}`}
                        style={{
                          height: point.count > 0 ? `max(${heightPercent}%, 4px)` : '2px',
                          opacity: point.count === 0 ? 0.3 : undefined,
                        }}
                      />
                    </button>
                  );
                })}
              </div>

              {/* X axis labels */}
              <div aria-hidden="true" className="absolute inset-x-0 bottom-0 flex h-5 items-end gap-[3px]">
                {displayPoints.map((point, i) => (
                  <span
                    key={point.date}
                    className="flex-1 truncate text-center text-[10px] tabular-nums text-ink-500"
                  >
                    {i % labelEvery === 0 || i === displayPoints.length - 1
                      ? formatTrendDate(
                          point.date,
                          displayPoints.length > 10 ? { month: 'numeric', day: 'numeric' } : { weekday: 'short' },
                        )
                      : ''}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Accessible table view of the plotted data */}
          <table className="sr-only">
            <caption>Daily registrations</caption>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">New accounts</th>
              </tr>
            </thead>
            <tbody>
              {displayPoints.map((p) => (
                <tr key={p.date}>
                  <td>{formatTrendDate(p.date, { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                  <td>{p.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-t border-ink-800 pt-4 text-xs text-ink-400">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5">
            <TrendingUp className="h-3.5 w-3.5 text-brand-300" />
            {newRegistrations.toLocaleString()} registered in {windowLabel}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Activity className="h-3.5 w-3.5 text-emerald-400" />
            {activeUsers.toLocaleString()} active users in {activeWindowLabel}
          </span>
        </div>
        <span className="text-[11px] text-ink-500">Hover or tap bars to inspect daily totals</span>
      </div>
    </Panel>
  );
}
