import { useEffect, useRef } from 'react';
import type { AgentState, HarnessRuntimeState, Task } from '@oma/shared';
import { useStore } from '../store.ts';
import { usePresence } from '../presence.ts';
import { useEscLayer } from '../escape.ts';
import { useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { detailText } from '../i18n/index.ts';
import { relTime } from '../time.ts';
import { officeOf, waitingFor, type InboxCountLike } from '../offices.ts';
import { useInboxItems } from '../inbox.ts';
import { InboxCountRow, InboxRow, inboxEntries } from '../views/InboxRow.tsx';
import { resumeCommand } from '../easy.ts';
import { REMOTE } from '../remote/mode.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { breakable } from '../components/breakable.tsx';
import { ACCEPT_RE } from '../views/dashboard/homeModel.ts';
import { LucideIcon, StatusTile } from './icons.tsx';
import { fetchGates } from '../api.ts';

/**
 * Waiting Agents popover (brief-30 §32–33): bottom right above the Activity bar (left of an open side panel; full width
 * on phones). Never at Space — the store closes it on any level / page change. From Space the waiting count first
 * zooms into the project with the oldest waiting item, then opens it there.
 */

/** the project whose waiting item is oldest (questions by time; approvals have no time and come after) */
export function oldestWaitingOffice(agents: Record<string, AgentState>, runtimes: Record<string, HarnessRuntimeState>, inbox: Readonly<Record<string, InboxCountLike>> = {}): string | undefined {
  const asking = Object.values(agents)
    .filter((a) => a.status === 'waiting-user')
    .sort((a, b) => (a.statusSince ?? a.lastTs) - (b.statusSince ?? b.lastTs))[0];
  if (asking) return officeOf(asking).id;
  // qa-28 M2: then a project whose inbox has something (failed work, escalated goal…), then pending approvals
  return Object.entries(inbox).find(([, c]) => c.n > 0)?.[0] ?? Object.values(runtimes).find((r) => (r.gatesPending ?? 0) > 0)?.officeId;
}

/** rail waiting count: at Space zoom into the oldest waiting project first, elsewhere toggle in place */
export function openWaiting(): void {
  const s = useStore.getState();
  if (s.view === 'lobby' && !s.classicView) {
    const id = oldestWaitingOffice(s.agents, s.runtimes, s.inbox);
    if (!id) return;
    s.enterOffice(id);
    s.setWaitingOpen(false, true);
    return;
  }
  s.setWaitingOpen(!s.waitingOpen);
}

export function WaitingPop() {
  const open = useStore((s) => s.waitingOpen && !(s.view === 'lobby' && !s.classicView));
  const agents = useStore((s) => s.agents);
  const runtimes = useStore((s) => s.runtimes);
  const tasks = useStore((s) => s.tasks);
  const inbox = useStore((s) => s.inbox);
  const inboxItems = useInboxItems();
  const now = useNow(15_000);
  const pop = usePresence(open);
  const box = useRef<HTMLDivElement>(null);
  const close = () => useStore.getState().setWaitingOpen(false);
  useEscLayer(close, { active: open });
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (!box.current?.contains(el) && !el.closest('.rail-badge-btn')) close();
    };
    window.addEventListener('mousedown', out);
    return () => window.removeEventListener('mousedown', out);
  }, [open]);
  if (!pop.mounted) return null;
  // qa-28 M2: the same list the count is made of — waiting agents, then each project's server inbox (fallback: approvals,
  // needs-a-human tasks for a project whose inbox isn't known)
  const w = waitingFor(agents, runtimes, undefined, tasks, inbox);
  const { questions, humans, n } = w;
  const approvals = w.approvals.map((a) => runtimes[a.officeId]!).filter(Boolean);
  const entries = inboxEntries(w.inbox, inboxItems);
  const projectName = (id: string) => Object.values(agents).find((a) => a.office?.id === id)?.office?.name;
  const s = useStore.getState;
  return (
    <div ref={box} className="wpop" role="dialog" aria-label={t('u.waitAria', { n })} data-state={pop.state} onAnimationEnd={pop.onAnimationEnd} inert={!open}>
      <header className="wpop-h">
        <span className="dh-wm">{t('dov.needsTitle')}</span>
        <span className="dh-aside">{n}</span>
        {/* brief-30 §36: the same ✕ as the side panel — ✕, Esc and an outside click all close it */}
        <button type="button" className="icon-btn u-x" onClick={close} aria-label={t('common.close')} title={t('rp.closeEsc')}>
          <LucideIcon name="x" size={16} />
        </button>
      </header>
      {n === 0 && <p className="dh-empty">{t('u.nothing')}</p>}
      {questions.map((a, i) => {
        const text = detailText(a.detail) ?? '';
        const cmd = !REMOTE ? resumeCommand(a) : undefined;
        return (
          <div key={a.id} className="dh-item wpop-item" style={{ '--wi': i } as React.CSSProperties}>
            <div className="dh-item-h">
              <StatusTile tone="wait" />
              <b className="ez-ell">{a.name}</b>
              <span className="dh-warn">{t(ACCEPT_RE.test(text) ? 'dh.kAccept' : 'dh.kReply')}</span>
              <span className="dh-time">{relTime(a.statusSince ?? a.lastTs, now)}</span>
            </div>
            <div className="ez-dim">{officeOf(a).name}</div>
            {text && <div className="mono dh-cmd breakable">{breakable(text)}</div>}
            <div className="dh-btns">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  s().enterOffice(officeOf(a).id);
                  s().select(a.id);
                }}
              >
                {t('dov.open')}
              </button>
              {cmd && <CopyButton text={cmd} className="btn primary" label={t('ez.answerCopy')} />}
            </div>
          </div>
        );
      })}
      {approvals.map((r, i) => (
        <div key={r.officeId} className="dh-item wpop-item" style={{ '--wi': questions.length + i } as React.CSSProperties}>
          <div className="dh-item-h">
            <StatusTile tone="wait" />
            <b className="ez-ell">{t('dh.mergeAsk')}</b>
            <span className="dh-warn">{t('dh.kMerge')}</span>
            {(r.gatesPending ?? 0) > 1 && <span className="dh-time">{t('dh.approvalN', { n: r.gatesPending ?? 0 })}</span>}
          </div>
          {!REMOTE && (
            <div className="dh-btns">
              <button type="button" className="btn primary" onClick={() => s().openTask(r.officeId, undefined, 'gates')}>
                {t('att.viewGates')}
              </button>
            </div>
          )}
        </div>
      ))}
      {humans.map((x, i) => (
        <HumanItem key={`${x.office}:${x.id}`} task={x} now={now} index={questions.length + approvals.length + i} />
      ))}
      {entries.map((e, i) => {
        const index = questions.length + approvals.length + humans.length + i;
        return 'item' in e ? (
          <InboxRow key={e.key} item={e.item} officeId={e.officeId} project={projectName(e.officeId)} now={now} index={index} />
        ) : (
          <InboxCountRow key={e.key} officeId={e.officeId} n={e.n} project={projectName(e.officeId)} index={index} />
        );
      })}
    </div>
  );
}

