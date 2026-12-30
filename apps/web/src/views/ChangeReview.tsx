import { useEffect, useState } from 'react';
import type { HarnessOrchestration, TeamChange } from '@oma/shared';
import { acceptLocalOrchestration, fetchHarnessSettings, fetchRoleChanges, keepLocalOrchestration, roleChangeAction } from '../api.ts';
import { teamChangeText, teamWeakerList } from './TeamReconnect.tsx';
import { t, type Key } from '../i18n/index.ts';
import { compactDiff, lineDiff, orchestrationChanges, roleRiskChanged, type OrchChange } from './changeReview.ts';

/**
 * qa-26 M2 / brief-34 §3-6: a change an agent could have written is shown before it is used.
 * One line says what gets weaker; [Show changes] · [Keep previous] (recommended, primary) · [Use new] (secondary,
 * asks again when it weakens a gate). Same shape for `.oma` settings and role files.
 */
type Toast = (text: string, kind: 'ok' | 'warn' | 'err') => void;

const valueText = (key: OrchChange['key'], v: OrchChange['from']) =>
  key === 'preview' ? t(`cr.pv.${String(v)}` as Key) : v ? t('cr.on') : t('cr.off');
export const changeName = (key: OrchChange['key']) => t(`cr.k.${key}` as Key);

/** what the line says gets weaker ("Review, Contracts") — empty when nothing does */
export const weakerList = (changes: readonly OrchChange[]) =>
  changes
    .filter((c) => c.weaker)
    .map((c) => changeName(c.key))
    .join(', ');

function DiffBlock({ before, after }: { before: string | undefined; after: string | undefined }) {
  const lines = compactDiff(lineDiff(before, after));
  if (!lines.some((l) => l.op === '+' || l.op === '-')) return <p className="cr-none">{t('cr.noDiff')}</p>;
  return (
    <pre className="cr-diff" tabIndex={0}>
      {lines.map((l, i) => (
        <span key={i} className={l.op === '+' ? 'add' : l.op === '-' ? 'del' : l.op === '…' ? 'gap' : ''}>
          {l.op === '…' ? '…' : `${l.op} ${l.text}`}
          {'\n'}
        </span>
      ))}
    </pre>
  );
}

/** the `.oma/config.json` orchestration differs from what the user approved (Tasks banner) */
export function OmaSettingsChange({ officeId, pending, onToast }: { officeId: string; pending: Partial<HarnessOrchestration>; onToast: Toast }) {
  const [approved, setApproved] = useState<Partial<HarnessOrchestration>>();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(pending);
  useEffect(() => {
    let alive = true;
    setConfirm(false);
    fetchHarnessSettings(officeId).then(
      (r) => alive && setApproved(r.settings.orchestration),
      () => alive && setApproved({}),
    );
    return () => {
      alive = false;
    };
  }, [officeId, key]);
  const changes = orchestrationChanges(approved ?? {}, pending);
  const weaker = weakerList(changes);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      onToast(ok, 'ok');
    } catch (e) {
      onToast(t('ts.holdFailed', { error: (e as Error).message }), 'err');
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };
  const keep = () => run(() => keepLocalOrchestration(officeId), t('cr.kept'));
  const use = () => (weaker && !confirm ? setConfirm(true) : void run(() => acceptLocalOrchestration(officeId), t('hx.orchApplied')));
  return (
    <div className="rt-warn cr-card" role="status">
      <p className="cr-line">
        <b>{t('cr.omaTitle')}</b> — {weaker ? <span className="cr-weaker">{t('cr.weaker', { list: weaker })}</span> : t('cr.notWeaker')}
      </p>
      {open && (
        <ul className="cr-list">
          {changes.map((c) => (
            <li key={c.key} className={c.weaker ? 'weaker' : ''}>
              <span>{changeName(c.key)}</span> <span className="cr-val">{t('cr.from', { from: valueText(c.key, c.from), to: valueText(c.key, c.to) })}</span>
            </li>
          ))}
        </ul>
      )}
      {confirm ? (
        <div className="cr-confirm" role="alertdialog" aria-label={t('cr.confirmWeaker', { list: weaker })}>
          <p>{t('cr.confirmWeaker', { list: weaker })}</p>
          <div className="cr-btns">
            <button type="button" className="btn sm" disabled={busy} onClick={() => setConfirm(false)}>
              {t('cr.cancel')}
            </button>
            <button type="button" className="btn sm danger" disabled={busy} onClick={() => void run(() => acceptLocalOrchestration(officeId), t('hx.orchApplied'))}>
              {t('cr.confirmYes')}
            </button>
          </div>
        </div>
      ) : (
        <div className="cr-btns">
          <button type="button" className="btn sm ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? t('cr.hide') : t('cr.view')}
          </button>
          <button type="button" className="btn sm primary" disabled={busy} title={t('cr.keepTip')} onClick={() => void keep()}>
            {t('cr.keep')}
          </button>
          <button type="button" className="btn sm" disabled={busy || approved === undefined} onClick={use}>
            {t('cr.useNew')}
          </button>
        </div>
      )}
    </div>
  );
}

