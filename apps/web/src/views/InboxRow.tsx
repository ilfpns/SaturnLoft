import type { CSSProperties } from 'react';
import type { InboxItem, InboxKind } from '@oma/shared';
import { useStore } from '../store.ts';
import { msgText, t, type Key } from '../i18n/index.ts';
import { relTime } from '../time.ts';
import { REMOTE } from '../remote/mode.ts';
import { StatusTile } from '../universe/icons.tsx';
import { QuestionCard } from '../universe/QuestionCard.tsx';
import { TeamApprovalCard } from '../universe/TeamApproval.tsx';
import { DeniedCard } from '../universe/DeniedCard.tsx';
import type { PermissionWait } from '../universe/masterFlow.ts';

/** the short kind word on an inbox row (qa-28 M2) */
const KIND_KEY: Record<InboxKind, Key> = {
  'merge-main': 'dh.kMerge',
  gate: 'ib.k.gate',
  'protected-review': 'ib.k.protected',
  permission: 'ib.k.permission',
  question: 'ib.k.question',
  'team-settings': 'ib.k.settings',
  'plan-preview': 'ib.k.preview',
  'contract-review': 'ib.k.contract',
  'goal-escalated': 'ib.k.escalated',
  'task-failed': 'ib.k.failed',
  'user-denied': 'ib.k.denied',
  'team-approval': 'ib.k.team',
};
const STUCK: ReadonlySet<InboxKind> = new Set(['goal-escalated', 'task-failed']);

/** where [Open] goes: the approvals for a gate, the task for a task, otherwise the project's Tasks */
export function openInboxItem(officeId: string, item: Pick<InboxItem, 'kind' | 'link' | 'taskIds'>): void {
  const s = useStore.getState();
  if (item.kind === 'merge-main' || item.kind === 'gate') return s.openTask(officeId, undefined, 'gates');
  // dev-88 A3: a question is about what the agent runs now; a finished task from its last question is not it
  const running = item.kind === 'permission' && item.link?.kind === 'agent' ? s.tasks.find((x) => x.office === officeId && x.status === 'running' && x.assigneeName === item.link!.id) : undefined;
  const taskId = running?.id ?? (item.link?.kind === 'task' ? item.link.id : item.taskIds?.length === 1 ? item.taskIds[0] : undefined);
  s.openTask(officeId, taskId);
}

/**
 * One "waiting for you" item from the server inbox (qa-28 M2): what · kind · how long · project, and [Open] (laptop).
 * Dashboard "Waiting" card and the Waiting popover; the answers themselves stay in Tasks and the Master panel
 */
/** qa-42 N6: the row's tag already says "실패했어요", so a one-task failure's title is just the task ("…: 실패했어요 · 실패했어요" read twice) */
export function inboxRowTitle(item: Pick<InboxItem, 'what'>): string {
  const p = item.what.params;
  if (item.what.code === 'inbox.failedOne' && typeof p?.title === 'string' && p.title) return p.title;
  if (item.what.code === 'inbox.failedMany' && typeof p?.n === 'number') return t('ib.failedMany', { n: p.n });
  return msgText(item.what);
}

export function InboxRow({ item, officeId, project, now, index = 0 }: { item: InboxItem; officeId: string; project?: string | undefined; now: number; index?: number }) {
  const title = inboxRowTitle(item);
  return (
    <div className="dh-item wpop-item ib-item" data-kind={item.kind} style={{ '--wi': index } as CSSProperties}>
      <div className="dh-item-h">
        <StatusTile tone={STUCK.has(item.kind) ? 'err' : 'wait'} />
        <b className="ez-ell" title={msgText(item.what)}>
          {title}
        </b>
        {/* dev-88 C11: a numbered question is "pick an answer", not "allow a command" */}
        <span className="dh-warn">{t(item.kind === 'permission' && item.perm?.kind === 'choice' ? 'ib.k.choice' : KIND_KEY[item.kind])}</span>
        <span className="dh-time">{relTime(item.since, now)}</span>
      </div>
      <div className="ez-dim ez-ell">{[project, item.why && !item.perm && !item.denied ? msgText(item.why) : undefined].filter(Boolean).join(' · ')}</div>
      {/* dev2-48: the agent's actual question, answerable right here (laptop) */}
      {!REMOTE && item.kind === 'permission' && item.perm && <QuestionCard officeId={officeId} wait={item.perm as PermissionWait} compact />}
      {/* dev2-52: the user said no to a command — try another way / drop the task, right here */}
      {!REMOTE && item.kind === 'user-denied' && item.denied && <DeniedCard officeId={officeId} taskId={item.denied.taskId} command={item.denied.command} />}
      {/* dev2-56: a team made outside the app, never OK'd — the roles and [맡기기] right here */}
      {!REMOTE && item.kind === 'team-approval' && item.team && <TeamApprovalCard officeId={officeId} prefix={item.team.prefix} roles={item.team.roles} />}
      {!REMOTE && (
        <div className="dh-btns">
          <button type="button" className="btn primary" onClick={() => openInboxItem(officeId, item)}>
            {item.kind === 'merge-main' || item.kind === 'gate' ? t('att.viewGates') : t('dh.viewTasks')}
          </button>
        </div>
      )}
    </div>
  );
}

/** a project's inbox before its items arrive (or on the phone, which gets only the count): "{n} to check · project" */
export function InboxCountRow({ officeId, n, project, index = 0 }: { officeId: string; n: number; project?: string | undefined; index?: number }) {
  return (
    <div className="dh-item wpop-item ib-item" style={{ '--wi': index } as CSSProperties}>
      <div className="dh-item-h">
        <StatusTile tone="wait" />
        <b className="ez-ell">{t('rm.inboxName', { n })}</b>
      </div>
      {project && <div className="ez-dim ez-ell">{project}</div>}
      {!REMOTE && (
        <div className="dh-btns">
          <button type="button" className="btn primary" onClick={() => useStore.getState().openTask(officeId)}>
            {t('dh.viewTasks')}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The inbox part of a "waiting for you" list (qa-28 M2), one entry per row: each project's items when loaded, else one
 * count row for it. `rows` = { key, officeId, item? , n? } so callers can cap them with the rest (dev-80 "+N more")
 */
export type InboxEntry = { key: string; officeId: string; item: InboxItem } | { key: string; officeId: string; n: number };
export function inboxEntries(inbox: readonly { officeId: string; n: number }[], items: Readonly<Record<string, readonly InboxItem[]>>): InboxEntry[] {
  return inbox.flatMap(({ officeId, n }): InboxEntry[] => {
    const list = items[officeId];
    return list?.length ? list.map((item) => ({ key: `${officeId}:${item.id}`, officeId, item })) : [{ key: `${officeId}:count`, officeId, n }];
  });
}
