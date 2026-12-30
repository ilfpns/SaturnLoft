import { useEffect, useRef, useState } from 'react';
import { AUTO_START_MAX_PANES, ROLE_MAX_PANES, type OfficeRoles } from '@oma/shared';
import { ApiError, closeRetiredPane, scaleRole, scaleRoleDown } from '../api.ts';
import { useStore } from '../store.ts';
import { msgText, t } from '../i18n/index.ts';
import { hasTeam, loadRoles, useOfficeRoles } from '../officeRoles.ts';
import { agentsInOffice } from '../offices.ts';
import { teamLabels } from '../harness.ts';
import { herdrState, useHerdrCheck, type HerdrState } from '../components/HerdrStatus.tsx';

/** one write role in the "한 명 더" strip (dev2-46) */
export interface ScaleRow {
  role: string;
  /** plain role name (개발 / Developer, else the role name) */
  label: string;
  /** live panes of the role */
  n: number;
  /** why "Add one more" is off (undefined = on) */
  why?: string;
  /** there is an extra pane to close (the server still refuses a busy one) */
  canLess: boolean;
}

/**
 * The write roles that can get one more pane: not the lead, writes files, already has its main pane.
 * Off (with the plain reason) when there are no working copies (worktree mode off → one at a time anyway), the role has
 * ROLE_MAX_PANES, the project has AUTO_START_MAX_PANES agents, or herdr is missing / not running (qa-32 N1: off with the
 * reason instead of a 503 on click). `herdr` = the shared live check ('unknown' until checked → not off)
 */
export function scaleRows(roles: OfficeRoles | null | undefined, worktrees: boolean, herdr: HerdrState = 'unknown'): ScaleRow[] {
  if (!roles) return [];
  // a deleted role's panes still count until they are closed (dev3-54, the server cap counts every live pane)
  const total = roles.roles.reduce((n, r) => n + r.panes.length, 0) + (roles.retired?.length ?? 0);
  return roles.roles.flatMap((r): ScaleRow[] => {
    const role = r.role;
    if (!role || role.orchestrator || !role.permissions.write || !r.panes.length) return [];
    const n = r.panes.length;
    const down = herdr === 'stopped' || herdr === 'missing' || herdr === 'restart';
    const why = !roles.herdr || herdr === 'missing'
      ? t('roles.noHerdr')
      : down
        ? t('sc.herdrDown')
        : !worktrees
        ? t('sc.serial')
        : n >= ROLE_MAX_PANES
          ? t('sc.max', { max: ROLE_MAX_PANES })
          : total >= AUTO_START_MAX_PANES
            ? t('sc.full', { max: AUTO_START_MAX_PANES })
            : undefined;
    return [{ role: role.name, label: teamLabels([role.name]), n, ...(why ? { why } : {}), canLess: n > 1 && roles.herdr && !down }];
  });
}

/** dev3-54 (qa-33 N2): a pane whose role was deleted in the editor — "dev2 · role deleted [Close]" (Close only when idle) */
export interface RetiredRow {
  agent: string;
  role: string;
  idle: boolean;
}
export const retiredRows = (roles: OfficeRoles | null | undefined): RetiredRow[] =>
  (roles?.retired ?? []).map((x) => ({ agent: x.pane.name, role: x.role, idle: x.pane.status === 'idle' || x.pane.status === 'done' }));

/** Master panel · Team tab: "개발 ×2 [한 명 더]" per write role (one project runs several write tasks at once) */
export function RoleScale({ officeId }: { officeId: string }) {
  const roles = useOfficeRoles(officeId);
  const worktrees = useStore((s) => !!s.runtimes[officeId]?.worktrees);
  const { check, recheck } = useHerdrCheck(true);
  // the role list is cached 30 s: read it fresh when the Team tab opens and whenever an agent joins or leaves this project
  // (only a project with an agent team has roles to ask for — qa-30 A4)
  const team = useStore((s) => hasTeam(s.runtimes, officeId));
  const agents = useStore((s) => Object.values(agentsInOffice(s.agents, officeId)).filter((a) => a.status !== 'offline').length);
  useEffect(() => {
    if (team) loadRoles(officeId, true);
  }, [officeId, team, agents]);
  return <RoleScaleStrip officeId={officeId} rows={scaleRows(roles, worktrees, herdrState(check))} retired={retiredRows(roles)} onFailed={() => void recheck()} />;
}

