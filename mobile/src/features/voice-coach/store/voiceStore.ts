import { create } from 'zustand';

/** 'blocked': denied and the OS will no longer show its dialog, so only Settings can fix it. */
export type MicPermission = 'unknown' | 'granted' | 'denied' | 'blocked';

type VoiceState = {
  micPermission: MicPermission;
  setMicPermission: (p: MicPermission) => void;
};

export const useVoiceStore = create<VoiceState>((set) => ({
  micPermission: 'unknown',
  setMicPermission: (micPermission) => set({ micPermission })
}));
