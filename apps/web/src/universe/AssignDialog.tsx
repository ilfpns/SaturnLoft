import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from '../store.ts';
import { ApiError, postOfficeGoal } from '../api.ts';
import { t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { Modal } from '../components/RepoActions.tsx';
import { HarnessDialog } from '../components/HarnessDialog.tsx';
import { StatusTile } from './icons.tsx';

/**
 * Hand-off dialog v3 (brief-27 §3-1, plain language): "What should the team do?" — type one line and hand it off.
 * No decisions needed: rotating example placeholder (stops once you type), 3 example chips, one "what happens next" line,
 * and a folded settings row (who does it · steps I approve). The cost-limit row stays hidden until the server supports a
 * per-job limit (POST /api/offices/:id/goals takes only the goal). No guessed split preview — the connection lines show the real one.
 * A project without Team mode gets a short notice with "Turn on Team mode" instead.
 * Every visible word is an i18n key (`as.*`) — terms may still change.
 */

/** the server has no per-job cost limit yet → the row and its summary part stay hidden */
export const PER_JOB_BUDGET = false;
const PLACEHOLDER_MS = 3000;
const EXAMPLES = ['as.ex1', 'as.ex2', 'as.ex3'] as const;
const CHIPS = [
  ['as.chip1', 'as.chip1Text'],
  ['as.chip2', 'as.chip2Text'],
  ['as.chip3', 'as.chip3Text'],
] as const;
const LOCK = 'M5 7V5a3 3 0 0 1 6 0v2h1v7H4V7zm2 0h2V5a1 1 0 0 0-2 0z';

const Lock = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="#f2c14e" shapeRendering="crispEdges" aria-hidden>
    <path d={LOCK} />
  </svg>
);

export function AssignDialog({ officeId, onClose }: { officeId: string; onClose: () => void }) {
  const teamMode = useStore((s) => !!s.runtimes[officeId]);
  const [harnessOpen, setHarnessOpen] = useState(false);
  if (harnessOpen) return <HarnessDialog officeId={officeId} onClose={onClose} />;
  if (!teamMode) return <NoTeam onClose={onClose} onTurnOn={() => setHarnessOpen(true)} />;
  return <HandOff officeId={officeId} onClose={onClose} />;
}

function NoTeam({ onClose, onTurnOn }: { onClose: () => void; onTurnOn: () => void }) {
  return (
    <Modal title={t('as.noTeam')} onClose={onClose}>
      <div className="as-dialog">
        <p className="as-sub">{t('as.noTeamBody')}</p>
        <p className="ez-dim">{t('tip.harness')}</p>
        <footer className="modal-foot">
          <button type="button" className="btn quiet" onClick={onClose}>
            {t('as.later')}
          </button>
          <button type="button" className="btn primary" onClick={onTurnOn}>
            {t('as.noTeamOn')}
          </button>
        </footer>
      </div>
    </Modal>
  );
}

function HandOff({ officeId, onClose }: { officeId: string; onClose: () => void }) {
  const [goal, setGoal] = useState('');
  const [ex, setEx] = useState(0);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // the example sentence changes every 3 s until you start typing
  useEffect(() => {
    if (goal || reduced) return;
    const id = setInterval(() => setEx((i) => (i + 1) % EXAMPLES.length), PLACEHOLDER_MS);
    return () => clearInterval(id);
  }, [goal, reduced]);

  const send = async () => {
    const text = goal.trim();
    if (!text) return box.current?.focus();
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const r = await postOfficeGoal(officeId, text);
      const s = useStore.getState();
      s.notify(t(r.tasks.length === 1 ? 'tg.splitOne' : 'tg.split', { n: r.tasks.length }));
      // back to the project: the hand-offs show as connection lines
      s.select(null);
      if (s.view !== 'office' || s.officeId !== officeId) s.enterOffice(officeId);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? t('tg.sendFailed', { error: e.message }) : t('keys.noServer'));
    } finally {
      setSending(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void send();
    }
  };
  const summary = [t('as.whoTeam'), t('as.summaryApprove')].join('\u00a0· ');

  return (
    <Modal title={t('as.title')} onClose={onClose}>
      <div className="as-dialog">
        <p className="as-sub">{t('as.sub2')}</p>
        <textarea ref={box} className="input as-goal" rows={4} value={goal} onChange={(e) => setGoal(e.target.value)} onKeyDown={onKey} placeholder={t(EXAMPLES[ex]!)} aria-label={t('as.title')} />
        <div className="as-examples">
          <span className="ez-dim">{t('as.examples')}</span>
          {CHIPS.map(([label, text]) => (
            <button
              key={label}
              type="button"
              className="as-pill"
              onClick={() => {
                setGoal(t(text));
                box.current?.focus();
              }}
            >
              {t(label)}
            </button>
          ))}
        </div>
        <p className="as-next">
          <StatusTile tone="think" className="" />
          <span>{tRich('as.next')}</span>
        </p>
        <button type="button" className="as-fold" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span className="as-fold-h">{t('as.settings')}</span>
          <span className="ez-grow ez-ell">{summary}</span>
          <span aria-hidden className={`as-chev ${open ? 'on' : ''}`}>
            ›
          </span>
        </button>
        {open && (
          <dl className="as-rows">
            <div className="as-row">
              <dt>{t('as.who')}</dt>
              <dd>
                <span className="as-chip">{t('as.whoTeam')}</span>
              </dd>
            </div>
            {PER_JOB_BUDGET && (
              <div className="as-row">
                <dt>{t('as.cost')}</dt>
                <dd>
                  <span className="ez-dim">{t('as.costHelp')}</span>
                </dd>
              </div>
            )}
            <div className="as-row">
              <dt>{t('as.approve')}</dt>
              <dd>
                <span className="as-chip">
                  <Lock />
                  {t('as.approvalSteps')}
                </span>
                <span className="ez-dim">{t('as.approveHelp')}</span>
              </dd>
            </div>
          </dl>
        )}
        {error && (
          <p className="err-text as-err" role="alert">
            {error}
          </p>
        )}
        <footer className="modal-foot">
          <button type="button" className="btn quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {/* empty: the button only moves focus to the box (no decision needed, nothing disabled) */}
          <button type="button" className="btn primary" onClick={() => void send()} aria-keyshortcuts="Meta+Enter Control+Enter">
            {sending ? t('as.sending') : t('as.send')}
            <kbd className="as-kbd" aria-hidden>
              ⌘↵
            </kbd>
          </button>
        </footer>
      </div>
    </Modal>
  );
}
