import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store.ts';
import { fetchGates } from '../api.ts';
import { t } from '../i18n/index.ts';
import { doneGoals, type GoalDone } from './goalDone.ts';

/**
 * qa-27 U5: when a goal finishes while the app is open, a small card says so with [See the result] (opens the task panel).
 * Goals that were already done when the app loaded aren't announced. × or opening it dismisses it.
 */
/**
 * qa-30 A3: which notes show — a "waiting for approval" note is hidden while that project's Master panel is open (its chat
 * merge card is the same question, and on a phone the note would sit over that card's buttons). It comes back when the panel closes
 */
export const shownGoalCards = (cards: readonly GoalDone[], masterOpen: string | null | undefined): GoalDone[] => cards.filter((d) => !(d.waiting && masterOpen && d.officeId === masterOpen));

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
  const shown = shownGoalCards(cards, masterOpen);
  if (!shown.length) return null;
  const close = (key: string) => setCards((c) => c.filter((x) => x.key !== key));
  return (
    <div className="takeover-notice-stack goal-done-stack">
      {shown.map((d) => (
        <div key={d.key} className="takeover-notice goal-done" role="status">
          <p title={t(d.waiting ? 'gd.waiting' : 'gd.done', { goal: d.goal })}>{t(d.waiting ? 'gd.waiting' : 'gd.done', { goal: d.goal })}</p>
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
