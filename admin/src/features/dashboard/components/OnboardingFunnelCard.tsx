'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight, Target, UserX } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';

interface OnboardingFunnelCardProps {
  totalUsers: number;
  completedOnboarding: number;
  pendingOnboarding: number;
  disabledUsers?: number;
}

export function OnboardingFunnelCard({
  totalUsers,
  completedOnboarding,
  pendingOnboarding,
  disabledUsers,
}: OnboardingFunnelCardProps) {
  const percentage = totalUsers > 0 ? Math.round((completedOnboarding / totalUsers) * 100) : 0;
  const pendingPercentage = totalUsers > 0 ? Math.max(0, 100 - percentage) : 0;

  // Radial gauge geometry
  const radius = 30;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (percentage / 100) * circumference;

  return (
    <Panel
      title="Profile onboarding"
      description="Members who completed their fitness profile"
      icon={<Target />}
      bodyClassName="flex flex-col"
      actions={
        <Link href="/users" className="link text-xs">
          Directory
          <ArrowRight className="h-3 w-3" />
        </Link>
      }
    >
      {totalUsers === 0 ? (
        <p className="py-10 text-center text-[13px] text-ink-400">
          No registered users yet.
        </p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-semibold tabular-nums tracking-tight text-white">
                  {percentage}%
                </span>
                <span className="text-xs font-medium text-ink-400">completed</span>
              </div>
              <p className="mt-1 text-xs tabular-nums text-ink-400">
                {completedOnboarding.toLocaleString()} of {totalUsers.toLocaleString()} members
              </p>
            </div>

            {/* Radial ring visual */}
            <div className="relative flex h-[76px] w-[76px] shrink-0 items-center justify-center" aria-hidden="true">
              <svg className="h-full w-full -rotate-90" viewBox="0 0 76 76">
                <circle
                  cx="38"
                  cy="38"
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="6"
                  className="text-ink-800"
                />
                <circle
                  cx="38"
                  cy="38"
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  className="text-brand-400 transition-[stroke-dashoffset] duration-500"
                />
              </svg>
              <span className="absolute text-xs font-semibold tabular-nums text-ink-100">
                {percentage}%
              </span>
            </div>
          </div>

          <div
            className="mt-5 flex h-2 w-full gap-[2px] overflow-hidden rounded-full"
            role="progressbar"
            aria-valuenow={percentage}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Onboarding completion"
          >
            <div
              className="h-full rounded-l-full bg-brand-500 transition-[width] duration-500"
              style={{ width: `${percentage}%` }}
            />
            <div className="h-full flex-1 rounded-r-full bg-ink-800" />
          </div>

          <dl className="mt-5 grid grid-cols-2 gap-3">
            <div className="card-inset p-3.5">
              <dt className="flex items-center justify-between gap-1 text-xs text-ink-400">
                <span className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-brand-400" />
                  Completed
                </span>
                <span className="tabular-nums text-[11px] text-ink-500">{percentage}%</span>
              </dt>
              <dd className="mt-1.5 text-xl font-semibold tabular-nums text-white">
                {completedOnboarding.toLocaleString()}
              </dd>
            </div>
            <div className="card-inset p-3.5">
              <dt className="flex items-center justify-between gap-1 text-xs text-ink-400">
                <span className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber-400/80" />
                  Pending
                </span>
                <span className="tabular-nums text-[11px] text-ink-500">{pendingPercentage}%</span>
              </dt>
              <dd className="mt-1.5 text-xl font-semibold tabular-nums text-white">
                {pendingOnboarding.toLocaleString()}
              </dd>
            </div>
          </dl>

          {disabledUsers !== undefined && disabledUsers > 0 && (
            <div className="mt-3 flex items-center justify-between rounded-lg border border-ink-800/80 bg-ink-950/50 px-3 py-2 text-xs">
              <span className="flex items-center gap-1.5 text-ink-400">
                <UserX className="h-3.5 w-3.5 text-rose-400" />
                Suspended / disabled accounts
              </span>
              <span className="font-semibold tabular-nums text-ink-200">
                {disabledUsers.toLocaleString()}
              </span>
            </div>
          )}

          <p className="mt-auto pt-4 text-[11px] leading-relaxed text-ink-500">
            Onboarding captures fitness goals, body metrics and diet preferences.
          </p>
        </>
      )}
    </Panel>
  );
}
