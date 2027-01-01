import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store.ts';
import { getLang, t } from '../i18n/index.ts';
import { formatUsd, officeHasApi, pickMainAgent } from '../control.ts';
import { compact } from '../views/dashboardModel.ts';
import { goalPanel } from '../views/taskGoal.ts';
import { stoppedByUser } from '../views/goalDone.ts';
import { blockGoal, goalCountText, goalWork } from '../views/blockModel.ts';
import { ResizablePanel } from '../components/ResizablePanel.tsx';
import { REMOTE } from '../remote/mode.ts';
import { Ticks } from '../views/dashboard/Ticks.tsx';
import { toneOf } from '../components/ui.tsx';
import { agentsInOffice, isMasterSel, MASTER_SEL_PREFIX, officeOf } from '../offices.ts';
import { sourceName } from '../easy.ts';
import { MasterChatBox } from './MasterChat.tsx';
import type { AgentState, Task } from '@oma/shared';
import { durationCoarse } from '../time.ts';
import { LucideIcon, StatusTile } from './icons.tsx';
import { chipOf, chipSr, chipWord, type ChipKey } from './chips.ts';
import { tokensToday, TONE_HEX } from './model.ts';
import { newAgents } from './masterFlow.ts';
import { TeamList } from './RoleScale.tsx';
import { MergeAskCard } from './MasterCards.tsx';
import { mergeReady } from './mergeReady.ts';
import { fetchGates } from '../api.ts';

/**
 * Main goal panel (brief-30 §25-4 / §28-3): what opens when you click the sun (Master) in the Project view.
 * Master + project · status, MAIN GOAL, the average progress, a 40-cell bar, then the work handed to the worker
 * agents (row → zoom into that planet) and "View tasks". Tokens, not dollars (subscription CLIs don't pay per
 * token); the harness API cost / limit shows only when an API-key agent works on the goal.
 */
/**
 * the lead behind the panel: the selected agent, or — when the synthetic Master is selected (no lead when it was clicked,
 * dev3-46) — the lead that has started since (Start Master, qa-29 C3), the same agent the center planet shows
 */
export function panelLead(agentId: string, agents: Record<string, AgentState>, officeId: string | undefined, pinned: string | null | undefined): AgentState | undefined {
  if (agents[agentId]) return agents[agentId];
  if (!officeId || !isMasterSel(agentId)) return undefined;
  const id = pickMainAgent(agentsInOffice(agents, officeId), pinned);
  return id ? agents[id] : undefined;
}

/** the order a 팀 row picks its task: running, then waiting its turn, then failed, then done */
const ROW_RANK: Partial<Record<Task['status'], number>> = { running: 0, pending: 1, queued: 1, failed: 2, done: 3 };

/**
 * dev-90 (qa-40 m4): the task a 팀 row shows for a worker in this goal. A dropped task is never shown, and only a task
 * still waiting its turn reads "순서 대기" (a failed or done one keeps the agent's own word)
 */
export function teamRowTask(onGoal: readonly Task[], id: string): Task | undefined {
  return onGoal
    .filter((x) => x.assignee === id && ROW_RANK[x.status] !== undefined)
    .sort((x, y) => ROW_RANK[x.status]! - ROW_RANK[y.status]! || (y.createdAt ?? 0) - (x.createdAt ?? 0))[0];
}

/** the header chip: the center planet's word (a lead with a team plans; no lead = the synthetic sun's "sleeping") */
export const panelChip = (lead: AgentState | undefined, harness: boolean): ChipKey => (lead ? chipOf(lead.status, { lead: harness }) : 'sleeping');

/** dev3-56: the header chip in the UI language ("쉬는 중" on a Korean screen — never a raw English word there) */
export const panelChipText = (k: ChipKey): string => (getLang() === 'ko' ? chipSr(k) : chipWord(k));

/**
 * dev-88 B13: the team role of an agent: its herdr pane name is `<prefix>-<role>` or `<prefix>-<role>-<n>`.
 * undefined = not a team member (an unnamed pane, a bare transcript session, another team's pane)
 */
export function teamRole(a: Pick<AgentState, 'name' | 'meta'>, prefix: string | undefined): string | undefined {
  if (!prefix) return undefined;
  const h = a.meta?.herdr;
  const pane = typeof h === 'object' && h !== null && typeof (h as { name?: unknown }).name === 'string' ? (h as { name: string }).name : undefined;
  const name = pane ?? (a.name.startsWith(`${prefix}-`) && !/\s/.test(a.name) ? a.name : undefined);
  if (!name?.startsWith(`${prefix}-`)) return undefined;
  const role = name.slice(prefix.length + 1).replace(/-\d+$/, '');
  return /^[a-z0-9][a-z0-9-]*$/.test(role) ? role : undefined;
}

