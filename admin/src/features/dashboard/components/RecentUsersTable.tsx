'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Eye, Users } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { Panel } from '@/components/ui/Panel';
import { UserDetailModal, useUserDetail } from '@/features/profiles';
import { BRAND } from '@/lib/brand';
import type { RecentUserItem } from '../types';
import { formatRelativeDay } from '../utils/chart-metrics';

interface RecentUsersTableProps {
  users: RecentUserItem[];
}

function formatFullDate(isoDate: string): string {
  return new Date(isoDate).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function initialsFor(displayName: string, email: string): string {
  const source = displayName?.trim() || email?.trim() || 'US';
  return source.slice(0, 2).toUpperCase();
}

export function RecentUsersTable({ users }: RecentUsersTableProps) {
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const { userDetail, isLoading: isLoadingDetail } = useUserDetail(selectedUserId);

  return (
    <>
      <Panel
        title={
          <span className="inline-flex items-center gap-2">
            <span>Recent registrations</span>
            {users.length > 0 && (
              <span className="rounded-md bg-ink-800 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-ink-300">
                {users.length}
              </span>
            )}
          </span>
        }
        description={`Latest members to join ${BRAND.productName}`}
        icon={<Users />}
        flush
        actions={
          <Link href="/users" className="btn btn-secondary btn-sm">
            View all users
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        }
      >
        {users.length === 0 ? (
          <EmptyState
            bare
            icon={<Users />}
            title="No registered users yet"
            description="Newly registered users will appear here after creating an account."
          />
        ) : (
          <>
            {/* Desktop / tablet table */}
            <div className="table-scroll hidden md:block">
              <table className="data-table min-w-[720px]">
                <thead>
                  <tr>
                    <th scope="col">User</th>
                    <th scope="col">Role</th>
                    <th scope="col">Status</th>
                    <th scope="col">Onboarding</th>
                    <th scope="col">Joined</th>
                    <th scope="col" className="text-right">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const relative = formatRelativeDay(u.createdAt);
                    const fullDate = formatFullDate(u.createdAt);
                    return (
                      <tr key={u.id}>
                        <td>
                          <button
                            type="button"
                            onClick={() => setSelectedUserId(u.id)}
                            className="group flex min-w-0 items-center gap-3 text-left"
                          >
                            <span
                              className={`avatar h-8 w-8 text-[11px] ${
                                u.role === 'admin' ? 'border-purple-500/30 bg-purple-500/10 text-purple-300' : ''
                              }`}
                            >
                              {initialsFor(u.displayName, u.email)}
                            </span>
                            <div className="min-w-0">
                              <p className="truncate font-medium text-white transition-colors group-hover:text-brand-300">
                                {u.displayName}
                              </p>
                              <p className="truncate text-xs text-ink-400">{u.email}</p>
                            </div>
                          </button>
                        </td>
                        <td>
                          <Badge variant={u.role === 'admin' ? 'admin' : 'member'} size="sm">
                            {u.role}
                          </Badge>
                        </td>
                        <td>
                          <Badge variant={u.status === 'active' ? 'active' : 'disabled'} size="sm">
                            {u.status}
                          </Badge>
                        </td>
                        <td>
                          <Badge variant={u.onboardingCompleted ? 'completed' : 'pending'} size="sm">
                            {u.onboardingCompleted ? 'Completed' : 'Pending'}
                          </Badge>
                        </td>
                        <td className="whitespace-nowrap">
                          <span className="block text-[13px] text-ink-200">{relative || fullDate}</span>
                          {relative && (
                            <span className="block text-[11px] text-ink-500">{fullDate}</span>
                          )}
                        </td>
                        <td className="text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setSelectedUserId(u.id)}
                              className="btn btn-ghost btn-sm h-7 px-2 text-xs text-ink-300"
                              aria-label={`Inspect ${u.displayName}`}
                            >
                              <Eye className="h-3.5 w-3.5" />
                              Inspect
                            </button>
                            <Link
                              href={`/users?search=${encodeURIComponent(u.email)}`}
                              className="link text-xs"
                            >
                              Manage
                              <ArrowRight className="h-3 w-3" />
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile stacked cards */}
            <ul className="divide-y divide-ink-800 md:hidden">
              {users.map((u) => {
                const relative = formatRelativeDay(u.createdAt);
                const fullDate = formatFullDate(u.createdAt);
                return (
                  <li key={u.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setSelectedUserId(u.id)}
                        className="flex min-w-0 items-center gap-3 text-left"
                      >
                        <span className="avatar h-9 w-9 text-xs">
                          {initialsFor(u.displayName, u.email)}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-white">{u.displayName}</p>
                          <p className="truncate text-xs text-ink-400">{u.email}</p>
                        </div>
                      </button>
                      <span className="shrink-0 text-[11px] text-ink-400">
                        {relative || fullDate}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={u.role === 'admin' ? 'admin' : 'member'} size="sm">
                        {u.role}
                      </Badge>
                      <Badge variant={u.status === 'active' ? 'active' : 'disabled'} size="sm">
                        {u.status}
                      </Badge>
                      <Badge variant={u.onboardingCompleted ? 'completed' : 'pending'} size="sm">
                        {u.onboardingCompleted ? 'Completed' : 'Pending'}
                      </Badge>
                    </div>

                    <div className="flex items-center justify-end gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => setSelectedUserId(u.id)}
                        className="btn btn-secondary btn-sm h-7 px-2.5 text-xs"
                      >
                        <Eye className="h-3 w-3" />
                        Inspect
                      </button>
                      <Link
                        href={`/users?search=${encodeURIComponent(u.email)}`}
                        className="link text-xs"
                      >
                        Manage
                        <ArrowRight className="h-3 w-3" />
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Panel>

      <UserDetailModal
        isOpen={selectedUserId !== null}
        onClose={() => setSelectedUserId(null)}
        userDetail={userDetail}
        isLoading={isLoadingDetail}
      />
    </>
  );
}
