import { useState } from 'react';
import { useMedia } from '../../hooks.ts';
import { agentRank, harnessRank, leftKo, shortReason, type AttentionItem, type HarnessAttentionItem } from '../dashModel.ts';
import { GATE_QUESTION } from '../GatesPanel.tsx';
import { failedStepWord } from '../TaskSide.tsx';
import { durationKo } from '../../time.ts';
import { officeLabel, t } from '../../i18n/index.ts';
import { Label, Notice, type Tone } from '../../components/ui.tsx';

/** 접힌 상태에서 보여 줄 카드 수 (1440: 3열 1줄, 1024: 2열, 390: 1열 — 목록이 밀리지 않게) */
export const ATTENTION_CAP = 3;
/** ≤600: 1열 2장 */
const NARROW_CAP = 2;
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

const KIND_KEY = { waiting: 'sta.wait', error: 'sta.err', context: 'att.context' } as const satisfies Record<AttentionItem['kind'], string>;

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

type Card = { h: HarnessAttentionItem; a?: undefined; rank: number } | { a: AttentionItem; h?: undefined; rank: number };

/** 하네스 카드 → 쉬운 말 제목·보조 줄 (brief-10 fix-2 P1-1) */
function harnessCopy(it: HarnessAttentionItem, now: number): { title: string; sub: string } {
  const ago = it.since !== undefined ? ` · ${t('time.ago', { d: durationKo(now - it.since) })}` : '';
  if (it.kind === 'gate-pending' && it.gate) {
    const more = it.count && it.count > 1 ? ` · ${t('hatt.gatesMore', { n: it.count - 1 })}` : '';
    return { title: GATE_QUESTION[it.gate], sub: `${t('hatt.gateAsk', { office: it.officeName })}${more}` };
  }
  if (it.kind === 'gate-failed') {
    const reason = shortReason(it.text);
    return { title: it.title, sub: `${it.step ? failedStepWord({ id: it.step, ...(it.outside ? { outside: true as const } : {}), ...(it.cantRun ? { cantRun: true as const } : {}) }) : t('ta.gateFailed')}${reason ? ` · ${reason}` : ''}${ago}` };
  }
  const left = it.until !== undefined ? ` · ${t('att.left', { d: leftKo(it.until - now) })}` : '';
  return { title: `${it.title} · ${it.officeName}`, sub: `${harnessKindLabel(it.kind)}: ${it.text}${ago}${left}` };
}

/** 맨 위 "확인 필요" 카드 줄 (brief-10 §3-5): 사람이 지금 봐야 할 것만 (에이전트 + 오피스 하네스). 0이면 블록을 숨긴다.
 *  순서는 사람에게 묻는 것 → 막힘·실패 → 경고, 접힌 상태는 최대 ATTENTION_CAP장 */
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
  const cap = useMedia('(max-width: 600px)') ? NARROW_CAP : ATTENTION_CAP;
  const setExpanded = (on: boolean) => {
    writeExpanded(on);
    setExpandedState(on);
  };
  if (items.length === 0 && harness.length === 0) return null;
  // 같은 순위 안에서는 하네스 먼저 (안정 정렬)
  const cards: Card[] = [...harness.map((h): Card => ({ h, rank: harnessRank(h.kind) })), ...items.map((a): Card => ({ a, rank: agentRank(a.kind) }))].sort((x, y) => x.rank - y.rank);
  const total = cards.length;
  const shown = expanded ? cards : cards.slice(0, cap);
  return (
    <section className="att" aria-label={t('att.waitingAria', { n: total })}>
      {/* brief-30 §14: English title on every screen, bare count; screen readers get the UI-language sentence */}
      <Label className="att-title">
        <span aria-hidden="true">
          {t('cp.attention')} · {total}
        </span>
      </Label>
      <ul className="att-list">
        {shown.map((c) => {
          if (c.h) {
            const it = c.h;
            const copy = harnessCopy(it, now);
            return (
              <li key={it.key} className={`att-card harness ${it.kind}`}>
                <Notice
                  tone={harnessTone(it.kind)}
                  title={<span title={it.taskId ?? it.officeName}>{copy.title}</span>}
                  sub={<span title={it.text}>{copy.sub}</span>}
                  action={
                    onOpenTask && (
                      <button className="btn sm" onClick={() => onOpenTask(it.officeId, it.taskId, it.kind === 'gate-pending' ? 'gates' : it.kind === 'conflict' ? 'conflicts' : undefined)}>
                        {it.kind === 'gate-pending' ? t('att.viewGates') : it.kind === 'conflict' ? t('att.viewConflicts') : t('att.viewGraph')}
                      </button>
                    )
                  }
                />
              </li>
            );
          }
          const it = c.a;
          return (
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
                    {it.since !== undefined && <span className="time-pill">{t('time.for', { d: durationKo(now - it.since) })}</span>}
                  </span>
                }
                action={
                  <button className="btn sm" onClick={() => onOpen(it.agent.id)}>
                    {t('att.viewOffice')}
                  </button>
                }
              />
            </li>
          );
        })}
      </ul>
      {total > cap && (
        <button className="link-btn att-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t('common.collapse') : t('att.more', { n: total - cap })}
        </button>
      )}
    </section>
  );
}