/** no task of the goal moved for this long (and none is running) → the pill says so instead of counting on */
export const GOAL_STALL_MS = 6 * 60 * 60_000;

/**
 * dev3-56: the goal's time pill — one readable unit (분 → 시간 → 일 / min → h → d), "N째 진행 없음" / "No progress for N"
 * once nothing has moved for GOAL_STALL_MS, nothing for a finished goal (its count pill says it all)
 */
export function goalAgePill(list: readonly Pick<Task, 'status' | 'createdAt' | 'startedAt' | 'endedAt'>[], now: number): string | undefined {
  const started = list.reduce((m, x) => Math.min(m, x.createdAt ?? Infinity), Infinity);
  if (!Number.isFinite(started) || list.every((x) => x.status === 'done' || x.status === 'skipped')) return undefined;
  const last = list.reduce((m, x) => Math.max(m, x.createdAt ?? 0, x.startedAt ?? 0, x.endedAt ?? 0), started);
  const running = list.some((x) => x.status === 'running');
  if (!running && now - last >= GOAL_STALL_MS) return t('mp.pillStalled', { d: durationCoarse(now - last) });
  return t('mp.pillFor', { d: durationCoarse(now - started) });
}

/** qa-32 C1: a long name is cut in the middle of its head, never its `-N` end ("alpha-dev-…-2", "alpha-dev-…-3" stay apart) */
export function nameParts(name: string): { head: string; tail: string } {
  const m = /^(.+?)(-\d+)$/.exec(name);
  return m ? { head: m[1]!, tail: m[2]! } : { head: name, tail: '' };
}
function NameKeepEnd({ name }: { name: string }) {
  const { head, tail } = nameParts(name);
  return (
    <>
      <span className="ez-ell">{head}</span>
      {tail && <span className="mp-name-end">{tail}</span>}
    </>
  );
}

