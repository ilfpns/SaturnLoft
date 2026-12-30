import { useLayoutEffect, useRef, useState } from 'react';
import { labels, t } from '../i18n/index.ts';
import { StatusPill } from '../components/ui.tsx';
import { Breakable, breakable } from '../components/breakable.tsx';
import { detailPathIn, isNone, parseSummary, STATUS_TONE, statusOf, valueParts, type SummaryField, type SummaryStatus } from './resultSummaryModel.ts';

const FIELD_LABEL: Record<SummaryField, string> = labels({
  status: 'rs.status',
  changed: 'rs.changed',
  verify: 'rs.verify',
  risks: 'rs.risks',
  'needs-decision': 'rs.needsDecision',
  blocking: 'rs.blocking',
  detail: 'rs.detail',
});
const CHIP: Record<SummaryStatus, string> = labels({ done: 'rs.chipDone', failed: 'rs.chipFailed', partial: 'rs.chipPartial', blocked: 'rs.chipBlocked' });
const CHIP_ARIA: Record<SummaryStatus, string> = labels({ done: 'rs.ariaDone', failed: 'rs.ariaFailed', partial: 'rs.ariaPartial', blocked: 'rs.ariaBlocked' });

/** 값 한 칸: 경로·명령은 mono + breakable, 줄바꿈 유지 */
function Value({ text }: { text: string }) {
  return (
    <>
      {valueParts(text).map((p, i) =>
        p.mono ? (
          <code key={i} className="rs-mono">
            {breakable(p.text)}
          </code>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** 3줄까지, 넘치면 "더 보기" (dev-70) */
function Clamped({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setOver(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  return (
    <>
      <div ref={ref} className={`rs-val${open ? '' : ' rs-clamp'}`}>
        <Value text={text} />
      </div>
      {(over || open) && (
        <button type="button" className="rs-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('rs.less') : t('rs.more')}
        </button>
      )}
    </>
  );
}

/**
 * 결과 요약 (2층 형식의 요약 파일, D45): 필드를 화면 언어 이름표로 나눠 보여 준다. 값은 에이전트가 쓴 그대로
 * (예전 영어 요약도 번역하지 않는다). 형식이 아니면 예전처럼 글 그대로
 */
export function ResultSummary({ text, onDetail }: { text: string; onDetail?: () => void }) {
  const parsed = parseSummary(text);
  if (!parsed) return <pre className="modal-pre">{text}</pre>;
  // "detail: none"은 링크가 없으니 줄째 감춘다 (qa-24 C3)
  const rows = parsed.filter((r) => !(r.key === 'detail' && isNone(r.value)));
  return (
    <dl className="rs-list">
      {rows.map((r, i) => {
        let body;
        if (r.key === 'status') {
          const s = statusOf(r.value);
          body = (
            <div className="rs-val rs-status">
              {s.status && (
                <StatusPill tone={STATUS_TONE[s.status]} aria={CHIP_ARIA[s.status]}>
                  {CHIP[s.status]}
                </StatusPill>
              )}
              {s.rest && (
                <span>
                  <Value text={s.rest} />
                </span>
              )}
            </div>
          );
        } else if (r.key === 'detail') {
          const path = detailPathIn(r.value);
          body =
            path && onDetail ? (
              <div className="rs-val">
                <button type="button" className="rs-link" title={t('rs.openDetail', { path })} aria-label={t('rs.openDetail', { path })} onClick={onDetail}>
                  <Breakable text={path} />
                </button>
              </div>
            ) : (
              <div className="rs-val">
                <Value text={r.value} />
              </div>
            );
        } else body = <Clamped text={r.value} />;
        return (
          <div key={i} className={`rs-row rs-k-${r.key}`}>
            <dt>{FIELD_LABEL[r.key]}</dt>
            <dd>{body}</dd>
          </div>
        );
      })}
    </dl>
  );
}
