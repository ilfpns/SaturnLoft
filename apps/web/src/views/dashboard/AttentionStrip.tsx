import type { AttentionItem, HarnessAttentionItem } from '../dashModel.ts';
import { durationKo } from '../../time.ts';

const KIND_LABEL: Record<AttentionItem['kind'], string> = { waiting: '사용자 대기', error: '오류', context: '컨텍스트 위험' };

export const HARNESS_KIND_LABEL: Record<HarnessAttentionItem['kind'], string> = {
  'needs-human': '하네스 · 사람이 결정',
  'merge-conflict': '하네스 · 병합 충돌',
  'gate-failed': '하네스 · 게이트 불통과',
  'gate-pending': '하네스 · 승인 대기 게이트',
  'approval-waiting': '하네스 · 승인 대기',
  stalled: '하네스 · 멈춤 경고',
  'budget-stop': '하네스 · 예산 중지',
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
  onOpenTask?: (officeId: string, taskId?: string, gates?: boolean) => void;
}) {
  if (items.length === 0 && harness.length === 0) {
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
        주의 필요 <span className="att-count">{items.length + harness.length}</span>
      </h2>
      <ul className="att-list">
        {harness.map((it) => (
          <li key={it.key} className={`att-card harness ${it.kind}`}>
            <div className="att-head">
              <span className="att-kind">{HARNESS_KIND_LABEL[it.kind]}</span>
              {it.since !== undefined && <span className="att-since">{durationKo(now - it.since)} 전</span>}
            </div>
            <div className="att-name" title={it.taskId}>
              {it.title}
              <span className="att-office">{it.officeName}</span>
            </div>
            <p className="att-text" title={it.text}>
              {it.text}
            </p>
            {onOpenTask && (
              <button className="att-go" onClick={() => onOpenTask(it.officeId, it.taskId, it.kind === 'gate-pending')}>
                {it.kind === 'gate-pending' ? '게이트 보기' : '작업 그래프에서 보기'}
              </button>
            )}
          </li>
        ))}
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
