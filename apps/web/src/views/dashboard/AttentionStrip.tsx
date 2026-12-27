import { useState } from 'react';
import { leftKo, type AttentionItem, type HarnessAttentionItem } from '../dashModel.ts';
import { durationKo } from '../../time.ts';
import { officeLabel, t } from '../../i18n/index.ts';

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

/** 맨 위 "주의 필요" 띠: 사람이 지금 봐야 할 것만 (에이전트 + 오피스 하네스) */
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
  if (items.length === 0 && harness.length === 0) {
    return (
      <div className="att-ok" role="status">
        <span className="att-ok-dot" aria-hidden />
        {t('att.allGood')}
      </div>
    );
  }
  // 하네스 카드가 먼저, 상한은 합계 기준
  const total = items.length + harness.length;
  return (
    <section className="att" aria-label={t('cp.attention')}>
      <h2 className="att-title">
        {t('cp.attention')} <span className="att-count">{total}</span>
      </h2>
      <ul className="att-list">
        {(expanded ? harness : harness.slice(0, ATTENTION_CAP)).map((it) => (
          <li key={it.key} className={`att-card harness ${it.kind}`}>
            <div className="att-head">
              <span className="att-kind">{harnessKindLabel(it.kind)}</span>
              {it.since !== undefined && <span className="att-since">{t('time.ago', { d: durationKo(now - it.since) })}</span>}
              {it.until !== undefined && <span className="att-since">{t('att.left', { d: leftKo(it.until - now) })}</span>}
            </div>
            <div className="att-name" title={it.taskId}>
              {it.title}
              <span className="att-office">{it.officeName}</span>
            </div>
            <p className="att-text" title={it.text}>
              {it.text}
            </p>
            {onOpenTask && (
              <button className="att-go" onClick={() => onOpenTask(it.officeId, it.taskId, it.kind === 'gate-pending' ? 'gates' : it.kind === 'conflict' ? 'conflicts' : undefined)}>
                {it.kind === 'gate-pending' ? t('att.viewGates') : it.kind === 'conflict' ? t('att.viewConflicts') : t('att.viewGraph')}
              </button>
            )}
          </li>
        ))}
        {(expanded ? items : items.slice(0, Math.max(0, ATTENTION_CAP - harness.length))).map((it) => (
          <li key={`${it.kind}-${it.agent.id}`} className={`att-card ${it.kind}`}>
            <div className="att-head">
              <span className="att-kind">{t(KIND_KEY[it.kind])}</span>
              {it.since !== undefined && <span className="att-since">{t('time.for', { d: durationKo(now - it.since) })}</span>}
            </div>
            <div className="att-name" title={it.agent.id}>
              {it.agent.name}
              <span className="att-office">{officeLabel(it.office)}</span>
            </div>
            <p className="att-text" title={it.text}>
              {it.text}
            </p>
            <button className="att-go" onClick={() => onOpen(it.agent.id)}>
              {t('att.viewOffice')}
            </button>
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
