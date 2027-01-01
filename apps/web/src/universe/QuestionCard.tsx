import { useEffect, useState } from 'react';
import { focusAgentPane } from '../api.ts';
import { useStore } from '../store.ts';
import { msgText, t, type Key } from '../i18n/index.ts';
import { hasTeam } from '../officeRoles.ts';
import { answerPermission, fetchFeed, type PermissionWait, type ProgressEvent } from './masterFlow.ts';

/**
 * dev2-48: the agent's actual question, wherever it shows (Master chat card, agent side panel, inbox row, task side panel).
 * - permission prompt: tool · what it wants to do (agent text) · the command (mono) · Claude's warning notes · the question.
 *   [Run it this once] only when the server allows it (option 1 is exactly "Yes" and no refusal rule), [Don't] = Esc,
 *   [See it in the terminal]. "Always" / "auto mode" options never reach the web, so they can't be offered
 * - choice: the question and one button per option (sends its number); a "Type something" option gets a text box only
 *   when the server can type it, otherwise a pointer to the terminal
 * The card is bound to the screen's fingerprint; when the screen changes the server answers 409 and the line refreshes over ws
 */

/** the open question of this herdr agent in an office feed (the `perm:<agent>` line while it waits) */
export function waitOf(events: readonly ProgressEvent[] | undefined, agent: string | undefined): PermissionWait | undefined {
  if (!agent) return undefined;
  const e = events?.find((x) => x.id === `perm:${agent}`);
  if (!e || e.kind !== 'pane.waitingPermission' || e.data?.state !== 'waiting') return undefined;
  const w = e.data as unknown as PermissionWait;
  return typeof w.fingerprint === 'string' ? { ...w, agent } : undefined;
}

const loading = new Set<string>();
/** dev-88 C22: Claude's warning notes in plain words (the terminal's English stays in the tooltip) */
const NOTES: readonly [RegExp, Key][] = [
  [/brace expansion/i, 'qc.n.brace'],
  [/command substitution|\$\(|backtick/i, 'qc.n.subst'],
  [/redirect/i, 'qc.n.redirect'],
  [/newline|multiple lines|multi-line/i, 'qc.n.newline'],
  [/glob|wildcard/i, 'qc.n.glob'],
];
export function noteText(note: string): string {
  const hit = NOTES.find(([re]) => re.test(note));
  return hit ? t(hit[1]) : note;
}

/** the feed of a project with an agent team, loaded once if no panel did (lines then follow over ws) */
export function useAgentWait(officeId: string | undefined, agent: string | undefined): PermissionWait | undefined {
  const events = useStore((s) => (officeId ? s.progress[officeId] : undefined));
  const team = useStore((s) => hasTeam(s.runtimes, officeId));
  useEffect(() => {
    if (!officeId || !team || events || loading.has(officeId)) return;
    loading.add(officeId);
    fetchFeed(officeId)
      .then((list) => {
        if (!useStore.getState().progress[officeId]) useStore.getState().setProgress(officeId, list);
      })
      .catch(() => undefined)
      .finally(() => loading.delete(officeId));
  }, [officeId, team, events]);
  return waitOf(events, agent);
}

export function QuestionCard({ officeId, wait: w, compact = false }: { officeId: string; wait: PermissionWait; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [text, setText] = useState('');
  const agent = w.agent;
  // qa-35 C1: a refused answer's line ("the question changed") belongs to the old question — gone once the card shows a new one
  useEffect(() => setError(undefined), [w.fingerprint]);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const choice = w.kind === 'choice';
  const textOpt = choice ? w.options?.find((o) => o.text) : undefined;
  const terminal = (
    <button type="button" className="btn sm quiet term-act" onClick={() => void focusAgentPane(officeId, agent).catch(() => undefined)}>
      {t('mc.permTerminal')}
    </button>
  );
  return (
    <div className={`qc ${compact ? 'compact' : ''}`}>
      <p className="mc-card-title">{choice ? t('qc.choiceTitle') : t('mc.permTitle')}</p>
      <p className="mc-card-note">{choice ? [agent, w.header].filter(Boolean).join(' · ') : `${agent} · ${w.tool} · ${w.writes ? t('mc.permWrites') : t('mc.permReads')}`}</p>
      {/* qa-29 N3: "what it wants to do" — Claude's own words, so it carries the agent-text tag */}
      {!choice && w.description && (
        <div className="mc-perm-what">
          <div className="mc-meta">
            <span className="mc-who">{t('mc.permWhat')}</span>
            <span className="mc-tag">{t('mc.agentOutput')}</span>
          </div>
          <p className="mc-card-goal">{w.description}</p>
        </div>
      )}
      {!choice && w.command && <pre className="mc-cmd">{w.command}</pre>}
      {!choice && w.notes?.map((n) => (
        <p key={n} className="qc-note" title={n}>
          <span className="mc-who">{t('qc.note')}</span> {noteText(n)}
        </p>
      ))}
      {w.question && (
        <p className="qc-question">
          {choice && <span className="mc-tag">{t('mc.agentOutput')}</span>} <b>{w.question}</b>
        </p>
      )}
      {!choice && w.options && w.options.length > 0 && <p className="mc-card-small">{t('qc.options', { list: w.options.map((o) => `${o.n}. ${o.label}`).join(' · ') })}</p>}
      {w.refusal && <p className="mc-card-note warn">{msgText(w.refusal, '')}</p>}
      {error && (
        <p className="mc-err err-text" role="alert">
          {error}
        </p>
      )}
      {choice ? (
        <>
          {!w.refusal && (
            <div className="qc-opts" role="group" aria-label={w.question ?? t('qc.choiceTitle')}>
              {w.options
                ?.filter((o) => !o.text)
                .map((o) => (
                  <button key={o.n} type="button" className="btn sm" disabled={busy} onClick={() => void run(() => answerPermission(officeId, agent, 'choose', w.fingerprint, { option: o.n }))}>
                    {o.n}. {o.label}
                  </button>
                ))}
            </div>
          )}
          {textOpt && !w.refusal && w.freeText && (
            <form
              className="qc-text"
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim()) void run(() => answerPermission(officeId, agent, 'choose', w.fingerprint, { option: textOpt.n, text: text.trim() }));
              }}
            >
              <input className="input" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} placeholder={t('qc.textPlaceholder')} aria-label={textOpt.label} />
              <button type="submit" className="btn sm" disabled={busy || !text.trim()}>
                {t('qc.send')}
              </button>
            </form>
          )}
          {textOpt && (!w.freeText || w.refusal) && <p className="mc-card-small">{t('qc.textTerminal')}</p>}
          <div className="mc-btns">
            {terminal}
            <button type="button" className="btn sm quiet" disabled={busy} onClick={() => void run(() => answerPermission(officeId, agent, 'deny', w.fingerprint))}>
              {t('qc.skip')}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="mc-btns">
            {terminal}
            <button type="button" className="btn sm" disabled={busy} onClick={() => void run(() => answerPermission(officeId, agent, 'deny', w.fingerprint))}>
              {t('mc.permDeny')}
            </button>
            {w.oneTimeAllowed && (
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => void run(() => answerPermission(officeId, agent, 'allow', w.fingerprint))}>
                {t('mc.permOnce')}
              </button>
            )}
          </div>
          <p className="mc-card-small">{t('mc.permAlways')}</p>
        </>
      )}
    </div>
  );
}
