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
