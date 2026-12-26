import type { View } from './store.ts';

/** `g` 다음 키 → 이동할 화면 */
const CHORDS: Record<string, View> = { o: 'office', l: 'lobby', d: 'dashboard', t: 'graph', c: 'connections' };

export function chordTarget(key: string): View | undefined {
  return CHORDS[key.toLowerCase()];
}
