import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AUTO_START_MAX_PANES, ROLE_MAX_PANES, type OfficeRoles } from '@oma/shared';
import { ApiError, closeRetiredPane, scaleRole, scaleRoleDown } from '../api.ts';
import { useStore } from '../store.ts';
import { msgText, t } from '../i18n/index.ts';
import { hasTeam, loadRoles, useOfficeRoles } from '../officeRoles.ts';
import { agentsInOffice } from '../offices.ts';
import { teamLabels } from '../harness.ts';
import { herdrState, useHerdrCheck, type HerdrState } from '../components/HerdrStatus.tsx';
import { StatusTile } from './icons.tsx';

/** a write role that can get one more agent ("한 명 더", dev2-46; on the team rows since dev3-57) */
export interface ScaleRow {
  role: string;
  /** plain role name (개발 / Developer, else the role name) */
  label: string;
  /** the role's first agent `<prefix>-<role>`: its team row carries [한 명 더] */
  agent: string;
  /** live agents of the role */
  n: number;
  /** why "One more" is off (undefined = on) */
  why?: string;
  /** the agents added later (`<prefix>-<role>-N`): idle ones get [닫기] (the server still refuses a busy one) */
  extras: { name: string; idle: boolean }[];
}

/**
 * The write roles that can get one more agent: not the lead, writes files, already has its first agent.
 * Off (with the plain reason) when the project does one thing at a time (no working copies), the role has ROLE_MAX_PANES,
 * the project has AUTO_START_MAX_PANES agents, or herdr is missing / not running (qa-32 N1). `herdr` = the shared live check
 * ('unknown' until checked → not off)
 */
