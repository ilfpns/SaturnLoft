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

const SEEN_KEY = 'oma.phonePauseSeen';

/** "reason@pausedAt" — one pause event (an older server sends no pausedAt: per page only) */
export const pauseEventKey = (s: RemoteStatus | null): string | null => {
  const p = phonePause(s);
  return p ? `${p}@${s?.pausedAt ?? 'page'}` : null;
};

/** The pause toast was already shown for this event (any tab, any reload — qa-17 B3) */
export function pauseSeen(key: string): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === key;
  } catch {
    return false;
  }
}

export function markPauseSeen(key: string): void {
  if (key.endsWith('@page')) return;
  try {
    localStorage.setItem(SEEN_KEY, key);
  } catch {
    // storage blocked: once per page only
  }
}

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
