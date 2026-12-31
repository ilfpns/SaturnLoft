import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from '../store.ts';
import { fetchGates } from '../api.ts';
import { t } from '../i18n/index.ts';
import { doneGoals, type GoalDone } from './goalDone.ts';
import { SHEET_QUERY } from '../components/ResizablePanel.tsx';
import { useMedia } from '../hooks.ts';

/** stopped by the user (dev2-54) wins over the finished / waiting wording */
const noteKey = (d: GoalDone) => (d.stopped ? 'gd.stopped' : d.waiting ? 'gd.waiting' : 'gd.done');

/**
 * qa-27 U5: when a goal finishes while the app is open, a small card says so with [See the result] (opens the task panel).
 * Goals that were already done when the app loaded aren't announced. × or opening it dismisses it.
 */
/**
 * qa-30 A3: which notes show — a "waiting for approval" note is hidden while that project's Master panel is open (its chat
 * merge card is the same question, and on a phone the note would sit over that card's buttons). It comes back when the panel closes
 */
export const shownGoalCards = (cards: readonly GoalDone[], masterOpen: string | null | undefined): GoalDone[] => cards.filter((d) => !(d.waiting && masterOpen && d.officeId === masterOpen));

/** dev-85: a note hides by itself after this long (the finished goal stays in the activity log); hover / focus holds it */
export const GOAL_NOTE_MS = 10_000;
/**
 * dev-85: the note never covers an open side panel — it moves left of it (CSS --panel-inset); when the panel leaves less
 * than this much room (a phone sheet) the note waits until the panel closes
 */
export const NOTE_ROOM = 280;
export const noteFits = (panelInset: number, viewport: number, sheet = false): boolean => panelInset === 0 || (!sheet && viewport - panelInset >= NOTE_ROOM + 32);

type Box = { left: number; right: number; top: number; bottom: number };
/**
 * qa-35 C3: how far to raise the note so it clears the zoom dial (bottom left of the view). Where a side panel leaves the view
 * narrow (1024 with a panel) the note slides left over the dial; then it sits just above it. 0 = no overlap
 */
export function liftOver(note: Box, dock: Box | undefined, gap = 8): number {
  if (!dock) return 0;
  const overlap = note.left < dock.right && note.right > dock.left && note.top < dock.bottom && note.bottom > dock.top;
  return overlap ? Math.ceil(note.bottom - dock.top + gap) : 0;
}

export function GoalDoneNotice({ masterOpen }: { masterOpen?: string | null } = {}) {
  const tasks = useStore((s) => s.tasks);
  const gates = useStore((s) => s.gates);
  const loaded = useStore((s) => s.loaded);
  const seen = useRef<Set<string> | null>(null);
  const [cards, setCards] = useState<GoalDone[]>([]);
  // qa-29 N7: gates reach the store only when they change — on load, fetch them for projects whose finished work was merged,
  // so "waiting for approval" vs "done" is known before deciding what is old news
  const [gatesReady, setGatesReady] = useState(false);
  useEffect(() => {
    if (!loaded || gatesReady) return;
    const need = [...new Set(doneGoals(tasks, gates).filter((d) => d.waiting && !gates[d.officeId]).map((d) => d.officeId))];
    if (!need.length) return setGatesReady(true);
    let alive = true;
    void Promise.all(
      need.map((o) =>
        fetchGates(o).then(
          (r) => useStore.setState((s) => (s.gates[o] ? {} : { gates: { ...s.gates, [o]: r.gates } })),
          () => undefined,
        ),
      ),
    ).finally(() => alive && setGatesReady(true));
    return () => {
      alive = false;
    };
  }, [loaded]);
  useEffect(() => {
    if (!loaded || !gatesReady) return;
    const done = doneGoals(tasks, gates);
    if (!seen.current) {
      // already done (or waiting) on load: not news. A project whose gates couldn't be read may still flip waiting ↔ done — both old news
      const other = (d: GoalDone) => (d.waiting ? d.key.replace(/:waiting$/, '') : `${d.key}:waiting`);
      seen.current = new Set(done.flatMap((d) => (gates[d.officeId] || !d.waiting ? [d.key] : [d.key, other(d)])));
      return;
    }
    const fresh = done.filter((d) => !seen.current!.has(d.key));
    if (!fresh.length) return;
    for (const d of fresh) seen.current.add(d.key);
    setCards((c) => [...c.filter((x) => !fresh.some((f) => f.officeId === x.officeId)), ...fresh]);
  }, [tasks, gates, loaded, gatesReady]);
  const panelInset = useStore((s) => s.panelInset);
  const [held, setHeld] = useState(false);
  const shown = shownGoalCards(cards, masterOpen);
  const sheet = useMedia(SHEET_QUERY);
  const fits = noteFits(panelInset, typeof window === 'undefined' ? Infinity : window.innerWidth, sheet);
  const visible = fits && shown.length > 0;
  const keys = shown.map((d) => d.key).join('\n');
  // auto-hide: the timer runs only while the note is on screen and not held by the pointer / focus
  useEffect(() => {
    if (!visible || held) return;
    const id = setTimeout(() => setCards((c) => c.filter((x) => !keys.split('\n').includes(x.key))), GOAL_NOTE_MS);
    return () => clearTimeout(id);
  }, [visible, held, keys]);
  // qa-35 C3: measured after layout (and on resize); the note's own lift is taken off before comparing
  const stack = useRef<HTMLDivElement>(null);
  const [lift, setLift] = useState(0);
  useLayoutEffect(() => {
    if (!visible) return;
    const measure = () => {
      const el = stack.current;
      const dial = document.querySelector('.u-dial')?.getBoundingClientRect();
      if (!el) return;
      const r = el.getBoundingClientRect();
      const base = { left: r.left, right: r.right, top: r.top + lift, bottom: r.bottom + lift };
      const next = liftOver(base, dial && dial.width > 0 ? dial : undefined);
      if (next !== lift) setLift(next);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [visible, panelInset, keys, lift]);
  if (!visible) return null;
  const close = (key: string) => setCards((c) => c.filter((x) => x.key !== key));
  return (
    <div
      ref={stack}
      style={lift ? { transform: `translateY(-${lift}px)` } : undefined}
      className="takeover-notice-stack goal-done-stack"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setHeld(false)}
    >
      {shown.map((d) => (
        <div key={d.key} className="takeover-notice goal-done" role="status">
          <p title={t(noteKey(d), { goal: d.goal })}>{t(noteKey(d), { goal: d.goal })}</p>
          <button
            type="button"
            className="btn sm primary"
            onClick={() => {
              close(d.key);
              // waiting: open the merge approval; done: the result
              useStore.getState().openTask(d.officeId, d.taskId, d.waiting ? 'gates' : undefined);
            }}
          >
            {t(d.waiting ? 'gd.review' : 'gd.view')}
          </button>
          <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={() => close(d.key)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
