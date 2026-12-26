import type { AttentionItem } from '../dashModel.ts';
import { durationKo } from '../../time.ts';

const KIND_LABEL: Record<AttentionItem['kind'], string> = { waiting: '사용자 대기', error: '오류', context: '컨텍스트 위험' };

/** 맨 위 "주의 필요" 띠: 사람이 지금 봐야 할 것만 */
export function AttentionStrip({ items, now, onOpen }: { items: AttentionItem[]; now: number; onOpen: (agentId: string) => void }) {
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
        {items.map((it) => (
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
    </section>
  );
}
