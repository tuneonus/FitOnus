'use client';

import { useCallback, useRef, useState } from 'react';
import { usersApi, type AdminUserListItem } from '@/features/users';
import { MIN_LOOKUP_LENGTH, normalizeLookupQuery, rankEmailMatches } from '../utils/member-lookup';

const LOOKUP_LIMIT = 10;

/**
 * Finds members by email through the existing admin users API (`GET /users?search=`). Only the latest search may
 * update state, so a slow earlier response cannot overwrite a newer one.
 */
export function useMemberLookup() {
  const [results, setResults] = useState<AdminUserListItem[] | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latestRequest = useRef(0);

  const search = useCallback(async (raw: string) => {
    const query = normalizeLookupQuery(raw);
    const requestId = ++latestRequest.current;
    if (query.length < MIN_LOOKUP_LENGTH) {
      setResults(null);
      setError(null);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);
    setError(null);
    try {
      const { users } = await usersApi.listUsers({ search: query, page: 1, limit: LOOKUP_LIMIT });
      if (requestId === latestRequest.current) setResults(rankEmailMatches(users, query));
    } catch (err) {
      if (requestId === latestRequest.current) {
        setResults(null);
        setError(err instanceof Error ? err.message : 'Member lookup failed.');
      }
    } finally {
      if (requestId === latestRequest.current) setIsSearching(false);
    }
  }, []);

  return { results, isSearching, error, search };
}
