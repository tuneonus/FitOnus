import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking } from 'react-native';
import {
  RecordingPresets,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { File } from 'expo-file-system';
import { CoachApi } from '../services/coach-api';
import { speechService } from '../services/speech-service';
import { useMicPermission } from '@/features/voice-coach/hooks/useMicPermission';
import { useVoiceStore } from '@/features/voice-coach/store/voiceStore';
import { showToast } from '@/shared/stores/toastStore';
import { normalizeMobileApiError } from '@/services/error-normalizer';
import {
  hasReachedRecordingLimit,
  isAudioPayloadWithinLimit,
  judgeRecording,
  VOICE_AUDIO_TOO_LARGE_MESSAGE,
  VOICE_MAX_SECONDS,
} from '@/features/nutrition/utils/voice-recording-limit';

export type DictationPhase = 'idle' | 'recording' | 'transcribing';

/**
 * Speak-to-type for the Coach composer: record, transcribe, and hand the text back for editing before sending.
 * Problems surface as toasts, never as blocking alerts or extra screens.
 */
export function useDictation(onText: (text: string) => void) {
  const [phase, setPhase] = useState<DictationPhase>('idle');
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder, 250);
  const { ensure } = useMicPermission();
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const onTextRef = useRef(onText);
  useEffect(() => {
    onTextRef.current = onText;
  }, [onText]);

  const resetAudioMode = () =>
    setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (recorder.isRecording) recorder.stop().catch(() => {});
      void resetAudioMode();
    };
  }, [recorder]);

  const start = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      if (!(await ensure())) {
        if (useVoiceStore.getState().micPermission === 'blocked') {
          showToast({
            tone: 'warning',
            message: 'Microphone is off for FitOnus.',
            actionLabel: 'Settings',
            onAction: () => void Linking.openSettings(),
          });
        }
        return;
      }
      void speechService.stop();
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      // The native recorder stops itself at the limit even if JS is busy.
      recorder.record({ forDuration: VOICE_MAX_SECONDS });
      setPhase('recording');
    } catch (err: unknown) {
      showToast({
        tone: 'error',
        message: normalizeMobileApiError(err, 'Could not start the microphone.').userMessage,
      });
      setPhase('idle');
    } finally {
      busyRef.current = false;
    }
  }, [ensure, recorder]);

  const cancel = useCallback(async () => {
    try {
      if (recorder.isRecording) await recorder.stop();
    } catch {
      // Discarding anyway.
    }
    void resetAudioMode();
    setPhase('idle');
  }, [recorder]);

  /** Stops and transcribes; `deliver` overrides where the text goes (e.g. send it straight away). */
  const finish = useCallback(async (deliver?: (text: string) => void) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setPhase('transcribing');
    try {
      const durationMs = recorder.getStatus().durationMillis;
      await recorder.stop();
      void resetAudioMode();
      if (durationMs > 0 && judgeRecording(durationMs) === 'too_short') {
        showToast({ message: 'Hold on a little longer, then tap done.' });
        return;
      }
      const uri = recorder.uri;
      if (!uri) return;
      const base64 = await new File(uri).base64();
      if (!base64) {
        showToast({ message: "We couldn't hear anything. Try again." });
        return;
      }
      if (!isAudioPayloadWithinLimit(base64)) {
        showToast({ tone: 'error', message: VOICE_AUDIO_TOO_LARGE_MESSAGE });
        return;
      }
      const { transcript } = await CoachApi.transcribeAudio({ mimeType: 'audio/m4a', base64 });
      const text = transcript?.trim();
      if (!text) {
        showToast({ message: "We couldn't hear any speech. Try again." });
        return;
      }
      if (mountedRef.current) (deliver ?? onTextRef.current)(text);
    } catch (err: unknown) {
      showToast({
        tone: 'error',
        message: normalizeMobileApiError(err, 'Could not turn your voice into text. Try again.').userMessage,
      });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setPhase('idle');
    }
  }, [recorder]);

  // Finish by itself at the time limit.
  useEffect(() => {
    if (phase === 'recording' && hasReachedRecordingLimit(recorderState.durationMillis)) {
      void finish();
    }
  }, [phase, recorderState.durationMillis, finish]);

  return { phase, durationMillis: recorderState.durationMillis, start, cancel, finish };
}
