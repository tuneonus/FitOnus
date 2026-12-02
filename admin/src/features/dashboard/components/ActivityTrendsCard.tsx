'use client';

import React from 'react';
import Link from 'next/link';
import { Dumbbell, Utensils, Trophy, ArrowUpRight, AlertTriangle } from 'lucide-react';
import type { WorkoutStats } from '@/features/workouts/types';
import type { NutritionCatalogStats } from '@/features/nutrition/types';
import type { AdminChallengeStats, Challenge } from '@/features/challenges/types';
import { formatVolumeKg } from '../utils/chart-metrics';

interface ActivityTrendsCardProps {
  workoutStats: WorkoutStats | null;
  nutritionStats: NutritionCatalogStats | null;
  challenges: Challenge[] | null;
  challengeStats?: AdminChallengeStats | null;
  workoutError?: string;
  nutritionError?: string;
  challengesError?: string;
}

interface Metric {
  label: string;
  value: string;
}

function DomainCard({
  title,
  description,
  href,
  icon,
  iconClass,
  error,
  metrics,
  emptyLabel,
  footnote,
}: {
  title: string;
  description: string;
  href: string;
  icon: React.ReactNode;
  iconClass: string;
  error?: string;
  metrics: Metric[] | null;
  emptyLabel: string;
  footnote?: React.ReactNode;
}) {
  return (
    <section className="card flex min-w-0 flex-col transition-colors hover:border-ink-700/80">
      <div className="flex items-center justify-between gap-3 border-b border-ink-800 px-5 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ring-1 [&>svg]:h-4 [&>svg]:w-4 ${iconClass}`}
          >
            {icon}
          </span>
          <div className="min-w-0">
            <h3 className="card-title">{title}</h3>
            <p className="truncate text-xs text-ink-400">{description}</p>
          </div>
        </div>
        <Link
          href={href}
          className="btn btn-ghost btn-sm shrink-0 text-xs text-ink-300 hover:text-white"
          aria-label={`Open ${title.toLowerCase()} management`}
          title={`Open ${title.toLowerCase()} management`}
        >
          <span>Open</span>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div className="flex flex-1 flex-col p-5">
        {error ? (
          <div className="alert alert-error text-xs">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        ) : metrics ? (
          <dl className="grid grid-cols-2 gap-2.5">
            {metrics.map((m) => (
              <div key={m.label} className="card-inset min-w-0 p-3">
                <dt className="truncate text-[11px] text-ink-400">{m.label}</dt>
                <dd className="mt-1 truncate text-lg font-semibold tabular-nums tracking-tight text-white">
                  {m.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="py-4 text-[13px] text-ink-400">{emptyLabel}</p>
        )}

        {footnote && !error && (
          <div className="mt-auto border-t border-ink-800/70 pt-3.5 text-[11px] leading-relaxed text-ink-400">
            {footnote}
          </div>
        )}
      </div>
    </section>
  );
}

export function ActivityTrendsCard({
  workoutStats,
  nutritionStats,
  challenges,
  challengeStats,
  workoutError,
  nutritionError,
  challengesError,
}: ActivityTrendsCardProps) {
  const totalChallenges = challengeStats?.totalChallenges ?? challenges?.length ?? 0;
  const publishedChallenges =
    challengeStats?.publishedChallenges ??
    challenges?.filter((c) => c.status === 'published').length ??
    0;
  const autoEnrollChallenges = challenges?.filter((c) => c.autoEnroll).length ?? 0;
  const autoEnrollPercent =
    totalChallenges > 0 ? Math.round((autoEnrollChallenges / totalChallenges) * 100) : 0;

  const challengeMetrics: Metric[] | null = challengeStats
    ? [
        { label: 'Published', value: `${publishedChallenges} / ${totalChallenges}` },
        { label: 'Active participants', value: challengeStats.activeParticipants.toLocaleString() },
        { label: 'Completion rate', value: `${Math.round(challengeStats.completionRatePct)}%` },
        { label: 'Badges awarded', value: challengeStats.totalBadgesAwarded.toLocaleString() },
      ]
    : challenges
      ? [
          { label: 'Published', value: publishedChallenges.toLocaleString() },
          { label: 'Total configured', value: totalChallenges.toLocaleString() },
          { label: 'Auto-enroll', value: `${autoEnrollPercent}%` },
          { label: 'Auto-enroll count', value: autoEnrollChallenges.toLocaleString() },
        ]
      : null;

  return (
    <section aria-label="Platform activity">
      <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-[15px] font-semibold tracking-tight text-white">Platform activity</h2>
          <p className="text-xs text-ink-400">All-time totals across training, nutrition and challenges</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        <DomainCard
          title="Workouts"
          description="Training sessions and exercise library"
          href="/workouts"
          icon={<Dumbbell />}
          iconClass="bg-purple-500/12 text-purple-300 ring-purple-500/25"
          error={workoutError}
          emptyLabel="No workout stats recorded."
          metrics={
            workoutStats
              ? [
                  { label: 'Completed sessions', value: workoutStats.totalCompletedSessions.toLocaleString() },
                  { label: 'Active lifters', value: workoutStats.activeLiftersCount.toLocaleString() },
                  { label: 'Total volume', value: formatVolumeKg(workoutStats.totalVolumeLiftedKg) },
                  { label: 'Exercise library', value: workoutStats.totalExercises.toLocaleString() },
                ]
              : null
          }
          footnote={
            workoutStats ? (
              <span>
                {workoutStats.totalSystemTemplates.toLocaleString()} curated workout template
                {workoutStats.totalSystemTemplates === 1 ? '' : 's'} available
              </span>
            ) : undefined
          }
        />

        <DomainCard
          title="Nutrition"
          description="Meal logging, hydration and food catalog"
          href="/nutrition"
          icon={<Utensils />}
          iconClass="bg-amber-500/12 text-amber-300 ring-amber-500/25"
          error={nutritionError}
          emptyLabel="No nutrition stats recorded."
          metrics={
            nutritionStats
              ? [
                  { label: 'Meals logged', value: nutritionStats.totalMealsLogged.toLocaleString() },
                  { label: 'Food items logged', value: nutritionStats.totalMealItemsLogged.toLocaleString() },
                  { label: 'Water entries', value: nutritionStats.totalWaterLogs.toLocaleString() },
                  { label: 'Verified foods', value: nutritionStats.totalVerifiedFoods.toLocaleString() },
                ]
              : null
          }
          footnote={
            nutritionStats ? (
              <span>
                {nutritionStats.totalCustomFoods.toLocaleString()} member-created custom food
                {nutritionStats.totalCustomFoods === 1 ? '' : 's'}
              </span>
            ) : undefined
          }
        />

        <DomainCard
          title="Challenges"
          description="Programs, participation and rewards"
          href="/challenges"
          icon={<Trophy />}
          iconClass="bg-rose-500/12 text-rose-300 ring-rose-500/25"
          error={challengesError}
          emptyLabel="No challenges configured."
          metrics={challengeMetrics}
          footnote={
            challengeStats ? (
              <span>
                {challengeStats.totalEnrollments.toLocaleString()} total enrollments ·{' '}
                {challengeStats.totalPointsAwarded.toLocaleString()} pts awarded
              </span>
            ) : challenges ? (
              <span>
                {publishedChallenges.toLocaleString()} live out of {totalChallenges.toLocaleString()} configured
              </span>
            ) : undefined
          }
        />
      </div>
    </section>
  );
}
