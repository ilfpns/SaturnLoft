import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { GitInitPreview, GitInitRefusal, GitInitResult } from '@oma/shared';
import { createGitInit, fetchGitInit, undoGitInit } from '../api.ts';
import { t, type Key } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { useStore } from '../store.ts';
import { More } from './ui.tsx';
import { loadNotRepo, type NotRepoInfo } from './NotRepo.tsx';

/**
 * "바뀐 내용 기록 만들기" (brief-34 §3-8 M8/M8b, plan-16 D119, onb-3 U2): a folder that isn't a git repository gets
 * one button instead of "run git init in a terminal". Nothing happens until the confirm card's "Start the history":
 * the server re-checks the folder, writes a default .gitignore if there is none, keeps secret-looking files out and makes
 * one first commit. Refused folders get the reason and "Pick another folder". Terminal hints live under "Details".
 */

export type GitInitPhase =
  | { s: 'offer' }
  | { s: 'loading' }
  | { s: 'confirm'; p: GitInitPreview }
  | {
      s: 'refused';
      p: Pick<GitInitPreview, 'refused' | 'repoTop' | 'files' | 'short' | 'root'>;
    }
  | { s: 'creating'; p: GitInitPreview }
  | { s: 'done'; r: GitInitResult }
  | { s: 'undone' }
  | { s: 'error'; error: string; p?: GitInitPreview };

/** preview → next phase (pure) */
export function phaseFor(p: GitInitPreview): GitInitPhase {
  return p.refused ? { s: 'refused', p } : { s: 'confirm', p };
}

/** refusal → one line in the user's words (brief-34 §3-8 table). Korean copy has no template particles */
export function refusalText(p: Pick<GitInitPreview, 'refused' | 'repoTop' | 'files'>): string {
  const keys: Record<GitInitRefusal, Key> = {
    already: 'gi.refAlready',
    inside: 'gi.refInside',
    broad: 'gi.refBroad',
    sync: 'gi.refSync',
    big: 'gi.refBig',
    missing: 'gi.refMissing',
    noGit: 'gi.refNoGit',
    gitBroken: 'gi.refGitBroken',
    gitError: 'gi.refGitError',
  };
  return t(keys[p.refused ?? 'missing'], {
    top: p.repoTop ?? '…',
    n: p.files.toLocaleString(),
  });
}

/**
 * qa-29 B5: a history made in one place updates every surface at once. On success the shared not-repo cache is
 * re-read (Getting set up, the Master panel, Assign, Tasks all flip to their normal "connect your team" state without a
 * reload), and this session store keeps the result so those normal states can show "✓ made · Remove the history"
 * (`GitInitMade`). `where` says which surface the user pressed the button in: only that one takes focus.
 */
const made = new Map<string, GitInitResult>();
const undoneHere = new Set<string>();
let focusFor: { officeId: string; where: string } | null = null;
const madeSubs = new Set<() => void>();
let madeVersion = 0;
const madeChanged = () => {
  madeVersion++;
  for (const l of madeSubs) l();
};
const madeSubscribe = (l: () => void) => {
  madeSubs.add(l);
  return () => void madeSubs.delete(l);
};

/** a history now exists for this office (called by the offer on success) */
export function noteGitInitMade(officeId: string, r: GitInitResult, where = ''): void {
  made.set(officeId, r);
  undoneHere.delete(officeId);
  focusFor = where ? { officeId, where } : null;
  madeChanged();
  loadNotRepo(officeId, true);
}
/** the history was removed again */
export function noteGitInitUndone(officeId: string): void {
  made.delete(officeId);
  undoneHere.add(officeId);
  focusFor = null;
  madeChanged();
  loadNotRepo(officeId, true);
}
/** the result made in this session (undefined: none); re-renders on make / undo. `version` changes on both */
export function useGitInitMade(officeId: string | null | undefined): { r?: GitInitResult; version: number } {
  const version = useSyncExternalStore(madeSubscribe, () => madeVersion, () => madeVersion);
  const r = officeId ? made.get(officeId) : undefined;
  return { ...(r ? { r } : {}), version };
}
/** tests only */
export function resetGitInitMade(): void {
  made.clear();
  undoneHere.clear();
  focusFor = null;
  madeChanged();
}

/**
 * "✓ Change history started · n files — now connect your agent team" + Remove the history, shown above a surface's
 * normal next step once the folder became a repository in this session. Nothing when no history was made here.
 */
