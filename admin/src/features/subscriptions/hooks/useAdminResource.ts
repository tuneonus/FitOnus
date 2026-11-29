'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export interface AdminResource<T> {
  data: T | null;
  error: string | null;
  isLoading: boolean;
  reload: () => Promise<void>;
}

/**
 * Loads one admin API resource and reloads it on demand. `key` identifies what is loaded (null skips loading); only
 * the latest request may update state, so a slow earlier response cannot overwrite a newer one.
 */
export function useAdminResource<T>(key: string | null, load: () => Promise<T>): AdminResource<T> {
  // Data is stored with the key it was loaded for, so a key change never shows the previous record's data.
  const [result, setResult] = useState<{ key: string; data: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(key !== null);
  const latest = useRef(0);
  const loadRef = useRef(load);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const run = useCallback(async () => {
    const requestId = ++latest.current;
    if (key === null) {
      setError(null);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const data = await loadRef.current();
      if (requestId === latest.current) setResult({ key, data });
    } catch (err) {
      if (requestId === latest.current) setError(err instanceof Error ? err.message : 'Request failed.');
    } finally {
      if (requestId === latest.current) setIsLoading(false);
    }
  }, [key]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount and when the key changes
    void run();
  }, [run]);

  const data = result !== null && result.key === key ? result.data : null;
  return { data, error, isLoading, reload: run };
}
