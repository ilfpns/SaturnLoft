import { useState } from 'react';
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
 */

/** the open project if it has a queued task waiting for an agent (no agent for its role / auto-start in progress), else the one with the oldest */
export function waitingOfficeOf(tasks: readonly Task[], current?: string | null): { officeId: string; n: number } | undefined {
  const waiting = tasks.filter((x) => x.office && x.status === 'queued' && (x.attention === 'no-agent-for-role' || x.reasonMsg?.code.startsWith('auto.')));
  const first = waiting.find((x) => x.office === current) ?? [...waiting].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))[0];
  if (!first?.office) return undefined;
  return { officeId: first.office, n: waiting.filter((x) => x.office === first.office).length };
}

export function HandoffOffer() {
  const view = useStore((s) => s.view);
  const tasks = useStore((s) => s.tasks);
  const current = useStore((s) => s.officeId);
  const w = waitingOfficeOf(tasks, current);
  const name = useStore((s) => (w ? Object.values(s.agents).find((a) => a.office?.id === w.officeId)?.office?.name : undefined));
  const active = !!w && view !== 'graph';
  const [status, reload] = useAutoStart(active ? w.officeId : undefined, active);
  const now = useNow(5_000);
  const [dlg, setDlg] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);
  const toast = (text: string) => useStore.getState().notify(text);
  const show = active && hidden !== w.officeId && (shouldOffer(status) || barAgents(status, now).length > 0);
  return (
    <>
      {show && (
        <div className="handoff-offer" role="region" aria-label={t('ho.aria', { n: w.n })}>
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
            <button type="button" className="icon-btn" onClick={() => setHidden(w.officeId)} aria-label={t('common.close')}>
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
