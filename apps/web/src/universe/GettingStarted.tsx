import { useState } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';
import { HarnessDialog } from '../components/HarnessDialog.tsx';
import { AssignDialog } from './AssignDialog.tsx';
import { reconnectNow } from '../ws.ts';
import { REMOTE } from '../remote/mode.ts';

/**
 * First run (brief-27 §3-3): a closable "Getting started" card at the universe's top left with 3 checks —
 * find agents · turn on Team mode · hand off a first job. When all three are done it goes away by itself;
 * "···" › Getting started brings it back.
 */
export function gettingStartedSteps(s: { agents: number; teamMode: boolean; handedOff: boolean }): [boolean, boolean, boolean] {
  return [s.agents > 0, s.teamMode, s.handedOff];
}

export function GettingStarted() {
  const hidden = useStore((s) => s.gettingStartedHidden);
  const officeId = useStore((s) => s.officeId);
  const agents = useStore((s) => Object.values(s.agents).filter((a) => a.status !== 'offline').length);
  const teamMode = useStore((s) => Object.keys(s.runtimes).length > 0);
  const handedOff = useStore((s) => s.tasks.some((x) => !!x.office));
  const [dialog, setDialog] = useState<'team' | 'assign' | null>(null);
  const steps = gettingStartedSteps({ agents, teamMode, handedOff });
  if (REMOTE || (hidden && !dialog)) return null;
  const allDone = steps.every(Boolean);
  // done: the card goes away (the dialog it opened can still finish)
  if (allDone && !dialog) return null;
  const row = (i: number, title: string, done: string, todo: React.ReactNode) => (
    <li className={`gs-step ${steps[i] ? 'done' : ''}`}>
      <span className="gs-check" aria-hidden>
        {steps[i] ? '✓' : i + 1}
      </span>
      <span className="ez-grow">
        <b className={i === 1 ? 'term' : undefined} title={i === 1 ? t('tip.harness') : undefined}>
          {title}
        </b>
        <span className="gs-sub">{steps[i] ? done : todo}</span>
      </span>
    </li>
  );
  return (
    <>
      {!hidden && !allDone && (
        <section className="gs-card" aria-labelledby="gs-title">
          <header>
            <h2 id="gs-title">{t('gs.title')}</h2>
            <button type="button" className="icon-btn gs-x" aria-label={t('gs.close')} title={t('gs.close')} onClick={() => useStore.getState().setGettingStartedHidden(true)}>
              ✕
            </button>
          </header>
          <ol>
            {row(0, t('gs.s1'), t('gs.s1done', { n: agents }), (
              <>
                {t('gs.s1todo')}{' '}
                <button type="button" className="link-btn" onClick={() => reconnectNow()}>
                  {t('u.emptyFind')}
                </button>
              </>
            ))}
            {row(1, t('gs.s2'), t('gs.s2done'), (
              <>
                {t('gs.s2sub')}{' '}
                <button type="button" className="btn sm" disabled={!officeId} onClick={() => setDialog('team')}>
                  {t('gs.s2do')}
                </button>
              </>
            ))}
            {row(2, t('gs.s3'), t('gs.s3done'), (
              <button type="button" className="btn sm" disabled={!officeId || !teamMode} onClick={() => setDialog('assign')}>
                {t('gs.s3do')}
              </button>
            ))}
          </ol>
        </section>
      )}
      {dialog === 'team' && officeId && <HarnessDialog officeId={officeId} onClose={() => setDialog(null)} />}
      {dialog === 'assign' && officeId && <AssignDialog officeId={officeId} onClose={() => setDialog(null)} />}
    </>
  );
}

/** No agents yet (brief-27 §3-3) — over the empty universe */
export function UniverseEmpty() {
  return (
    <div className="empty-overlay">
      <div className="empty-card u-empty" role="region" aria-labelledby="u-empty-title">
        <h2 id="u-empty-title" className="empty-card-title">
          {t('u.emptyTitle')}
        </h2>
        <p className="empty-card-body">{t('u.emptyBody')}</p>
        <div className="empty-card-actions">
          <button type="button" className="empty-card-primary" onClick={() => reconnectNow()}>
            {t('u.emptyFind')}
          </button>
          <button type="button" className="btn" onClick={() => useStore.getState().setView('connections')}>
            {t('u.emptyConnect')}
          </button>
        </div>
      </div>
    </div>
  );
}
