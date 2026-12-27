import { useState } from 'react';
import { leftKo, type AttentionItem, type HarnessAttentionItem } from '../dashModel.ts';
import { durationKo } from '../../time.ts';
import { officeLabel, t } from '../../i18n/index.ts';
import { Label, Notice, type Tone } from '../../components/ui.tsx';

/** 접힌 상태에서 보여 줄 카드 수 (16개면 KPI·표가 화면 밖으로 밀린다) */
export const ATTENTION_CAP = 6;
const EXPANDED_KEY = 'oma.attentionExpanded';

function readExpanded(): boolean {
  try {
    return sessionStorage.getItem(EXPANDED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeExpanded(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(EXPANDED_KEY, '1');
    else sessionStorage.removeItem(EXPANDED_KEY);
  } catch {
    // 이번 화면에서만
  }
}

const KIND_KEY = { waiting: 'att.waiting', error: 'status.errorShort', context: 'att.context' } as const satisfies Record<AttentionItem['kind'], string>;

const HARNESS_KIND_KEY = {
  'needs-human': 'att.h.needsHuman',
  'merge-conflict': 'att.h.mergeConflict',
  'gate-failed': 'att.h.gateFailed',
  'gate-pending': 'att.h.gatePending',
  'approval-waiting': 'att.h.approvalWaiting',
  stalled: 'att.h.stalled',
  'budget-stop': 'att.h.budgetStop',
  'rate-limited': 'att.h.rateLimited',
  'role-error': 'att.h.roleError',
  locked: 'att.h.locked',
  conflict: 'att.h.conflict',
} as const satisfies Record<HarnessAttentionItem['kind'], string>;

export const harnessKindLabel = (k: HarnessAttentionItem['kind']): string => t(HARNESS_KIND_KEY[k]);

/** 에이전트 알림 → 상태 톤 (색 + 글리프 + 단어) */
const KIND_TONE: Record<AttentionItem['kind'], Tone> = { waiting: 'wait', error: 'err', context: 'think' };
const harnessTone = (k: HarnessAttentionItem['kind']): Tone => (k === 'gate-pending' || k === 'approval-waiting' || k === 'stalled' || k === 'budget-stop' || k === 'rate-limited' ? 'wait' : 'err');

/** 맨 위 "확인 필요" 카드 줄 (brief-10 §3-5): 사람이 지금 봐야 할 것만 (에이전트 + 오피스 하네스). 0이면 블록을 숨긴다 */
export function AttentionStrip({
  items,
  harness = [],
  now,
  onOpen,
  onOpenTask,
}: {
  items: AttentionItem[];
  harness?: HarnessAttentionItem[];
  now: number;
  onOpen: (agentId: string) => void;
  onOpenTask?: (officeId: string, taskId?: string, panel?: 'gates' | 'conflicts') => void;
}) {
  // 펼침 상태는 탭(세션) 동안 기억한다
  const [expanded, setExpandedState] = useState(readExpanded);
  const setExpanded = (on: boolean) => {
    writeExpanded(on);
    setExpandedState(on);
  };
  if (items.length === 0 && harness.length === 0) return null;
  // 하네스 카드가 먼저, 상한은 합계 기준
  const total = items.length + harness.length;
  return (
    <section className="att" aria-label={t('cp.attention')}>
      <Label className="att-title">
        {t('cp.attention')} · {total}
      </Label>
      <ul className="att-list">
        {(expanded ? harness : harness.slice(0, ATTENTION_CAP)).map((it) => (
          <li key={it.key} className={`att-card harness ${it.kind}`}>
            <Notice
              tone={harnessTone(it.kind)}
              title={
                <span title={it.taskId}>
                  {it.title}
                  <span className="att-office"> · {it.officeName}</span>
                </span>
              }
              sub={
                <span title={it.text}>
                  {harnessKindLabel(it.kind)} — {it.text}
                  {it.since !== undefined && ` · ${t('time.ago', { d: durationKo(now - it.since) })}`}
                  {it.until !== undefined && ` · ${t('att.left', { d: leftKo(it.until - now) })}`}
                </span>
              }
              action={
                onOpenTask && (
                  <button className="btn sm" onClick={() => onOpenTask(it.officeId, it.taskId, it.kind === 'gate-pending' ? 'gates' : it.kind === 'conflict' ? 'conflicts' : undefined)}>
                    {it.kind === 'gate-pending' ? t('att.viewGates') : it.kind === 'conflict' ? t('att.viewConflicts') : t('att.viewGraph')}
                  </button>
                )
              }
            />
          </li>
        ))}
        {(expanded ? items : items.slice(0, Math.max(0, ATTENTION_CAP - harness.length))).map((it) => (
          <li key={`${it.kind}-${it.agent.id}`} className={`att-card ${it.kind}`}>
            <Notice
              tone={KIND_TONE[it.kind]}
              title={
                <span title={it.agent.id}>
                  {it.agent.name}
                  <span className="att-office"> · {officeLabel(it.office)}</span>
                </span>
              }
              sub={
                <span title={it.text}>
                  <span className="sr-only">{t(KIND_KEY[it.kind])}: </span>
                  {it.text}
                  {it.since !== undefined && ` · ${t('time.for', { d: durationKo(now - it.since) })}`}
                </span>
              }
              action={
                <button className="btn sm" onClick={() => onOpen(it.agent.id)}>
                  {t('att.viewOffice')}
                </button>
              }
            />
          </li>
        ))}
      </ul>
      {total > ATTENTION_CAP && (
        <button className="link-btn att-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t('common.collapse') : t('att.more', { n: total - ATTENTION_CAP })}
        </button>
      )}
    </section>
  );
}