export function RoleScaleStrip({ officeId, rows, retired = [], onFailed }: { officeId: string; rows: readonly ScaleRow[]; retired?: readonly RetiredRow[]; onFailed?: () => void }) {
  const [busy, setBusy] = useState<string>();
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  const later = useRef<number[]>([]);
  useEffect(() => () => later.current.forEach((h) => clearTimeout(h)), []);
  if (!rows.length && !retired.length) return null;
  // the role list reads herdr panes through the conflict scan → read again now and once the new pane shows up
  const refresh = () => {
    loadRoles(officeId, true);
    for (const ms of [2_000, 6_000]) later.current.push(window.setTimeout(() => loadRoles(officeId, true), ms));
  };
  const run = async (r: ScaleRow, less: boolean) => {
    setBusy(r.role);
    setNote(undefined);
    try {
      if (less) {
        const out = await scaleRoleDown(officeId, r.role);
        setNote({ text: t('sc.removed', { agent: out.stopped }) });
      } else {
        const out = await scaleRole(officeId, r.role);
        setNote({ text: out.state === 'trust-pending' ? msgText(out.messageMsg, out.message) : t('sc.added', { agent: out.agent }) });
      }
      refresh();
    } catch (e) {
      setNote({ text: e instanceof ApiError || e instanceof Error ? e.message : String(e), error: true });
      onFailed?.(); // herdr may have stopped since the last check → the buttons turn off with the reason
    } finally {
      setBusy(undefined);
    }
  };
  const close = async (x: RetiredRow) => {
    setBusy(x.agent);
    setNote(undefined);
    try {
      const out = await closeRetiredPane(officeId, x.agent);
      setNote({ text: t('sc.removed', { agent: out.stopped }) });
      refresh();
    } catch (e) {
      setNote({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <section className="sc" aria-label={t('sc.title')}>
      <div className="mp-k">{t('sc.title')}</div>
      <ul className="sc-rows">
        {rows.map((r) => (
          <li key={r.role} className="sc-row">
            <b className="ez-ell">{t('sc.count', { role: r.label, n: r.n })}</b>
            {r.canLess && (
              <button type="button" className="btn sm ghost" disabled={!!busy} onClick={() => void run(r, true)} aria-label={t('sc.lessAria', { role: r.label })}>
                {t('sc.less')}
              </button>
            )}
            {/* disabled buttons don't show a tooltip everywhere → aria-disabled keeps it hoverable, the reason is also written below */}
            <button
              type="button"
              className="btn sm"
              aria-disabled={!!r.why || !!busy}
              title={r.why}
              onClick={() => !r.why && !busy && void run(r, false)}
              aria-label={t('sc.addAria', { role: r.label })}
              aria-describedby={r.why ? `sc-why-${r.role}` : undefined}
            >
              {busy === r.role ? t('sc.working') : t('sc.add')}
            </button>
            {r.why && (
              <span id={`sc-why-${r.role}`} className="sc-why ez-dim">
                {r.why}
              </span>
            )}
          </li>
        ))}
        {retired.map((x) => (
          <li key={x.agent} className="sc-row sc-retired">
            <b className="ez-ell mono-sm">{x.agent}</b>
            <span className="ez-chip">{t('sc.retired')}</span>
            {x.idle ? (
              <button type="button" className="btn sm ghost" disabled={!!busy} onClick={() => void close(x)}>
                {busy === x.agent ? t('sc.working') : t('sc.close')}
              </button>
            ) : (
              <span className="sc-why ez-dim">{t('sc.retiredBusy')}</span>
            )}
          </li>
        ))}
      </ul>
      {note && (
        <p className={`sc-note ${note.error ? 'warn-text' : 'ez-dim'}`} role={note.error ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}
    </section>
  );
}
