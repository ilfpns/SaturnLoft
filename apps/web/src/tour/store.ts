import { create } from 'zustand';
import { readTour, writeTour } from './engine.ts';

/** the running tour (onb-4): which step, and whether it's on. Progress is kept in this browser only (`oma.tour`) */
interface TourStore {
  active: boolean;
  step: number;
  start: (step?: number) => void;
  go: (step: number) => void;
  stop: (closed: 'done' | 'skipped') => void;
}

const storage = () => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

/** how many stops the main tour has (set by steps.ts; the store doesn't import the steps to stay light) */
let total = 8;
export const setTourLength = (n: number) => {
  total = n;
};

export const useTour = create<TourStore>((set) => ({
  active: false,
  step: 0,
  start: (step = 0) => {
    writeTour(storage(), { step });
    set({ active: true, step });
  },
  go: (step) => {
    writeTour(storage(), { step });
    set({ step });
  },
  stop: (closed) => {
    const s = readTour(storage(), total);
    writeTour(storage(), { step: s?.step ?? 0, closed });
    set({ active: false });
  },
}));

/** app-wide shortcuts and canvas keys pause while the tour runs */
export const isTourActive = (): boolean => useTour.getState().active;