export function scaleRows(roles: OfficeRoles | null | undefined, worktrees: boolean, herdr: HerdrState = 'unknown'): ScaleRow[] {
  if (!roles) return [];
  // a deleted role's panes still count until they are closed (dev3-54, the server cap counts every live pane)
  const total = roles.roles.reduce((n, r) => n + r.panes.length, 0) + (roles.retired?.length ?? 0);
  return roles.roles.flatMap((r): ScaleRow[] => {
    const role = r.role;
    if (!role || role.orchestrator || !role.permissions.write || !r.panes.length) return [];
    const n = r.panes.length;
    const agent = `${roles.prefix}-${role.name}`;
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
    const extras = r.panes.filter((p) => p.name !== agent).map((p) => ({ name: p.name, idle: !!roles.herdr && !down && (p.status === 'idle' || p.status === 'done') }));
    return [{ role: role.name, label: teamLabels([role.name]), agent, n, ...(why ? { why } : {}), extras }];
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

/** one row of the Team tab (MasterPanel draws it; the list adds the actions) */
export interface TeamRowItem {
  id: string;
  name: string;
}

/** the server asks for the user's OK before the first "one more" of a role (dev3-57): answer in place, never a dead end */
export const ASK_CODES = new Set(['scale.notApproved', 'scale.roleChanged']);

/** what the row of `name` offers: [한 명 더] on a role's first agent, [닫기] on an idle added one */
export function rowAction(name: string, rows: readonly ScaleRow[]): { kind: 'add'; row: ScaleRow } | { kind: 'close'; row: ScaleRow } | undefined {
  for (const r of rows) {
    if (r.agent === name) return { kind: 'add', row: r };
    if (r.extras.some((x) => x.name === name && x.idle)) return { kind: 'close', row: r };
  }
  return undefined;
}

/** started but not in the list yet → a "띄우는 중…" row right away (dropped once the agent shows up, or after a minute) */
const PENDING_MS = 60_000;

/**
 * Master panel · Team tab list (dev3-57): every agent of the project as a plain row; a write role's first agent has a small
 * [한 명 더], an idle added one (`<prefix>-<role>-N`) a [닫기]. The first time for a role, the server asks for the user's OK and
 * the row asks in plain words: "<agent> 한 명 더 띄울까요?" [띄우기] [취소] (+ the role's settings). Read-only on the phone page
 */
export function TeamList({ officeId, rows, renderRow, actions = true }: { officeId: string; rows: readonly TeamRowItem[]; renderRow: (r: TeamRowItem) => ReactNode; actions?: boolean }) {
  const roles = useOfficeRoles(officeId);
  const worktrees = useStore((s) => !!s.runtimes[officeId]?.worktrees);
  const { check, recheck } = useHerdrCheck(actions);
  // the role list is cached 30 s: read it fresh when the Team tab opens and whenever an agent joins or leaves this project
  // (only a project with an agent team has roles to ask for — qa-30 A4)
  const team = useStore((s) => hasTeam(s.runtimes, officeId));
  const agents = useStore((s) => Object.values(agentsInOffice(s.agents, officeId)).filter((a) => a.status !== 'offline').length);
  useEffect(() => {
    if (team && actions) loadRoles(officeId, true);
  }, [officeId, team, agents, actions]);
  return (
    <TeamListView
      officeId={officeId}
      rows={rows}
      renderRow={renderRow}
      scale={actions ? scaleRows(roles, worktrees, herdrState(check)) : []}
      retired={actions ? retiredRows(roles) : []}
      onFailed={() => void recheck()}
    />
  );
}

export function TeamListView({
  officeId,
  rows,
  renderRow,
  scale,
  retired = [],
  onFailed,
  initialAsk,
}: {
  officeId: string;
  rows: readonly TeamRowItem[];
  renderRow: (r: TeamRowItem) => ReactNode;
  scale: readonly ScaleRow[];
  retired?: readonly RetiredRow[];
  onFailed?: () => void;
  /** tests: open with the OK question showing */
  initialAsk?: Ask;
}) {
  const [busy, setBusy] = useState<string>();
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  const [ask, setAsk] = useState<Ask | undefined>(initialAsk);
  const [pending, setPending] = useState<{ name: string; at: number }[]>([]);
  const later = useRef<number[]>([]);
  useEffect(() => () => later.current.forEach((h) => clearTimeout(h)), []);
  const names = new Set(rows.map((r) => r.name));
  const waiting = pending.filter((p) => !names.has(p.name) && Date.now() - p.at < PENDING_MS);
  // the role list reads herdr panes through the conflict scan → read again now and once the new pane shows up
  const refresh = () => {
    loadRoles(officeId, true);
    for (const ms of [2_000, 6_000, 15_000]) later.current.push(window.setTimeout(() => loadRoles(officeId, true), ms));
    later.current.push(window.setTimeout(() => setPending((p) => p.filter((x) => Date.now() - x.at < PENDING_MS)), PENDING_MS + 500));
  };
  const add = async (r: ScaleRow, approve: boolean) => {
    setBusy(r.agent);
    setNote(undefined);
    try {
      const out = await scaleRole(officeId, r.role, approve);
      // qa-40 c1: before the user's OK the server answers with a question (200), not an error
      if ('ask' in out) {
        if (!approve) setAsk({ role: r.role, agent: r.agent, changed: out.ask === 'scale.roleChanged' });
        else setNote({ text: msgText(out.messageMsg, out.message), error: true });
        return;
      }
      setAsk(undefined);
      setPending((p) => [...p.filter((x) => x.name !== out.agent), { name: out.agent, at: Date.now() }]);
      setNote({ text: out.state === 'trust-pending' ? msgText(out.messageMsg, out.message) : t('sc.added', { agent: out.agent }) });
      refresh();
    } catch (e) {
      if (!approve && e instanceof ApiError && e.code && ASK_CODES.has(e.code)) setAsk({ role: r.role, agent: r.agent, changed: e.code === 'scale.roleChanged' });
      else {
        setNote({ text: e instanceof Error ? e.message : String(e), error: true });
        onFailed?.(); // herdr may have stopped since the last check → the buttons turn off with the reason
      }
    } finally {
      setBusy(undefined);
    }
  };
  const close = async (r: ScaleRow, agent: string) => {
    setBusy(agent);
    setNote(undefined);
    try {
      const out = await scaleRoleDown(officeId, r.role, agent);
      setNote({ text: t('sc.removed', { agent: out.stopped }) });
      refresh();
    } catch (e) {
      setNote({ text: e instanceof Error ? e.message : String(e), error: true });
      onFailed?.();
    } finally {
      setBusy(undefined);
    }
  };
  const closeRetired = async (x: RetiredRow) => {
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
  const action = (name: string) => {
    const a = rowAction(name, scale);
    if (!a) return null;
    if (a.kind === 'close')
      return (
        <button type="button" className="btn sm ghost tl-act" disabled={!!busy} onClick={() => void close(a.row, name)} aria-label={t('sc.closeAria', { agent: name })}>
          {busy === name ? t('sc.closing') : t('sc.close')}
        </button>
      );
    const r = a.row;
    return (
      // disabled buttons don't show a tooltip everywhere → aria-disabled keeps it hoverable, the reason is also written below
      <button
        type="button"
        className="btn sm tl-act"
        aria-disabled={!!r.why || !!busy}
        title={r.why}
        onClick={() => !r.why && !busy && void add(r, false)}
        aria-label={t('sc.addAria', { agent: r.agent })}
        aria-describedby={r.why ? `sc-why-${r.role}` : undefined}
      >
        {busy === r.agent ? t('sc.working') : t('sc.add')}
      </button>
    );
  };
  const askRow = (name: string) => {
    if (!ask || ask.agent !== name) return null;
    const r = scale.find((x) => x.role === ask.role);
    return (
      <div className="tl-ask" role="group" aria-label={t('sc.addAria', { agent: ask.agent })}>
        <p>{t(ask.changed ? 'sc.askChanged' : 'sc.ask', { agent: ask.agent })}</p>
        <div className="tl-ask-btns">
          <button type="button" className="btn sm primary" disabled={!!busy || !r} onClick={() => r && void add(r, true)}>
            {busy === ask.agent ? t('sc.working') : t('sc.start')}
          </button>
          <button type="button" className="btn sm ghost" disabled={!!busy} onClick={() => setAsk(undefined)}>
            {t('common.cancel')}
          </button>
          <button type="button" className="link-btn" onClick={() => useStore.getState().openTask(officeId, undefined, 'roles')}>
            {t('sc.view')}
          </button>
        </div>
      </div>
    );
  };
  if (!rows.length && !waiting.length && !retired.length) return <p className="ez-dim">{t('mp.teamEmpty')}</p>;
  return (
    <>
      <ul className="mp-rows tl">
        {rows.map((r) => {
          const why = scale.find((x) => x.agent === r.name)?.why;
          const role = scale.find((x) => x.agent === r.name)?.role;
          return (
            <li key={r.id} className="tl-li">
              {renderRow(r)}
              {action(r.name)}
              {why && (
                <span id={`sc-why-${role}`} className="sc-why ez-dim">
                  {why}
                </span>
              )}
              {askRow(r.name)}
            </li>
          );
        })}
        {waiting.map((p) => (
          <li key={`pending:${p.name}`} className="tl-li">
            <div className="mp-row tl-pending" role="status">
              <StatusTile tone="think" />
              <b className="mp-name ez-ell">{p.name}</b>
              <span className="ez-dim">{t('sc.working')}</span>
              <span />
            </div>
          </li>
        ))}
        {retired.map((x) => (
          <li key={`retired:${x.agent}`} className="tl-li">
            <div className="mp-row tl-pending">
              <StatusTile tone="rest" />
              <b className="mp-name ez-ell">{x.agent}</b>
              <span className="ez-dim">{t('sc.retired')}</span>
              <span />
            </div>
            {x.idle ? (
              <button type="button" className="btn sm ghost tl-act" disabled={!!busy} onClick={() => void closeRetired(x)}>
                {busy === x.agent ? t('sc.closing') : t('sc.close')}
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
    </>
  );
}

/** the open "한 명 더 띄울까요?" question: which role, its first agent, and whether its settings changed outside the app */
export interface Ask {
  role: string;
  agent: string;
  changed: boolean;
}
