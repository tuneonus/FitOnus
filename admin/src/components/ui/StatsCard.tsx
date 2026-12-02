import React from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';

interface StatsCardProps {
  title: string;
  value: number | string;
  subtitle?: string;
  icon: React.ReactNode;
  trend?: {
    value: number | string;
    isPositive?: boolean;
    label?: string;
  };
  accent?: 'teal' | 'emerald' | 'amber' | 'rose' | 'purple' | 'cyan';
  /** Renders the value muted, e.g. when the metric source is unavailable. */
  muted?: boolean;
  /** Optional navigation route to turn the KPI card into a drill-down link. */
  href?: string;
  /** Optional 0–100 completion/share bar displayed along the card bottom. */
  progress?: number;
}

const ACCENT_ICON: Record<NonNullable<StatsCardProps['accent']>, string> = {
  teal: 'bg-brand-500/12 text-brand-300 ring-brand-500/25',
  emerald: 'bg-emerald-500/12 text-emerald-300 ring-emerald-500/25',
  amber: 'bg-amber-500/12 text-amber-300 ring-amber-500/25',
  rose: 'bg-rose-500/12 text-rose-300 ring-rose-500/25',
  purple: 'bg-purple-500/12 text-purple-300 ring-purple-500/25',
  cyan: 'bg-cyan-500/12 text-cyan-300 ring-cyan-500/25',
};

const ACCENT_BAR: Record<NonNullable<StatsCardProps['accent']>, string> = {
  teal: 'bg-brand-400',
  emerald: 'bg-emerald-400',
  amber: 'bg-amber-400',
  rose: 'bg-rose-400',
  purple: 'bg-purple-400',
  cyan: 'bg-cyan-400',
};

export function StatsCard({
  title,
  value,
  subtitle,
  icon,
  trend,
  accent = 'teal',
  muted,
  href,
  progress,
}: StatsCardProps) {
  const isUnavailable = muted ?? value === 'Unavailable';
  const clampedProgress =
    progress !== undefined && Number.isFinite(progress)
      ? Math.max(0, Math.min(100, progress))
      : undefined;

  const content = (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="truncate text-[13px] font-medium text-ink-300">{title}</p>
        <div className="flex shrink-0 items-center gap-1.5">
          {href && (
            <ArrowUpRight
              aria-hidden="true"
              className="h-3.5 w-3.5 text-ink-500 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-ink-200"
            />
          )}
          <span
            aria-hidden="true"
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ring-1 [&>svg]:h-4 [&>svg]:w-4 ${ACCENT_ICON[accent]}`}
          >
            {icon}
          </span>
        </div>
      </div>

      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span
          className={`truncate font-semibold tracking-tight tabular-nums ${
            isUnavailable ? 'text-base text-ink-500' : 'text-2xl text-white sm:text-[26px]'
          }`}
        >
          {typeof value === 'number' ? value.toLocaleString() : value}
        </span>
        {trend && (
          <span
            className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
              trend.isPositive !== false
                ? 'bg-emerald-500/12 text-emerald-300 ring-1 ring-inset ring-emerald-500/20'
                : 'bg-rose-500/12 text-rose-300 ring-1 ring-inset ring-rose-500/20'
            }`}
          >
            {trend.isPositive !== false ? '+' : ''}
            {trend.value} {trend.label}
          </span>
        )}
      </div>

      {subtitle && (
        <p className="line-clamp-2 text-xs leading-relaxed text-ink-400" title={subtitle}>
          {subtitle}
        </p>
      )}

      {clampedProgress !== undefined && !isUnavailable && (
        <div className="mt-auto pt-1" aria-hidden="true">
          <div className="h-1 w-full overflow-hidden rounded-full bg-ink-800">
            <div
              className={`h-full rounded-full transition-[width] duration-500 ${ACCENT_BAR[accent]}`}
              style={{ width: `${clampedProgress}%` }}
            />
          </div>
        </div>
      )}
    </>
  );

  if (href) {
    return (
      <Link
        href={href}
        className="card group flex min-w-0 flex-col gap-3 p-4 transition-all duration-150 hover:-translate-y-0.5 hover:border-ink-700 hover:bg-ink-850/90 sm:p-5"
      >
        {content}
      </Link>
    );
  }

  return <div className="card flex min-w-0 flex-col gap-3 p-4 sm:p-5">{content}</div>;
}
