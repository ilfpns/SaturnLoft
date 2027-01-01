import type { AgentState, OfficeRoles, Task } from '@oma/shared';
import { useStore } from '../store.ts';
import { msgText, t } from '../i18n/index.ts';
import { useNow } from '../hooks.ts';
import { contextRatio, formatUsd, officeHasApi } from '../control.ts';
import { compact } from './dashboardModel.ts';
import { recentActivity } from '../easy.ts';
import { herdrName } from '../agentRole.ts';
import { shortLine, shortPath } from '../agentFacts.ts';
import { useOfficeRoles } from '../officeRoles.ts';
import { tokensToday } from '../universe/model.ts';
import { chipOf, chipWord } from '../universe/chips.ts';
import { costToday } from '@oma/shared';
import { formatDuration } from '../control.ts';
import { detailText } from '../i18n/index.ts';
import { toneOf } from '../components/ui.tsx';
import { StatusTile } from '../universe/icons.tsx';
import { taskWorkerName } from '../taskWorker.ts';

/** where a Task is in its run (dev3-47 roster): dispatched / working / testing / review / merge, or held */
export type RosterPhase = 'dispatched' | 'work' | 'test' | 'review' | 'merge' | 'hold';

export interface RosterRow {
  /** herdr name (pane) */
  name: string;
  role: string;
  lead: boolean;
  /** claude / codex / … */
  runner: string;
  /** status chip word (English lowercase) */
  chip: string;
  agentId?: string;
  task?: { id: string; title: string; phase: RosterPhase; since?: number; branch?: string; worktree?: string; held?: string };
  context?: number;
  tokens?: number;
  cost?: number;
  last?: { short: string; full: string };
}

const HELD = new Set(['protected-review', 'approval-waiting', 'needs-human', 'agent-blocked', 'role-error', 'budget-stop', 'rate-limited', 'conflict-hold', 'stalled']);

/** the harness agents of an office: one row per live pane of a role (roles without a pane are left out) */
export function rosterRows(roles: OfficeRoles, agents: Record<string, AgentState>, tasks: readonly Task[], now: number, api = false): RosterRow[] {
  const byPane = new Map<string, AgentState>();
  for (const a of Object.values(agents)) {
    const n = herdrName(a);
    if (n) byPane.set(n, a);
  }
  const rows: RosterRow[] = [];
  for (const r of roles.roles) {
    if (!r.role) continue;
    for (const p of r.panes) {
      const a = byPane.get(p.name);
      // dev-91: the task's live worker decides the row (a stale stored name never puts it on another pane's row)
      const mine = tasks.filter((x) => taskWorkerName(x, agents) === p.name || (a && x.assignee === a.id));
      const cur = mine.find((x) => x.status === 'running') ?? mine.find((x) => x.status === 'queued' && x.attention);
      const held = cur?.attention && HELD.has(cur.attention) ? (cur.reasonMsg ? msgText(cur.reasonMsg, cur.reason) : (cur.reason ?? cur.attention)) : undefined;
      const phase: RosterPhase | undefined = !cur ? undefined : held ? 'hold' : cur.status === 'queued' ? 'dispatched' : (cur.phase ?? 'work');
      const row: RosterRow = {
        name: p.name,
        role: r.role.name,
        lead: r.role.orchestrator,
        runner: p.agent ?? r.role.kind,
        // dev-85: always the UI-language word (a pane without an agent used to show the raw English key)
        chip: chipWord(a ? chipOf(a.status, { lead: r.role.orchestrator }) : p.status === 'working' ? 'working' : p.status === 'blocked' ? 'waiting' : 'sleeping'),
      };
      if (a) row.agentId = a.id;
      if (cur && phase) row.task = { id: cur.id, title: cur.title, phase, ...(cur.startedAt ? { since: cur.startedAt } : {}), ...(cur.branch ? { branch: cur.branch } : {}), ...(cur.worktree ? { worktree: cur.worktree } : {}), ...(held ? { held } : {}) };
      if (a) {
        const c = contextRatio(a.usage);
        if (c !== undefined) row.context = c;
        const tok = tokensToday(a, now);
        if (tok > 0) row.tokens = tok;
        if (api && a.source === 'api') {
          const usd = costToday(a.usage, now);
          if (usd) row.cost = usd;
        }
        const last = recentActivity(a.log, 1)[0];
        const text = last ? detailText(last.detail) : undefined;
        if (text) row.last = shortLine(text, 80);
      }
      rows.push(row);
    }
  }
  // the lead first, then by role name
  return rows.sort((x, y) => Number(y.lead) - Number(x.lead) || x.role.localeCompare(y.role) || x.name.localeCompare(y.name));
}