export function MasterPanel({ agentId, officeId: here }: { agentId: string; officeId?: string | null }) {
  const agents = useStore((s) => s.agents);
  const tasks = useStore((s) => s.tasks);
  const runtimes = useStore((s) => s.runtimes);
  const gatesAll = useStore((s) => s.gates);
  const select = useStore((s) => s.select);
  // dev3-46: the center planet is selectable even without a lead agent (synthetic "master:<office>" selection)
  const sel: AgentState | undefined = agents[agentId];
  const officeId = sel ? officeOf(sel).id : isMasterSel(agentId) ? agentId.slice(MASTER_SEL_PREFIX.length) : (here ?? undefined);
  const pinned = useStore((s) => s.mainPinned);
  const master = panelLead(agentId, agents, officeId, pinned);
  const leadId = master?.id ?? agentId;
  const mine = useMemo(() => tasks.filter((x) => x.office === officeId), [tasks, officeId]);
  const officeName = useStore((s) => (officeId ? Object.values(s.agents).find((a) => a.office?.id === officeId)?.office?.name : undefined));
  // brief-34 §3-1: tabs chat · team · goal (chat first; "Talk to Master" / "Hand off work" land here)
  const chatFocus = useStore((s) => s.chatFocus);
  const feed = useStore((s) => (officeId ? s.progress[officeId] : undefined));
  const fresh = useMemo(() => newAgents(feed), [feed]);
  const [tab, setTab] = useState<'chat' | 'team' | 'goal'>('chat');
  useEffect(() => {
    if (chatFocus) setTab('chat');
  }, [chatFocus]);
  // dev-88 B3: the merge cards need the gates (the Tasks page loads them too; ws 'gates' keeps them fresh)
  const pendingN = officeId ? (runtimes[officeId]?.gatesPending ?? 0) : 0;
  useEffect(() => {
    if (!officeId || REMOTE || pendingN === 0) return;
    let alive = true;
    fetchGates(officeId).then(
      (r) => alive && useStore.getState().apply({ type: 'gates', officeId, gates: r.gates }),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [officeId, pendingN]);
  if (!officeId) return null;
  const goal = goalPanel(mine, { gates: gatesAll[officeId], gatesPending: runtimes[officeId]?.gatesPending });
  const title = blockGoal(mine)?.title;
  // qa-26 M1: a lead-planned goal is its goalBatch (each task's own goal is its objective); dev-90: the same tasks the rings count
  const onGoal = goalWork(mine)?.list ?? [];
  const workers = [...new Set(onGoal.map((x) => x.assignee).filter((id): id is string => !!id && id !== leadId && !!agents[id]))];
  const now = Date.now();
  const tokens = workers.reduce((n, id) => n + tokensToday(agents[id]!, now), master ? tokensToday(master, now) : 0);
  // the budget counts API-key spend only (dev3-39): its line shows only when this project has an API-key agent
  const api = officeHasApi(agents, officeId);
  const budget = runtimes[officeId]?.budget;
  const chip = panelChip(master, !!(officeId && runtimes[officeId]));
  const rows = workers.map((id) => {
    const a = agents[id]!;
    const task = teamRowTask(onGoal, id);
    return { id, name: a.name, tone: toneOf(a.status), task: task?.title, word: chipWord(chipOf(a.status, { queued: !!task && (task.status === 'pending' || task.status === 'queued') })) };
  });
  const pending = runtimes[officeId]?.gatesPending ?? 0;
  // dev-94 (qa-38 B4): the goal tab asks to merge only once the goal's work is finished, like the chat
  const mergeIds = REMOTE ? [] : (gatesAll[officeId] ?? []).filter((g) => g.kind === 'merge-main' && g.status === 'pending' && mergeReady(g, mine)).map((g) => g.id);
  const pct = goal ? Math.round(goal.progress * 100) : undefined;
  // brief-34 §3-1 team tab: every agent of this project but Master (workers on the goal first)
  const prefix = runtimes[officeId]?.prefix;
  const team = Object.values(agentsInOffice(agents, officeId))
    .filter((a) => a.id !== leadId && a.status !== 'offline')
    // dev-88 B13: only the team's own panes (an unnamed pane or a bare transcript session is not a member)
    .filter((a) => !prefix || !!teamRole(a, prefix))
    .sort((x, y) => Number(workers.includes(y.id)) - Number(workers.includes(x.id)) || x.name.localeCompare(y.name))
    .map((a) => {
      const r = rows.find((x) => x.id === a.id);
      const role = teamRole(a, prefix);
      return { ...(r ?? { id: a.id, name: a.name, tone: toneOf(a.status), task: undefined as string | undefined, word: chipWord(chipOf(a.status)) }), role };
    });
  const age = goalAgePill(onGoal, now);
  const subtitle = [master ? sourceName(master.source) : undefined, t('mp.role')].filter(Boolean).join(' · ');

  return (
    <ResizablePanel kind="control" className="side ez-panel mp" label={t('mp.label')}>
      {/* dev3-60: the title and tabs stay at the top while the panel scrolls (the chat opens at its newest line) */}
      <div className="mp-top">
        <header className="ez-head mp-head">
          <StatusTile tone="think" className="mp-tile" />
          <div className="ez-grow">
            <h2 className="ez-name">
              {t('u.lead')} <span className="mp-badge">{t('mp.badge')}</span>
            </h2>
            <div className="ez-dim ez-ell" title={officeName}>
              {subtitle}
            </div>
          </div>
          {/* dev3-56: the header chip speaks the UI language (a KO screen said raw "sleeping") */}
          <span className="mp-chip">{panelChipText(chip)}</span>
          <button type="button" className="icon-btn u-x" onClick={() => select(null)} aria-label={t('rp.closePanel')} title={t('rp.closeEsc')}>
            <LucideIcon name="x" size={16} />
          </button>
        </header>
        <div className="mp-tabs" role="tablist" aria-label={t('mp.label')}>
          {(['chat', 'team', 'goal'] as const).map((k) => (
            <button key={k} type="button" role="tab" id={`mp-tab-${k}`} aria-selected={tab === k} aria-controls={`mp-pane-${k}`} className={`mp-tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>
              {k === 'chat' ? t('mp.tabChat') : k === 'team' ? t('mp.tabTeam', { n: team.length }) : t('mp.tabGoal')}
              {k === 'chat' && pending > 0 && (
                <span className="mp-tab-n" aria-label={t('u.gateWaiting', { n: pending })}>
                  {pending}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
      {tab === 'chat' && (
        <div className="mp-body mp-chat" role="tabpanel" id="mp-pane-chat" aria-labelledby="mp-tab-chat">
          {goal && title && (
            <div className="mp-pills" aria-label={t('mp.mainGoal')}>
              <span className="mp-pill ez-ell" title={title}>
                {t('mp.pillGoal', { title: title.split('\n')[0]! })}
              </span>
              {/* the stop has its own pill next to it: the count pill doesn't repeat it (dev-94) */}
              <span className="mp-pill">{goalCountText({ total: goal.total, dropped: goal.dropped }, t('mp.pillTasks', { done: goal.done, total: goal.total }))}</span>
              {goal.stopped || stoppedByUser(onGoal) ? <span className="mp-pill">{t('mp.pillStopped')}</span> : age && <span className="mp-pill">{age}</span>}
            </div>
          )}
          {REMOTE ? <p className="ez-dim">{t('mp.noGoal')}</p> : <MasterChatBox officeId={officeId} goalActive={!!goal && !goal.stopped && goal.done < goal.total} goals={title ? 1 : 0} />}
        </div>
      )}
      {tab === 'team' && (
        <div className="mp-body" role="tabpanel" id="mp-pane-team" aria-labelledby="mp-tab-team">
          {/* dev3-57: one plain list; a write role's first agent has [한 명 더], an idle added one [닫기] */}
          <TeamList
            officeId={officeId}
            rows={team}
            actions={!REMOTE}
            renderRow={(x) => {
              const r = team.find((y) => y.id === x.id)!;
              return (
                <button type="button" className={`mp-row ${fresh.has(r.name) ? 'new' : ''}`} onClick={() => select(r.id)}>
                  <StatusTile tone={r.tone} />
                  <b className="mp-name" title={r.name}>
                    <NameKeepEnd name={r.name} />
                    {fresh.has(r.name) && <span className="mc-tag mp-new">{t('u.newAgent')}</span>}
                  </b>
                  <span className="ez-ell ez-dim" title={r.task}>
                    {r.task?.split('\n')[0] ?? (r.role ? t('mp.roleIs', { role: r.role }) : '')}
                  </span>
                  <span className="mp-word" style={{ color: r.tone === 'rest' || r.tone === 'done' ? undefined : TONE_HEX[r.tone] }}>
                    {r.word}
                  </span>
                </button>
              );
            }}
          />
        </div>
      )}
      {tab === 'goal' && (
        <div className="mp-body" role="tabpanel" id="mp-pane-goal" aria-labelledby="mp-tab-goal">
          <div className="mp-k">{t('mp.mainGoal')}</div>
          <p className="mp-goal">{title ?? t('mp.noGoal')}</p>
          {goal && pct !== undefined && (
            <>
              <div className="mp-mid">
                <span className="mp-pct">{pct}%</span>
                <span className="ez-dim">{goalCountText(goal, goal.stopped ? t('goal.stoppedCount', { done: goal.done, n: goal.total }) : t('tgp.count', { done: goal.done, n: goal.total, running: goal.running }))}</span>
              </div>
              <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t('mp.mainGoal')}>
                <Ticks n={40} ratio={goal.progress} height={26} />
              </div>
            </>
          )}
          <p className="ez-dim mp-use">
            {t('mp.tokens', { n: compact(tokens) })}
            {api && budget && budget.limitUsd !== null && (
              <>
                {' · '}
                {t('mp.apiCost', { usd: formatUsd(budget.todayUsd), max: formatUsd(budget.limitUsd) })}
              </>
            )}
          </p>
          {/* dev-88 B3: a waiting merge is a card with [합치기] here too (was a "merge · 승인 대기" row with no button) */}
          {mergeIds.length > 0 ? (
            <ul className="mc-list mp-merge">
              {mergeIds.map((id) => (
                <MergeAskCard key={id} officeId={officeId} gateId={id} />
              ))}
            </ul>
          ) : (
            pending > 0 && (
              <ul className="mp-rows">
                <li>
                  <button type="button" className="mp-row" onClick={() => useStore.getState().openTask(officeId, undefined, 'gates')}>
                    <StatusTile tone="wait" />
                    <b>{t('mp.approvals')}</b>
                    <span className="ez-ell ez-dim">{t('u.gateWaitingN', { n: pending })}</span>
                  </button>
                </li>
              </ul>
            )
          )}
          {!REMOTE && (
            <button type="button" className="btn mp-tasks" onClick={() => useStore.getState().openTask(officeId)}>
              {t('dh.viewTasks')} ›
            </button>
          )}
        </div>
      )}
    </ResizablePanel>
  );
}