/** a role file changed outside the app: diff, [Keep the original] (recommended), [Use the changed version] after a confirm */
/** dev3-55: the part of the team change (D78) a role-trust card decides — "Accepting it also approves this team change: …" */
export function RoleTeamNote({ team }: { team: readonly TeamChange[] }) {
  return (
    <>
      <p className="cr-line cr-weaker">{t('cr.roleTeam', { list: teamWeakerList(team) || team.map(teamChangeText).join(', ') })}</p>
      <ul className="cr-list">
        {team.map((c, i) => (
          <li key={i} className={c.weaker ? 'weaker' : ''}>
            {teamChangeText(c)}
          </li>
        ))}
      </ul>
    </>
  );
}

export function RoleChangeReview({ officeId, role, onToast, onDone }: { officeId: string; role: string; onToast: Toast; onDone?: () => void }) {
  const [change, setChange] = useState<{ approved?: string; current?: string; team?: TeamChange[] }>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setOpen(false);
    setConfirm(false);
    fetchRoleChanges(officeId).then(
      (list) => alive && setChange(list.find((c) => c.role === role) ?? {}),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [officeId, role]);
  const risky = !!change && roleRiskChanged(change.approved, change.current);
  const fresh = !!change && change.approved === undefined && change.current !== undefined;
  const run = async (action: 'accept' | 'restore') => {
    setBusy(true);
    try {
      await roleChangeAction(officeId, role, action);
      onToast(action === 'accept' ? t('ts.roleAccepted', { role }) : t('ts.roleRestored', { role }), 'ok');
      onDone?.();
    } catch (e) {
      onToast(t('ts.holdFailed', { error: (e as Error).message }), 'err');
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };
  return (
    <div className="cr-card cr-role">
      <p className="cr-line">
        {t('cr.roleTitle', { role })}
        {risky && <span className="cr-weaker"> · {t('cr.roleRisk')}</span>}
      </p>
      {error && <p className="cr-none">{t('cr.loadFailed', { error })}</p>}
      {/* dev3-55: one card per change — the team change (D78) this file brings is listed and approved here, not on a second card */}
      {change?.team?.length ? <RoleTeamNote team={change.team} /> : null}
      {open && change && <DiffBlock before={change.approved} after={change.current} />}
      {confirm ? (
        <div className="cr-confirm" role="alertdialog" aria-label={t('cr.roleConfirm')}>
          <p>{t('cr.roleConfirm')}</p>
          <div className="cr-btns">
            <button type="button" className="btn sm" disabled={busy} onClick={() => setConfirm(false)}>
              {t('cr.cancel')}
            </button>
            <button type="button" className="btn sm danger" disabled={busy} onClick={() => void run('accept')}>
              {t('cr.confirmYes')}
            </button>
          </div>
        </div>
      ) : (
        <div className="cr-btns">
          <button type="button" className="btn sm ghost" aria-expanded={open} disabled={!change} onClick={() => setOpen((o) => !o)}>
            {open ? t('cr.hide') : t('cr.view')}
          </button>
          {/* a file the app never approved has no original: "keep the original" = don't add the role (the file is set aside) */}
          <button type="button" className="btn sm primary" disabled={busy || !change} title={fresh ? t('cr.roleDropTip', { role }) : t('cr.roleKeepTip')} onClick={() => void run('restore')}>
            {fresh ? t('cr.roleDrop') : t('cr.roleKeep')}
          </button>
          <button type="button" className="btn sm" disabled={busy || !change} onClick={() => setConfirm(true)}>
            {t('cr.roleUse')}
          </button>
        </div>
      )}
    </div>
  );
}
