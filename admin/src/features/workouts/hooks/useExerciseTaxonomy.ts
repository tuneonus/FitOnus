'use client';

import { useCallback, useEffect, useState } from 'react';
import { workoutsApi } from '../api';
import type { ExerciseTaxonomy } from '../types';

const EMPTY: ExerciseTaxonomy = { muscleGroups: [], equipment: [] };

/** Muscle groups and equipment (active and inactive), shared by the filters, the exercise editor and management. */
export function useExerciseTaxonomy() {
  const [taxonomy, setTaxonomy] = useState<ExerciseTaxonomy>(EMPTY);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      setTaxonomy(await workoutsApi.getTaxonomy());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load muscle groups and equipment.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let isMounted = true;
    workoutsApi
      .getTaxonomy()
      .then((data) => {
        if (isMounted) setTaxonomy(data);
      })
      .catch((err: unknown) => {
        if (isMounted) setError(err instanceof Error ? err.message : 'Failed to load muscle groups and equipment.');
      })
      .finally(() => {
        if (isMounted) setIsLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, []);

  return { taxonomy, isLoading, error, refresh };
}
