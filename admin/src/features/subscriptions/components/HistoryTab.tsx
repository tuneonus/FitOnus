'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ExternalLink, Search, ScrollText } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { ErrorState } from '@/components/ui/ErrorState';
import { subscriptionsApi } from '../api';
import type { MemberSubscription } from '../types';
import { normalizeLookupQuery } from '../utils/member-lookup';
import { MemberHistory } from './MemberHistory';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Subscription history and billing records for one member, found by exact email address. */
export function HistoryTab() {
  const [email, setEmail] = useState('');
  const [found, setFound] = useState<MemberSubscription | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const query = normalizeLookupQuery(email);
  const canSearch = EMAIL_PATTERN.test(query);

  const lookup = async () => {
    if (!canSearch) return;
    setIsSearching(true);
    setError(null);
    setFound(null);
    try {
      setFound(await subscriptionsApi.lookupMember(query));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Member lookup failed.');
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <div className="space-y-6">
      <Panel
        icon={<ScrollText />}
        title="Subscription history and billing"
        description="Grants, extensions, plan changes, expiries and revocations, with billing records (latest 100 each)."
      >
        <form
          role="search"
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            void lookup();
          }}
        >
          <label htmlFor="subscription-history-email" className="sr-only">
            Member email
          </label>
          <input
            id="subscription-history-email"
            type="email"
            autoComplete="off"
            spellCheck={false}
            className="input sm:max-w-md"
            placeholder="name@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!canSearch || isSearching}>
            <Search className="h-3.5 w-3.5" />
            {isSearching ? 'Searching…' : 'Show history'}
          </button>
        </form>
        <p className="field-hint mt-2">Enter the member&apos;s full email address (exact match).</p>

        {error ? (
          <div className="mt-4">
            <ErrorState compact title="Member lookup failed" message={error} onRetry={() => void lookup()} isRetrying={isSearching} />
          </div>
        ) : found ? (
          <div className="mt-5 space-y-3">
            <p className="text-[13px] text-ink-300">
              <span className="font-medium text-ink-100">{found.member.displayName}</span> · {found.member.email} · on{' '}
              {found.entitlement.plan.name}
            </p>
            <MemberHistory userId={found.member.id} />
          </div>
        ) : null}
      </Panel>

      <Panel
        icon={<ScrollText />}
        title="Admin audit log"
        description="Every subscription, allowance and weight change made here is also recorded in the audit log."
        actions={
          <Link href="/audit-logs" className="btn btn-secondary btn-sm">
            <ExternalLink className="h-3.5 w-3.5" />
            Open audit logs
          </Link>
        }
      >
        <p className="text-[13px] text-ink-400">
          Each write and its audit entry are saved in one transaction, so a change is never kept without its audit row.
        </p>
      </Panel>
    </div>
  );
}
