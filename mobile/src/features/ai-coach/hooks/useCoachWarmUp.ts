import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { warmUpCoach } from '../services/coach-warmup';

/**
 * Wakes the AI Coach backend when a signed-in member opens the app or brings it back to the
 * foreground, so it is awake by the time they send a Coach message.
 */
export function useCoachWarmUp(): void {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);

  useEffect(() => {
    if (!isAuthenticated) return;
    void warmUpCoach();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void warmUpCoach();
    });
    return () => subscription.remove();
  }, [isAuthenticated]);
}
