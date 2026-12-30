import { useState } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';
import { HarnessDialog } from '../components/HarnessDialog.tsx';
import { useNotRepo, type NotRepoInfo } from '../components/NotRepo.tsx';
import { tRich } from '../i18n/rich.tsx';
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
  // qa-27 B4: per project at project level (another project's harness doesn't tick this one); Space level = any project
  const teamMode = useStore((s) => (officeId ? !!s.runtimes[officeId] : Object.keys(s.runtimes).length > 0));
  const handedOff = useStore((s) => s.tasks.some((x) => !!x.office && (!officeId || x.office === officeId)));
  // qa-27 B3: another SaturnLoft runs this project — it isn't a first run; the takeover banner says what's going on
  const heldElsewhere = useStore((s) => !!officeId && s.runtimes[officeId]?.state === 'locked');
  const [dialog, setDialog] = useState<'team' | null>(null);
  const steps = gettingStartedSteps({ agents, teamMode, handedOff });
  // step 2 for a folder that can't hold a harness: the reason instead of a "Turn on" that dead-ends (dev3-45)
  const notRepo = useNotRepo(officeId, !REMOTE && !hidden && !steps[1]);
  if (REMOTE || heldElsewhere || (hidden && !dialog)) return null;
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
            {row(1, t('gs.s2'), t('gs.s2done'), <Step2Todo info={notRepo.info} checking={notRepo.checking} onRecheck={notRepo.recheck} disabled={!officeId || notRepo.loading} onTurnOn={() => setDialog('team')} />)}
            {row(2, t('gs.s3'), t('gs.s3done'), (
              <button type="button" className="btn sm" disabled={!officeId || !teamMode} onClick={() => officeId && useStore.getState().openAssign(officeId)}>
                {t('gs.s3do')}
              </button>
            ))}
          </ol>
        </section>
      )}
      {dialog === 'team' && officeId && <HarnessDialog officeId={officeId} onClose={() => setDialog(null)} />}
    </>
  );
}

/** step 2's line: "Turn on", or for a folder that can't hold a harness the short reason + what to do + Check again (dev3-45) */
export function Step2Todo({ info, checking, onRecheck, disabled, onTurnOn }: { info: NotRepoInfo | undefined; checking: boolean; onRecheck: () => void; disabled: boolean; onTurnOn: () => void }) {
  if (!info)
    return (
      <>
        {t('gs.s2sub')}{' '}
        <button type="button" className="btn sm" disabled={disabled} onClick={onTurnOn}>
          {t('gs.s2do')}
        </button>
      </>
    );
  const sub = info.notRepo === 'subfolder' && info.repoTop;
  return (
    <>
      <span className="gs-notrepo">{t(info.notRepo === 'subfolder' ? 'gs.s2subfolder' : 'gs.s2notRepo')}</span>
      <span className="gs-hint">
        {sub ? tRich('tg.subfolderHint', { top: info.repoTop ?? '' }) : tRich('tg.notRepoHint')}{' '}
        <button type="button" className="link-btn" disabled={checking} onClick={onRecheck}>
          {checking ? t('hd.checking') : t('hd.recheck')}
        </button>
      </span>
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
