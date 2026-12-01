import { useCallback, useEffect } from 'react';
import { AppState, Linking } from 'react-native';
import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  type PermissionResponse,
} from 'expo-audio';
import { useVoiceStore, type MicPermission } from '../store/voiceStore';

/** 'blocked' means the OS will not show its dialog again; only Settings can turn the mic on. */
function toState(res: PermissionResponse): MicPermission {
  if (res.granted) return 'granted';
  return res.canAskAgain ? 'denied' : 'blocked';
}

/**
 * Microphone access without an in-app pre-permission screen: the OS dialog is the only prompt.
 * The state is re-read on mount and whenever the app returns from Settings.
 */
export function useMicPermission({ requestOnMount = false }: { requestOnMount?: boolean } = {}) {
  const micPermission = useVoiceStore((s) => s.micPermission);
  const setMicPermission = useVoiceStore((s) => s.setMicPermission);

  /** Resolves true when recording may start, asking the OS only if it still can. */
  const ensure = useCallback(async (): Promise<boolean> => {
    try {
      let res = await getRecordingPermissionsAsync();
      if (!res.granted && res.canAskAgain) {
        res = await requestRecordingPermissionsAsync();
      }
      setMicPermission(toState(res));
      return res.granted;
    } catch {
      setMicPermission('denied');
      return false;
    }
  }, [setMicPermission]);

  const refresh = useCallback(async () => {
    try {
      setMicPermission(toState(await getRecordingPermissionsAsync()));
    } catch {
      // Keep the last known state.
    }
  }, [setMicPermission]);

  useEffect(() => {
    void (requestOnMount ? ensure() : refresh());
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refresh();
    });
    return () => sub.remove();
    // Mount-only: the request must not repeat on re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The button action for the "Microphone is off" state. */
  const fix = useCallback(async () => {
    if (micPermission === 'blocked') {
      await Linking.openSettings();
      return false;
    }
    return ensure();
  }, [micPermission, ensure]);

  return { micPermission, ensure, fix };
}
