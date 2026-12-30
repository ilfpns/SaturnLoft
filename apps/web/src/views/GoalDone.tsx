import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';
import { doneGoals, type GoalDone } from './goalDone.ts';

/**
 * qa-27 U5: when a goal finishes while the app is open, a small card says so with [See the result] (opens the task panel).
 * Goals that were already done when the app loaded aren't announced. × or opening it dismisses it.
 */
export function GoalDoneNotice() {
  const tasks = useStore((s) => s.tasks);
  const loaded = useStore((s) => s.loaded);
  const seen = useRef<Set<string> | null>(null);
  const [cards, setCards] = useState<GoalDone[]>([]);
  useEffect(() => {
    if (!loaded) return;
    const done = doneGoals(tasks);
    if (!seen.current) {
      seen.current = new Set(done.map((d) => d.key)); // already done on load: not news
      return;
    }
    const fresh = done.filter((d) => !seen.current!.has(d.key));
    if (!fresh.length) return;
    for (const d of fresh) seen.current.add(d.key);
    setCards((c) => [...c.filter((x) => !fresh.some((f) => f.officeId === x.officeId)), ...fresh]);
  }, [tasks, loaded]);
  if (!cards.length) return null;
  const close = (key: string) => setCards((c) => c.filter((x) => x.key !== key));
  return (
    <div className="takeover-notice-stack goal-done-stack">
      {cards.map((d) => (
        <div key={d.key} className="takeover-notice goal-done" role="status">
          <p>{t('gd.done', { goal: d.goal })}</p>
          <button
            type="button"
            className="btn sm primary"
            onClick={() => {
              close(d.key);
              useStore.getState().openTask(d.officeId, d.taskId);
            }}
          >
            {t('gd.view')}
          </button>
          <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={() => close(d.key)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