export function GitInitMade({ officeId, where = '' }: { officeId: string | null | undefined; where?: string }) {
  const { r } = useGitInitMade(officeId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!r || !officeId || !focusFor || focusFor.officeId !== officeId || focusFor.where !== where) return;
    focusFor = null;
    box.current?.focus({ preventScroll: true });
  }, [r, officeId, where]);
  if (!r || !officeId) return null;
  const undo = () => {
    setBusy(true);
    setError(undefined);
    undoGitInit(officeId).then(
      () => noteGitInitUndone(officeId),
      (e: Error) => {
        setBusy(false);
        setError(e.message);
      },
    );
  };
  return (
    <div className="gi gi-made" ref={box} tabIndex={-1} role="status">
      <p className="gi-line ok-text">
        <span aria-hidden>✓ </span>
        {t('gi.done', { n: r.files })}
        {r.excludedCount > 0 && <span className="muted"> · {t('gi.doneExcluded', { n: r.excludedCount })}</span>}
      </p>
      <p className="gi-line">
        {t('gi.doneNext')}
        {r.undoable && (
          <>
            {' '}
            <button type="button" className="link-btn gi-made-undo" disabled={busy} onClick={undo}>
              {t('gi.undo')}
            </button>
          </>
        )}
      </p>
      {error && (
        <p className="gi-line err-text" role="alert">
          {t('gi.failed', { error })}
        </p>
      )}
    </div>
  );
}

/** the "Pick another folder" place: Space (all projects), or the caller's own list */
const defaultPickOther = () => useStore.getState().setView('lobby');

