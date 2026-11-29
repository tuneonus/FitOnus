'use client';

import React, { useState } from 'react';
import { Search, UserRound } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import type { AdminUserListItem } from '@/features/users';
import { useMemberLookup } from '../hooks/useMemberLookup';
import { MIN_LOOKUP_LENGTH, normalizeLookupQuery } from '../utils/member-lookup';
import { MemberPanel } from './MemberPanel';

export function MembersTab() {
  const { results, isSearching, error, search } = useMemberLookup();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<AdminUserListItem | null>(null);
  const canSearch = normalizeLookupQuery(query).length >= MIN_LOOKUP_LENGTH;

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSearch) return;
    setSelected(null);
    void search(query);
  };

  return (
    <div className="space-y-6">
      <Panel
        icon={<Search />}
        title="Find a member"
        description="Look up a member by email address to review their plan and AI allowance."
      >
        <form role="search" onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
          <label htmlFor="subscription-member-lookup" className="sr-only">
            Member email
          </label>
          <input
            id="subscription-member-lookup"
            type="search"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            className="input sm:max-w-md"
            placeholder="name@example.com"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!canSearch || isSearching}>
            <Search className="h-3.5 w-3.5" />
            {isSearching ? 'Searching…' : 'Look up'}
          </button>
        </form>
        <p className="field-hint mt-2">Enter at least {MIN_LOOKUP_LENGTH} characters of the email address.</p>

        {error ? (
          <div className="mt-4">
            <ErrorState
              compact
              title="Member lookup failed"
              message={error}
              onRetry={() => void search(query)}
              isRetrying={isSearching}
            />
          </div>
        ) : results ? (
          results.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                icon={<UserRound />}
                title="No member found"
                description="No account email contains that text. Check the address and try again."
              />
            </div>
          ) : (
            <div className="table-shell mt-4">
              <div className="table-scroll">
                <table className="data-table min-w-[560px]">
                  <thead>
                    <tr>
                      <th scope="col" className="pl-5">
                        Member
                      </th>
                      <th scope="col">Role</th>
                      <th scope="col">Status</th>
                      <th scope="col" className="pr-5 text-right">
                        <span className="sr-only">Open</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.map((user) => {
                      const isSelected = selected?.id === user.id;
                      return (
                        <tr key={user.id}>
                          <td className="pl-5">
                            <p className="truncate font-medium text-ink-100">{user.displayName}</p>
                            <p className="truncate text-xs text-ink-400">{user.email}</p>
                          </td>
                          <td>
                            <Badge variant={user.role === 'admin' ? 'admin' : 'member'}>{user.role}</Badge>
                          </td>
                          <td>
                            <Badge variant={user.status}>{user.status}</Badge>
                          </td>
                          <td className="pr-5 text-right">
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              aria-pressed={isSelected}
                              onClick={() => setSelected(user)}
                            >
                              {isSelected ? 'Selected' : 'Open'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )
        ) : null}
      </Panel>

      {selected ? <MemberPanel member={selected} onClose={() => setSelected(null)} /> : null}
    </div>
  );
}