/** a harness task that stopped for a person (qa-27 B1) — the Waiting popover and the Dashboard "Waiting" card */
export function HumanItem({ task, now, index = 0 }: { task: Task; now: number; index?: number }) {
  const name = useStore((s) => Object.values(s.agents).find((a) => a.office?.id === task.office)?.office?.name);
  return (
    <div className="dh-item wpop-item" style={{ '--wi': index } as React.CSSProperties}>
      <div className="dh-item-h">
        <StatusTile tone="err" />
        <b className="ez-ell">{task.title}</b>
        <span className="dh-warn">{t('ta.needsHuman')}</span>
        {task.endedAt !== undefined && <span className="dh-time">{relTime(task.endedAt, now)}</span>}
      </div>
      {name && <div className="ez-dim">{name}</div>}
      {!REMOTE && task.office && (
        <div className="dh-btns">
          <button type="button" className="btn primary" onClick={() => useStore.getState().openTask(task.office!, task.id)}>
            {t('dh.viewTasks')}
          </button>
        </div>
      )}
    </div>
  );
}

/** merge clicked in the universe: open the approvals and say which branch (brief-30 §33 addendum, 을/를 chosen for it) */
export function openMerge(officeId: string | null): void {
  const s = useStore.getState();
  if (!officeId) return;
  s.openTask(officeId, undefined, 'gates');
  fetchGates(officeId).then(
    (r) => {
      const g = r.gates.find((x) => x.status === 'pending');
      const branch = g?.detail?.from ?? g?.summary;
      if (branch) useStore.getState().notify(t('u.mergeOpened', { branch }));
    },
    () => undefined,
  );
}