export function GitInitOffer({
  officeId,
  info,
  onNext,
  onPickOther = defaultPickOther,
  nextLabel,
  lead,
  where = '',
}: {
  officeId: string;
  info: NotRepoInfo;
  /** after the history exists: the next step ("Connect your agent team"). Missing = no next button */
  onNext?: () => void;
  onPickOther?: () => void;
  nextLabel?: string;
  /** a line shown above the offer / card / reason — gone once the history exists */
  lead?: ReactNode;
  /** which surface this is (Getting set up "gs", Master panel "mc", Assign "assign"): the made-line there takes focus */
  where?: string;
}) {
  // a subfolder of a repository can't get its own history: ask the server for the short reason right away
  const [phase, setPhase] = useState<GitInitPhase>(info.notRepo === 'subfolder' ? { s: 'loading' } : undoneHere.has(officeId) ? { s: 'undone' } : { s: 'offer' });
  const card = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  // (StrictMode runs mount → unmount → mount: set it back on every mount)
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const set = (p: GitInitPhase) => live.current && setPhase(p);

  const look = () => {
    set({ s: 'loading' });
    fetchGitInit(officeId).then(
      (p) => set(phaseFor(p)),
      (e: Error) => set({ s: 'error', error: e.message }),
    );
  };
  useEffect(() => {
    if (info.notRepo === 'subfolder') look();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [officeId, info.notRepo]);
  // the confirm card takes focus (keyboard users land on it, screen readers hear its title)
  useEffect(() => {
    if (phase.s === 'confirm' || phase.s === 'done' || phase.s === 'refused') card.current?.focus();
  }, [phase.s]);

  const create = (p: GitInitPreview) => {
    set({ s: 'creating', p });
    createGitInit(officeId).then(
      (r) => {
        set({ s: 'done', r });
        // qa-29 B5: everyone (Getting set up, Master panel, Assign, Tasks) learns it now, not after a reload
        noteGitInitMade(officeId, r, where);
      },
      (e: Error) => set({ s: 'error', error: e.message, p }),
    );
  };
  const undo = () => {
    set({ s: 'loading' });
    undoGitInit(officeId).then(
      () => {
        set({ s: 'undone' });
        noteGitInitUndone(officeId);
      },
      (e: Error) => set({ s: 'error', error: e.message }),
    );
  };
  const next = () => {
    // everyone else (Assign, Getting started, Tasks) learns the folder is a repository now
    loadNotRepo(officeId, true);
    onNext?.();
  };

  if (phase.s === 'offer' || phase.s === 'undone')
    return (
      <div className="gi gi-offer">
        {lead}
        {phase.s === 'undone' && (
          <p className="gi-line ok-text" role="status">
            {t('gi.undone')}
          </p>
        )}
        <p className="gi-shield">
          <ShieldIcon />
          <span>{t('gi.shield')}</span>
        </p>
        <div className="gi-actions">
          <button type="button" className="btn primary gi-make" onClick={look} data-tip="git-init">
            {t('gi.make')}
          </button>
        </div>
        <More screen="git-init-how" title={t('gi.how')}>
          <p className="note small">{tRich('gi.howBody')}</p>
        </More>
      </div>
    );

  if (phase.s === 'loading')
    return (
      <p className="gi gi-line muted" role="status">
        {t('gi.loading')}
      </p>
    );

  if (phase.s === 'refused')
    return (
      <div className="gi gi-refused" ref={card} tabIndex={-1} role="group" aria-label={t('gi.refusedLabel')}>
        {phase.p.refused !== 'already' && lead}
        <p className="gi-line warn-text">
          <span aria-hidden>! </span>
          {refusalText(phase.p)}
        </p>
        {phase.p.refused === 'big' && (
          <More screen="git-init-big" title={t('gi.details')}>
            <p className="note small">{tRich('gi.bigHint')}</p>
          </More>
        )}
        <div className="gi-actions">
          {phase.p.refused === 'already' ? (
            <button type="button" className="btn primary" onClick={next}>
              {nextLabel ?? t('gs.s2do')}
            </button>
          ) : (
            <button type="button" className="btn" onClick={onPickOther}>
              {t('gi.pickOther')}
            </button>
          )}
        </div>
      </div>
    );

  if (phase.s === 'done')
    return (
      <div className="gi gi-done" ref={card} tabIndex={-1} role="status">
        <p className="gi-line ok-text">
          <span aria-hidden>✓ </span>
          {t('gi.done', { n: phase.r.files })}
          {phase.r.excludedCount > 0 && <span className="muted"> · {t('gi.doneExcluded', { n: phase.r.excludedCount })}</span>}
        </p>
        <div className="gi-actions">
          {phase.r.undoable && (
            <button type="button" className="btn ghost" onClick={undo}>
              {t('gi.undo')}
            </button>
          )}
          {onNext && (
            <button type="button" className="btn primary" onClick={next}>
              {nextLabel ?? t('gs.s2do')}
            </button>
          )}
        </div>
      </div>
    );

  if (phase.s === 'error')
    return (
      <div className="gi gi-error">
        <p className="gi-line err-text" role="alert">
          {t('gi.failed', { error: phase.error })}
        </p>
        <div className="gi-actions">
          <button type="button" className="btn" onClick={look}>
            {t('common.retry')}
          </button>
        </div>
      </div>
    );

  // confirm / creating: the card (M8b)
  const p = phase.p;
  const busy = phase.s === 'creating';
  const shown = p.excluded.length;
  return (
    <>
      {lead}
      <div className="gi gi-card" ref={card} tabIndex={-1} role="group" aria-labelledby={`gi-title-${officeId}`}>
        <h3 className="gi-title" id={`gi-title-${officeId}`}>
          {t('gi.confirmTitle')}
        </h3>
        <ul className="gi-facts">
          <li>
            <span className="gi-k">{t('gi.folder')}</span>{' '}
            <span className="mono-sm" title={p.root}>
              <bdi dir="ltr">{p.short}</bdi>
            </span>
          </li>
          <li>{t('gi.files', { n: p.files })}</li>
          <li>{t('gi.noUpload')}</li>
          <li>{t('gi.noChange')}</li>
          {p.gitignoreNew && <li>{t('gi.ignoreNew')}</li>}
          <li>{t(p.author === 'user' ? 'gi.authorUser' : 'gi.authorSl')}</li>
        </ul>
        {p.excludedCount > 0 && (
          <div className="gi-excluded">
            <p className="gi-k">{t('gi.excludedTitle')}</p>
            <ul className="mono-sm">
              {p.excluded.map((f) => (
                <li key={f}>
                  <bdi dir="ltr">{f}</bdi>
                </li>
              ))}
              {p.excludedCount > shown && <li className="muted">{t('gi.excludedMore', { n: p.excludedCount - shown })}</li>}
            </ul>
          </div>
        )}
        <More screen="git-init-details" title={t('gi.details')}>
          <ul className="note small gi-dev">
            <li>{t('gi.detailBranch', { b: p.branch })}</li>
            <li>{t('gi.detailCmds')}</li>
            <li className="mono-sm">
              <bdi dir="ltr">{p.root}</bdi>
            </li>
          </ul>
        </More>
        <div className="gi-actions">
          <button type="button" className="btn ghost" disabled={busy} onClick={() => set({ s: 'offer' })}>
            {t('gi.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => create(p)}>
            {busy ? t('gi.creating') : t('gi.create')}
          </button>
        </div>
      </div>
    </>
  );
}

/** pixel shield (code-drawn) */
function ShieldIcon() {
  return (
    <svg className="gi-shield-icon" viewBox="0 0 12 12" width="14" height="14" fill="currentColor" shapeRendering="crispEdges" aria-hidden>
      <path d="M2 1h8v1h1v4h-1v2H9v1H8v1H7v1H5v-1H4V9H3V8H2V6H1V2h1zm1 2v3h1v2h1v1h2V8h1V6h1V3z" />
    </svg>
  );
}
