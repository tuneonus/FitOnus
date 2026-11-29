'use client';

import { useCallback, useRef, useState } from 'react';
import { useToast } from '@/context/ToastContext';

/**
 * Runs one admin write at a time and reports it with a toast. Resolves true on success so the caller can close its
 * dialog and reload; on failure the server's message is shown and the dialog stays open for correction.
 */
export function useAdminMutation() {
  const { toast } = useToast();
  const [isBusy, setIsBusy] = useState(false);
  const inFlight = useRef(false);

  const run = useCallback(
    async (action: () => Promise<unknown>, successMessage: string, failureMessage: string): Promise<boolean> => {
      if (inFlight.current) return false;
      inFlight.current = true;
      setIsBusy(true);
      try {
        await action();
        toast.success(successMessage);
        return true;
      } catch (err) {
        toast.fromError(err, failureMessage);
        return false;
      } finally {
        inFlight.current = false;
        setIsBusy(false);
      }
    },
    [toast],
  );

  return { run, isBusy };
}
