import type { RegistrationTrendPoint } from '../types';

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats a date string without shifting `YYYY-MM-DD` buckets across local timezones.
 */
export function formatTrendDate(
  dateStr: string,
  options: Intl.DateTimeFormatOptions,
): string {
  const isDateOnly = DATE_ONLY_PATTERN.test(dateStr);
  const parsed = isDateOnly ? new Date(`${dateStr}T00:00:00Z`) : new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;

  return parsed.toLocaleDateString('en-US', {
    ...options,
    ...(isDateOnly ? { timeZone: 'UTC' } : {}),
  });
}

export interface TrendSummaryMetrics {
  total: number;
  averagePerDay: number;
  peak: RegistrationTrendPoint | null;
}

/**
 * Computes summary statistics (total, daily mean, and peak day) for a registration trend series.
 */
export function summarizeTrendPoints(
  trend: RegistrationTrendPoint[],
): TrendSummaryMetrics {
  if (trend.length === 0) {
    return { total: 0, averagePerDay: 0, peak: null };
  }

  let total = 0;
  let peak: RegistrationTrendPoint = trend[0]!;

  for (const point of trend) {
    total += point.count;
    if (point.count >= peak.count) {
      peak = point;
    }
  }

  return {
    total,
    averagePerDay: total / trend.length,
    peak: peak.count > 0 ? peak : null,
  };
}

/**
 * Formats a concise relative label ("Today", "2d ago", "3w ago") for recent timestamps.
 */
export function formatRelativeDay(isoDate: string, now: Date = new Date()): string {
  const target = new Date(isoDate);
  if (Number.isNaN(target.getTime())) return '';

  const startOfNow = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const startOfTarget = Date.UTC(
    target.getUTCFullYear(),
    target.getUTCMonth(),
    target.getUTCDate(),
  );
  const diffDays = Math.round((startOfNow - startOfTarget) / 86_400_000);

  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}w ago`;
  return `${Math.floor(diffDays / 30)}mo ago`;
}

/**
 * Formats lifted tonnage cleanly in kg or metric tons.
 */
export function formatVolumeKg(kg: number): string {
  if (kg >= 1000) {
    return `${(kg / 1000).toFixed(1)} t`;
  }
  return `${kg.toLocaleString()} kg`;
}

