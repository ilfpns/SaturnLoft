import { create } from 'zustand';
import type { RemoteStatus } from '@oma/shared';
import { fetchRemoteStatus } from './api.ts';

/** Laptop side: is phone access listening? (the header "Phone access on" chip — sec-15 S1 — and the settings page share it) */
interface PhoneStatusStore {
  status: RemoteStatus | null;
  set: (s: RemoteStatus) => void;
  refresh: () => Promise<void>;
}

export const usePhoneStatus = create<PhoneStatusStore>((set) => ({
  status: null,
  set: (status) => set({ status }),
  refresh: async () => {
    try {
      set({ status: await fetchRemoteStatus() });
    } catch {
      // older server / offline: keep the last value
    }
  },
}));

/** The server stopped listening by itself (not the user's kill switch) — the laptop says so outside Phone access too */
export type PhonePause = 'paused-after-restart' | 'idle-off' | 'network-changed';
const PAUSES = new Set<string>(['paused-after-restart', 'idle-off', 'network-changed'] satisfies PhonePause[]);

export function phonePause(s: RemoteStatus | null): PhonePause | null {
  return s && !s.running && s.error && PAUSES.has(s.error) ? (s.error as PhonePause) : null;
}

/** Header hint only while it is still saved as on and needs one click (idle-off also turns the setting off: toast only) */
export const pauseNeedsHint = (s: RemoteStatus | null): boolean => {
  const p = phonePause(s);
  return !!p && p !== 'idle-off' && !!s?.settings.enabled;
};

const POLL_MS = 30_000;

/** Poll while the laptop UI is open (the server can turn it off by itself: network change, 12 h idle) */
export function watchPhoneStatus(): () => void {
  void usePhoneStatus.getState().refresh();
  const timer = setInterval(() => void usePhoneStatus.getState().refresh(), POLL_MS);
  return () => clearInterval(timer);
}

/** "1:42" */
export function mmss(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
