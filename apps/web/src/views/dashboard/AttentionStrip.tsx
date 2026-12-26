import { useState } from 'react';
import type { AttentionItem } from '../dashModel.ts';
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

/** 맨 위 "주의 필요" 띠: 사람이 지금 봐야 할 것만 */
export function AttentionStrip({ items, now, onOpen }: { items: AttentionItem[]; now: number; onOpen: (agentId: string) => void }) {
  // 펼침 상태는 탭(세션) 동안 기억한다
  const [expanded, setExpandedState] = useState(readExpanded);
  const setExpanded = (on: boolean) => {
    writeExpanded(on);
    setExpandedState(on);
  };
  if (items.length === 0) {
    return (
      <div className="att-ok" role="status">
        <span className="att-ok-dot" aria-hidden />
        모두 정상입니다. 기다리는 에이전트, 오류, 컨텍스트 위험이 없습니다.
      </div>
    );
  }
  return (
    <section className="att" aria-label="주의 필요">
      <h2 className="att-title">
        주의 필요 <span className="att-count">{items.length}</span>
      </h2>
      <ul className="att-list">
        {(expanded ? items : items.slice(0, ATTENTION_CAP)).map((it) => (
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
      {items.length > ATTENTION_CAP && (
        <button className="link-btn att-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '접기' : `+${items.length - ATTENTION_CAP} 더 보기`}
        </button>
      )}
    </section>
  );
}
