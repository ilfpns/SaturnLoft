import { useState } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';
import { HarnessDialog } from '../components/HarnessDialog.tsx';
import { useNotRepo, type NotRepoInfo } from '../components/NotRepo.tsx';
import { GitInitMade, GitInitOffer } from '../components/GitInit.tsx';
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

/**
 * step 2 done: the open project has its own team here (another SaturnLoft's lock doesn't count), and the user OK'd it
 * (dev2-56, qa-38 B1: a team made outside the app isn't "connected" before [맡기기]). No project open: any
 */
export function teamOn(runtimes: Record<string, { state: string; teamApproval?: boolean }>, officeId: string | null): boolean {
  const own = (id: string) => !!runtimes[id] && runtimes[id].state !== 'locked' && !runtimes[id].teamApproval;
  return officeId ? own(officeId) : Object.keys(runtimes).some(own);
}

/**
 * step 3: has this project (any project when none is open) handed off a job? qa-40 m7: work held behind
 * "이 팀에 일을 맡길까요?" (a team made outside the app, not OK'd yet) hasn't gone anywhere, so it's 'held', not done
 */
export function firstJob(tasks: readonly { office?: string }[], runtimes: Record<string, { teamApproval?: boolean }>, officeId: string | null): 'none' | 'held' | 'sent' {
  const mine = tasks.filter((x) => !!x.office && (!officeId || x.office === officeId));
  if (mine.some((x) => !runtimes[x.office!]?.teamApproval)) return 'sent';
  return mine.length ? 'held' : 'none';
}

export function GettingStarted() {
  const hidden = useStore((s) => s.gettingStartedHidden);
  const officeId = useStore((s) => s.officeId);
  const agents = useStore((s) => Object.values(s.agents).filter((a) => a.status !== 'offline').length);
  // qa-40 m7: the number is this project's agents, like the header (every project's only when none is open or it has none)
  const agentsHere = useStore((s) => (officeId ? Object.values(s.agents).filter((a) => a.status !== 'offline' && a.office?.id === officeId).length : 0));
  // qa-27 B4/U15: this project's own team (not any project's, not one another SaturnLoft holds) — step 3 waits for it
  const teamMode = useStore((s) => teamOn(s.runtimes, officeId));
  const teamPending = useStore((s) => !!(officeId && s.runtimes[officeId]?.teamApproval));
  // per project like step 2 (another project's job doesn't tick this one, qa-27 B4)
  const job = useStore((s) => firstJob(s.tasks, s.runtimes, officeId));
  const held = job === 'held';
  const handedOff = job === 'sent';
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
            {row(0, t('gs.s1'), t('gs.s1done', { n: agentsHere || agents }), (
              <>
                {t('gs.s1todo')}{' '}
                <button type="button" className="link-btn" onClick={() => reconnectNow()}>
                  {t('u.emptyFind')}
                </button>
              </>
            ))}
            {row(1, t('gs.s2'), t('gs.s2done'), teamPending ? <span className="gs-notrepo">{t('gs.s2approve')}</span> : <Step2Todo info={notRepo.info} officeId={officeId} disabled={!officeId || notRepo.loading} onTurnOn={() => setDialog('team')} />)}
            {row(2, t('gs.s3'), t('gs.s3done'), held ? (
              <span className="gs-notrepo">{t('gs.s3held')}</span>
            ) : (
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

/**
 * step 2's line: "Connect your agent team", or for a folder that isn't a repository yet the "Start a change history"
 * offer (onb-3 U2 — the terminal hint lives under its "How does this work?"); a subfolder gets the short reason
 */
export function Step2Todo({ info, officeId, disabled, onTurnOn }: { info: NotRepoInfo | undefined; officeId: string | null; disabled: boolean; onTurnOn: () => void }) {
  if (!info || !officeId)
    return (
      <>
        {/* qa-29 B5: a history just made (here or in another surface) — then the normal next step */}
        <GitInitMade officeId={officeId} where="gs" />
        {t('gs.s2sub')}{' '}
        <button type="button" className="btn sm" disabled={disabled} onClick={onTurnOn}>
          {t('gs.s2do')}
        </button>
      </>
    );
  return (
    <>
      <span className="gs-notrepo">{t(info.notRepo === 'subfolder' ? 'gs.s2subfolder' : 'gs.s2notRepo')}</span>
      <GitInitOffer officeId={officeId} info={info} onNext={onTurnOn} where="gs" />
    </>
  );
}

/** Claude Code's own install page (same link as Connections) */
export const CLAUDE_INSTALL_URL = 'https://docs.anthropic.com/en/docs/claude-code/overview';

/** No agents yet (brief-27 §3-3) — over the empty universe */
export function UniverseEmpty() {
  return (
    <div className="empty-overlay">
      <div className="empty-card u-empty" role="region" aria-labelledby="u-empty-title" data-tour="u-empty">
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
          {/* onb-3 U10: no terminal talk — where to get Claude Code (opens its own page) */}
          <a className="btn" href={CLAUDE_INSTALL_URL} target="_blank" rel="noopener noreferrer">
            {t('u.emptyInstall')} ↗
          </a>
        </div>
      </div>
    </div>
  );
}
