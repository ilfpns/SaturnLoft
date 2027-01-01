import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore, type Data } from '../store.ts';
import { t } from '../i18n/index.ts';
import { useMedia } from '../hooks.ts';
import { HarnessDialog } from './HarnessDialog.tsx';

/** 세 단계를 다 끝낸 적이 있나 (한 번 저절로 닫힌 뒤에는 더보기 › 시작하기로만 다시 연다) */
export const FIRST_RUN_DONE_KEY = 'oma.firstRunDone';

export interface FirstRunSteps {
  agents: number;
  harness: boolean;
  assigned: boolean;
}

/** 시작하기 3단계: 에이전트 찾기 · 하네스 켜기 · 첫 일 맡기기 */
export function firstRunSteps(s: Pick<Data, 'agents' | 'runtimes' | 'tasks'>, officeId?: string | null): FirstRunSteps {
  // 하네스: 지금 프로젝트 기준 (프로젝트를 안 골랐으면 아무 프로젝트나). 다른 SaturnLoft가 잡은(locked) 것은 세지 않는다
  // dev2-56: a team waiting for the user's OK (made outside the app) isn't connected yet
  const own = Object.entries(s.runtimes).filter(([, r]) => r.state !== 'locked' && !r.teamApproval);
  return {
    agents: Object.keys(s.agents).length,
    harness: officeId ? own.some(([id]) => id === officeId) : own.length > 0,
    // qa-40 m7: work held until the user OKs a team made outside the app isn't handed off yet
    assigned: s.tasks.some((task) => !!task.office && !s.runtimes[task.office]?.teamApproval),
  };
}

const allDone = (s: FirstRunSteps) => s.agents > 0 && s.harness && s.assigned;

function readDone(): boolean {
  try {
    return localStorage.getItem(FIRST_RUN_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * 처음 쓸 때 "시작하기" 카드 (brief-27 §3-3): 프로젝트 화면 왼쪽 위, 닫을 수 있다.
 * 세 단계를 다 하면 한 번 저절로 사라지고, 더보기 › 시작하기에서 다시 볼 수 있다.
 */
export function FirstRun() {
  const hidden = useStore((s) => s.firstRunHidden);
  const setHidden = useStore((s) => s.setFirstRunHidden);
  const loaded = useStore((s) => s.loaded);
  const officeId = useStore((s) => s.officeId);
  const steps = useStore(useShallow((s) => firstRunSteps(s, s.officeId)));
  const officeHarness = useStore((s) => !!(s.officeId && s.runtimes[s.officeId]));
  const [setup, setSetup] = useState(false);
  // ≤700: folded to one line by default so it doesn't cover the attention list / activity (qa-18 C5)
  const narrow = useMedia('(max-width: 700px)');
  const [open, setOpen] = useState(false);
  const done = allDone(steps);

  useEffect(() => {
    if (!done || readDone()) return;
    try {
      localStorage.setItem(FIRST_RUN_DONE_KEY, '1');
    } catch {
      // 저장소를 못 쓰면 이번 세션에서만
    }
    setHidden(true);
  }, [done, setHidden]);

  if (setup && officeId) return <HarnessDialog officeId={officeId} onClose={() => setSetup(false)} />;
  if (hidden || !loaded) return null;

  const rows: { key: string; title: string; ok: boolean; sub: string; action?: { label: string; onClick: () => void; disabled?: boolean } }[] = [
    { key: 'agents', title: t('fr.s1'), ok: steps.agents > 0, sub: steps.agents > 0 ? t('fr.s1Done', { n: steps.agents }) : t('fr.s1Todo') },
    {
      key: 'harness',
      title: t('fr.s2'),
      ok: steps.harness,
      sub: steps.harness ? t('fr.s2Done') : t('fr.s2Sub'),
      ...(!steps.harness ? { action: { label: t('fr.s2Btn'), onClick: () => setSetup(true), disabled: !officeId } } : {}),
    },
    {
      key: 'assign',
      title: t('fr.s3'),
      ok: steps.assigned,
      sub: steps.assigned ? t('fr.s3Done') : t('fr.s3Sub'),
      ...(!steps.assigned ? { action: { label: t('fr.s3Btn'), onClick: () => officeId && useStore.getState().openAssign(officeId), disabled: !officeId || !officeHarness } } : {}),
    },
  ];

  return (
    <section className={`first-run${narrow && !open ? ' folded' : ''}`} aria-labelledby="first-run-title">
      <header className="first-run-head">
        {narrow ? (
          <h2 id="first-run-title">
            <button type="button" className="first-run-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              {t('fr.title')}
              <span className="first-run-count">{t('fr.count', { done: rows.filter((r) => r.ok).length, total: rows.length })}</span>
              <span aria-hidden>{open ? '▾' : '▸'}</span>
            </button>
          </h2>
        ) : (
          <h2 id="first-run-title">{t('fr.title')}</h2>
        )}
        <button type="button" className="close" onClick={() => setHidden(true)} aria-label={t('fr.close')} title={t('fr.close')}>
          ×
        </button>
      </header>
      <ol className="first-run-steps" hidden={narrow && !open}>
        {rows.map((r, i) => (
          <li key={r.key} className={r.ok ? 'ok' : ''}>
            <span className="first-run-n" aria-hidden>
              {r.ok ? '✓' : i + 1}
            </span>
            <span className="first-run-text">
              <b>
                {r.title}
                {r.ok && <span className="sr-only"> · {t('fr.doneWord')}</span>}
              </b>
              <span>{r.sub}</span>
            </span>
            {r.action && (
              <button type="button" className="btn sm" onClick={r.action.onClick} disabled={r.action.disabled} title={r.action.disabled ? t('fr.pickFirst') : undefined}>
                {r.action.label}
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