const PHASE_KEY: Record<RosterPhase, 'ro.dispatched' | 'ro.work' | 'ro.test' | 'ro.review' | 'ro.merge' | 'ro.hold'> = {
  dispatched: 'ro.dispatched',
  work: 'ro.work',
  test: 'ro.test',
  review: 'ro.review',
  merge: 'ro.merge',
  hold: 'ro.hold',
};

/** dev3-47: the harness agents on the Tasks screen — role, runner, state, Task + phase, numbers; click → the agent panel */
export function TeamRoster({ officeId }: { officeId: string }) {
  const roles = useOfficeRoles(officeId);
  const agents = useStore((s) => s.agents);
  const tasks = useStore((s) => s.tasks);
  const api = useStore((s) => officeHasApi(s.agents, officeId));
  const now = useNow(15_000);
  if (!roles) return null;
  const rows = rosterRows(roles, agents, tasks.filter((x) => x.office === officeId), now, api);
  if (!rows.length) return null;
  const open = (r: RosterRow) => {
    if (!r.agentId) return;
    const s = useStore.getState();
    s.enterOffice(officeId);
    s.select(r.agentId);
  };
  return (
    <section className="roster" aria-label={t('ro.title')}>
      <h2 className="roster-h">{t('ro.title')}</h2>
      <ul className="roster-list">
        {rows.map((r) => {
          const a = r.agentId ? agents[r.agentId] : undefined;
          return (
            <li key={r.name}>
              <button type="button" className="roster-card" disabled={!r.agentId} onClick={() => open(r)} title={r.agentId ? t('ro.open') : undefined}>
                <span className="roster-top">
                  <StatusTile tone={a ? toneOf(a.status) : 'rest'} />
                  <b className="roster-role">{r.role}</b>
                  {r.lead && <span className="mp-badge">{t('mp.badge')}</span>}
                  <span className="roster-name mono-sm ez-ell">{r.name}</span>
                  <span className="roster-chip">{r.chip}</span>
                </span>
                {r.task && (
                  <span className={`roster-task ${r.task.phase === 'hold' ? 'held' : ''}`}>
                    <span className="roster-phase">{t(PHASE_KEY[r.task.phase])}</span>
                    <span className="ez-ell">{r.task.title}</span>
                    {r.task.since && <span className="roster-dim">{formatDuration(Math.max(0, now - r.task.since))}</span>}
                  </span>
                )}
                {r.task?.held && <span className="roster-held ez-ell">{r.task.held}</span>}
                <span className="roster-meta">
                  <span>{r.runner}</span>
                  {r.context !== undefined && <span>{t('ro.context', { pct: Math.round(r.context * 100) })}</span>}
                  {r.tokens !== undefined && <span>{t('ro.tokens', { n: compact(r.tokens) })}</span>}
                  {r.cost !== undefined && <span>{formatUsd(r.cost)}</span>}
                  {r.task?.branch && (
                    <span className="mono-sm ez-ell" title={r.task.worktree}>
                      {r.task.branch}
                      {r.task.worktree ? ` · ${shortPath(r.task.worktree)}` : ''}
                    </span>
                  )}
                </span>
                {r.last && (
                  <span className="roster-last ez-ell" title={r.last.full}>
                    {r.last.short}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
