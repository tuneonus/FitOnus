'use client';

import React, { useCallback, useState } from 'react';
import { UserRound, X } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { Badge } from '@/components/ui/Badge';
import { ErrorState } from '@/components/ui/ErrorState';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { UserDetailModal, useUserDetail } from '@/features/profiles';
import type { AdminUserListItem } from '@/features/users';
import { subscriptionsApi } from '../api';
import { useAdminResource } from '../hooks/useAdminResource';
import { formatDate } from '../utils/format';
import { MemberAllowanceSection } from './MemberAllowanceSection';
import { MemberHistory } from './MemberHistory';
import { MemberSubscriptionSection } from './MemberSubscriptionSection';

/** One member's monetization view: account facts, subscription actions, AI allowance and usage, and history. */
export function MemberPanel({ member, onClose }: { member: AdminUserListItem; onClose: () => void }) {
  const [profileOpen, setProfileOpen] = useState(false);
  const { userDetail, isLoading } = useUserDetail(profileOpen ? member.id : null);
  const subscription = useAdminResource(
    member.id,
    useCallback(() => subscriptionsApi.getMember(member.id), [member.id]),
  );
  const plans = useAdminResource('plans', subscriptionsApi.getPlans);
  const [historyKey, setHistoryKey] = useState(0);

  const onSubscriptionChanged = () => {
    void subscription.reload();
    setHistoryKey((key) => key + 1);
  };

  return (
    <>
      <Panel
        icon={<UserRound />}
        title={member.displayName}
        description={member.email}
        actions={
          <>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setProfileOpen(true)}>
              View profile
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-icon"
              onClick={onClose}
              aria-label="Close member"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        }
      >
        <div className="space-y-6">
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-ink-400">Role</dt>
              <dd className="mt-1">
                <Badge variant={member.role === 'admin' ? 'admin' : 'member'}>{member.role}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-400">Account</dt>
              <dd className="mt-1">
                <Badge variant={member.status}>{member.status}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-400">Member since</dt>
              <dd className="mt-1 text-[13px] font-medium text-ink-100">{formatDate(member.createdAt)}</dd>
            </div>
          </dl>

          {subscription.error ? (
            <ErrorState
              compact
              title="Subscription could not be loaded"
              message={subscription.error}
              onRetry={() => void subscription.reload()}
            />
          ) : !subscription.data ? (
            <LoadingSpinner label="Loading subscription…" />
          ) : (
            <MemberSubscriptionSection
              view={subscription.data}
              plans={plans.data?.map((entry) => entry.plan) ?? []}
              plansError={plans.error}
              onChanged={onSubscriptionChanged}
            />
          )}

          <MemberAllowanceSection userId={member.id} />

          <section aria-labelledby="member-history-heading" className="space-y-3">
            <h3 id="member-history-heading" className="eyebrow">
              History and billing
            </h3>
            <MemberHistory userId={member.id} refreshKey={historyKey} />
          </section>
        </div>
      </Panel>

      <UserDetailModal
        isOpen={profileOpen}
        onClose={() => setProfileOpen(false)}
        userDetail={userDetail}
        isLoading={isLoading}
      />
    </>
  );
}
