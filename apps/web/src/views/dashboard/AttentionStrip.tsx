import { useState } from 'react';
import { leftKo, type AttentionItem, type HarnessAttentionItem } from '../dashModel.ts';
import { durationKo } from '../../time.ts';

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

const KIND_LABEL: Record<AttentionItem['kind'], string> = { waiting: '사용자 대기', error: '오류', context: '컨텍스트 위험' };

export const HARNESS_KIND_LABEL: Record<HarnessAttentionItem['kind'], string> = {
  'needs-human': '하네스 · 사람이 결정',
  'merge-conflict': '하네스 · 병합 충돌',
  'gate-failed': '하네스 · 게이트 불통과',
  'gate-pending': '하네스 · 승인 대기 게이트',
  'approval-waiting': '하네스 · 승인 대기',
  stalled: '하네스 · 멈춤 경고',
  'budget-stop': '하네스 · 예산 중지',
  'rate-limited': '하네스 · 레이트리밋',
  'role-error': '하네스 · 역할 설정 오류',
  locked: '하네스 · 다른 서버가 실행 중',
  conflict: '하네스 · 다른 하네스와 충돌',
};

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
        모두 정상입니다. 기다리는 에이전트, 오류, 컨텍스트 위험이 없습니다.
      </div>
    );
  }
  // 하네스 카드가 먼저, 상한은 합계 기준
  const total = items.length + harness.length;
  return (
    <section className="att" aria-label="주의 필요">
      <h2 className="att-title">
        주의 필요 <span className="att-count">{total}</span>
      </h2>
      <ul className="att-list">
        {(expanded ? harness : harness.slice(0, ATTENTION_CAP)).map((it) => (
          <li key={it.key} className={`att-card harness ${it.kind}`}>
            <div className="att-head">
              <span className="att-kind">{HARNESS_KIND_LABEL[it.kind]}</span>
              {it.since !== undefined && <span className="att-since">{durationKo(now - it.since)} 전</span>}
              {it.until !== undefined && <span className="att-since">{leftKo(it.until - now)} 남음</span>}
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
                {it.kind === 'gate-pending' ? '게이트 보기' : it.kind === 'conflict' ? '충돌 보기' : '작업 그래프에서 보기'}
              </button>
            )}
          </li>
        ))}
        {(expanded ? items : items.slice(0, Math.max(0, ATTENTION_CAP - harness.length))).map((it) => (
          <li key={`${it.kind}-${it.agent.id}`} className={`att-card ${it.kind}`}>
            <div className="att-head">
              <span className="att-kind">{KIND_LABEL[it.kind]}</span>
              {it.since !== undefined && <span className="att-since">{durationKo(now - it.since)}째</span>}
            </div>
            <div className="att-name" title={it.agent.id}>
              {it.agent.name}
              <span className="att-office">{it.office.name}</span>
            </div>
            <p className="att-text" title={it.text}>
              {it.text}
            </p>
            <button className="att-go" onClick={() => onOpen(it.agent.id)}>
              오피스에서 보기
            </button>
          </li>
        ))}
      </ul>
      {total > ATTENTION_CAP && (
        <button className="link-btn att-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '접기' : `+${total - ATTENTION_CAP} 더 보기`}
        </button>
      )}
    </section>
  );
}
