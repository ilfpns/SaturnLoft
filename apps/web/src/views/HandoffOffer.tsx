import { useLayoutEffect, useRef, useState } from 'react';
import type { Task } from '@oma/shared';
import { useStore } from '../store.ts';
import { useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { AutoStartBar, AutoStartDialog, useAutoStart } from './AutoStart.tsx';
import { barAgents, shouldOffer } from './autoStartModel.ts';

/**
 * qa-23 M6: after "Hand off" outside the Tasks page (Universe, Space, project), a task that waits for a role with no
 * agent used to be invisible there. This floating card shows how many tasks wait, the "Start <role>" offer and the
 * agent start progress (trust / login screens) — the same bar as the Tasks page. Hidden on the Tasks page (it has its own).
 * qa-24 N3: only for the project on screen (project level), docked bottom right above the activity bar (top under the
 * head bar below 760 px) and the canvas fit box gives up its height (--offer-h). × is remembered per project + task set.
 */

/** the open project if it has a queued task waiting for an agent (no agent for its role / auto-start in progress), else the one with the oldest */
export function waitingOfficeOf(tasks: readonly Task[], current?: string | null): { officeId: string; n: number } | undefined {
  const waiting = tasks.filter((x) => x.office && x.status === 'queued' && (x.attention === 'no-agent-for-role' || x.reasonMsg?.code.startsWith('auto.')));
  const first = waiting.find((x) => x.office === current) ?? [...waiting].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))[0];
  if (!first?.office) return undefined;
  return { officeId: first.office, n: waiting.filter((x) => x.office === first.office).length };
}

const HIDDEN_PREFIX = 'oma.handoffHidden.';

/** the waiting task set of one project (sorted ids): a new waiting task brings a dismissed card back */
export function offerKey(tasks: readonly Task[], officeId: string): string {
  return tasks
    .filter((x) => x.office === officeId && x.status === 'queued' && (x.attention === 'no-agent-for-role' || x.reasonMsg?.code.startsWith('auto.')))
    .map((x) => x.id)
    .sort()
    .join(',');
}

type KV = Pick<Storage, 'getItem' | 'setItem'>;
const store = (): KV | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};
export const offerHidden = (officeId: string, key: string, kv: KV | undefined = store()): boolean => {
  try {
    return kv?.getItem(HIDDEN_PREFIX + officeId) === key;
  } catch {
    return false;
  }
};
export const hideOffer = (officeId: string, key: string, kv: KV | undefined = store()): void => {
  try {
    kv?.setItem(HIDDEN_PREFIX + officeId, key);
  } catch {
    /* private mode: hidden until reload only */
  }
};

export function HandoffOffer() {
  const view = useStore((s) => s.view);
  const tasks = useStore((s) => s.tasks);
  const current = useStore((s) => s.officeId);
  // only the project on screen (its project level — not Space, Dashboard, Tasks)
  const found = view === 'office' && current ? waitingOfficeOf(tasks, current) : undefined;
  const w = found?.officeId === current ? found : undefined;
  const name = useStore((s) => (w ? Object.values(s.agents).find((a) => a.office?.id === w.officeId)?.office?.name : undefined));
  const active = !!w;
  const [status, reload] = useAutoStart(active ? w.officeId : undefined, active);
  const now = useNow(5_000);
  const [dlg, setDlg] = useState<string | null>(null);
  const key = w ? offerKey(tasks, w.officeId) : '';
  const [, bump] = useState(0);
  const toast = (text: string) => useStore.getState().notify(text);
  const show = active && !offerHidden(w.officeId, key) && (shouldOffer(status) || barAgents(status, now).length > 0);
  // the canvas fit boxes (.u-fit / .office-fit / .stage-fit) give up the card's height so it covers nothing
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    const shell = el?.closest<HTMLElement>('.shell');
    if (!el || !shell) return;
    const set = () => shell.style.setProperty('--offer-h', `${Math.ceil(el.getBoundingClientRect().height) + 8}px`);
    set();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(set) : null;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      shell.style.removeProperty('--offer-h');
    };
  }, [show]);
  return (
    <>
      {show && (
        <div ref={box} className="handoff-offer" role="region" aria-label={t('ho.aria', { n: w.n })}>
          <div className="handoff-head">
            <span className="pill warn" role="img" aria-label={t('ho.aria', { n: w.n })}>
              {w.n}
            </span>
            <span className="handoff-title">{name ? t('ho.titleIn', { n: w.n, project: name }) : t('ho.title', { n: w.n })}</span>
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => {
                useStore.getState().openTask(w.officeId);
              }}
            >
              {t('ho.openTasks')}
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                hideOffer(w.officeId, key);
                bump((n) => n + 1);
              }}
              aria-label={t('common.close')}
            >
              ×
            </button>
          </div>
          <AutoStartBar officeId={w.officeId} status={status} now={now} onOffer={() => setDlg(w.officeId)} onToast={(text) => toast(text)} onChanged={reload} />
        </div>
      )}
      {dlg && <AutoStartDialog officeId={dlg} onClose={() => setDlg(null)} onStarted={() => reload()} onToast={(text) => toast(text)} />}
    </>
  );
}
