import { roleWord } from '../agentRole.ts';
import { useEffect, useMemo, useState } from 'react';
import { Background, Controls, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { AgentState, Gate, HarnessBudget, HarnessLimit, Task, TaskStatus } from '@oma/shared';
import { useStore } from '../store.ts';
import { cssColor } from '../office/palette.ts';
import { StarIcon } from '../components/StarIcon.tsx';
import { layoutTasks } from './taskLayout.ts';
import { acceptLocalOrchestration, approveGate, fetchGates, fetchHarness, fetchOfficeTasks, guardedFetch, setHarnessPaused } from '../api.ts';
import { CopyButton } from '../components/CopyButton.tsx';
import { attentionLabel, LOUD_ATTENTIONS, PHASE_LABEL, STATUS_LABEL, TaskFilesModal, TaskSide } from './TaskSide.tsx';
import { GatesPanel } from './GatesPanel.tsx';
import { MergeConfirm } from './GateDiff.tsx';
import { ConflictsPanel } from './ConflictsPanel.tsx';
import { RolesPanel } from './RolesPanel.tsx';
import { AutoStartBar, AutoStartDialog, useAutoStart } from './AutoStart.tsx';
import { offeredOnce, shouldOffer, waitsForAgent } from './autoStartModel.ts';
import { openConflictCount } from '../harness.ts';
import { useNow, useStationEmpty } from '../hooks.ts';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { HarnessDialog } from '../components/HarnessDialog.tsx';
import { EmptyCard, EmptyState, HARNESS_README_URL } from '../components/EmptyState.tsx';
import { teamActivity } from './taskBoard.ts';
import { harnessChip, HerdrBanner, HerdrDownBanner, useLastHerdrCheck } from '../components/HerdrStatus.tsx';
import { locale, msgText, t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { StatusPill, Seg, Toast as ToastView } from '../components/ui.tsx';
import { Presence } from '../components/Presence.tsx';
import { MenuButton, type MenuItem } from '../components/Menu.tsx';
import { isTaskViewMode, TASK_VIEW_KEY, usePref, type TaskViewMode } from '../prefs.ts';
import { TaskBoard } from './TaskBoard.tsx';
import { useInboxItems } from '../inbox.ts';
import { TaskLoader } from '../taskLoad.ts';
import { TaskGoalPanel } from './TaskGoalPanel.tsx';
import { TeamRoster } from './TeamRoster.tsx';
import { goalPanel } from './taskGoal.ts';
import { officeHasApi, pickMainAgent } from '../control.ts';
import { agentsInOffice } from '../offices.ts';
import { GOAL_CELLS, goalSummary } from './goalPanel.ts';
import { droppedNote } from './blockModel.ts';
import { taskWorkerName } from '../taskWorker.ts';
import { termTip } from '../components/Term.tsx';
import { breakable } from '../components/breakable.tsx';
import { noteHarnessStatus, NotRepoCard, type NotRepoInfo } from '../components/NotRepo.tsx';
import { GitInitMade, useGitInitMade } from '../components/GitInit.tsx';
import { takeOver, TakeoverBanner } from './Takeover.tsx';
import { OmaSettingsChange } from './ChangeReview.tsx';
import { TeamChangeCard } from './TeamReconnect.tsx';

export const TASK_COLORS: Record<TaskStatus, number> = {
  pending: 0x8d8a83,
  queued: 0xb9a46a,
  running: 0x5b8def,
  done: 0x6fd08c,
  failed: 0xe0533f,
  skipped: 0x6b6862,
};

type TaskNodeData = { task: Task; assigneeName?: string; assigneeStar?: Pick<AgentState, 'id' | 'source' | 'name' | 'status'>; selected: boolean };
type TaskNode = Node<TaskNodeData, 'task'>;

function TaskNodeView({ data }: NodeProps<TaskNode>) {
  const { task, assigneeName, assigneeStar, selected } = data;
  const herdr = useLastHerdrCheck();
  return (
    <div className={`task-node ${task.status}${selected ? ' selected' : ''}`}>
      <Handle type="target" position={Position.Left} />
      <div className="task-title" title={task.title}>
        {task.title}
      </div>
      <div className="task-meta">
        <span className="badge" style={{ background: cssColor(TASK_COLORS[task.status]) }}>
          {STATUS_LABEL[task.status]}
        </span>
        {task.status === 'running' && task.phase && <span className={`task-phase ${task.phase}`}>{PHASE_LABEL[task.phase]}</span>}
        {task.role && <span className="task-role">{task.role}</span>}
        {(task.attempts ?? 0) > 1 && (
          <span className="task-attempts" title={task.failedOn?.length ? t('tg.failedOn', { list: task.failedOn.join(', ') }) : undefined}>
            {t('tg.retries', { n: (task.attempts ?? 1) - 1 })}
          </span>
        )}
      </div>
      {assigneeName && (
        <div className="assignee" title={task.assignee}>
          {assigneeStar && <StarIcon agent={assigneeStar} size={16} />}
          {assigneeName}
          {roleWord(assigneeName, task.role) && <span className="role-of"> · {task.role}</span>}
        </div>
      )}
      {task.branch && (
        <div className="task-branch" title={task.worktree ? `worktree: ${task.worktree}` : undefined}>
          ⎇ {breakable(task.branch)}
          {task.mergedAs ? ` · ${t('tg.merged')}` : ''}
        </div>
      )}
      {task.attention && (
        <div className={`task-attention${LOUD_ATTENTIONS.has(task.attention) ? ` loud ${task.attention}` : ''}`} title={msgText(task.reasonMsg, task.reason)}>
          ! {attentionLabel(task.attention, herdr, task.reasonMsg?.code)}
          {task.attention === 'approval-waiting' && task.screenTail ? ` · ${t('tg.viewScreen')}` : ''}
        </div>
      )}
      {task.detail && <div className="task-detail">{task.detail}</div>}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { task: TaskNodeView };

/** `.oma/` is committed to git (qa-23 M8): the runtime won't start — say why and how to fix it, instead of "no harness" */
export const UNTRACK_OMA_CMD = 'git rm -r --cached .oma';
export function CommittedOmaCard({ onRecheck }: { onRecheck: () => void }) {
  return (
    <div className="empty-overlay">
      <div className="empty-card" role="region" aria-labelledby="committed-oma-title">
        <h2 id="committed-oma-title" className="empty-card-title">
          {t('tg.committedTitle')}
        </h2>
        <p className="empty-card-body">{t('tg.committedBody')}</p>
        <div className="committed-cmd">
          <code>{UNTRACK_OMA_CMD}</code>
          <CopyButton text={UNTRACK_OMA_CMD} />
        </div>
        <p className="empty-card-note">{t('tg.committedNote')}</p>
        <div className="empty-card-actions">
          <button type="button" className="empty-card-primary" onClick={onRecheck}>
            {t('hd.recheck')}
          </button>
        </div>
      </div>
    </div>
  );
}

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(1)}`;
const KIND_NAME: Record<HarnessLimit['kind'], string> = { claude: 'Claude', codex: 'Codex' };

/** 하네스 머리: 오늘 예산 (상한 없으면 사용액만) */
export function BudgetMeter({ budget }: { budget: HarnessBudget }) {
  const ratio = budget.limitUsd ? Math.min(1, budget.todayUsd / budget.limitUsd) : 0;
  const label = budget.limitUsd === null ? t('tg.budgetNoLimit', { usd: usd(budget.todayUsd) }) : t('tg.budget', { usd: usd(budget.todayUsd), limit: usd(budget.limitUsd) });
  const tip =
    budget.state === 'stop'
      ? t('tg.budgetStopTip')
      : budget.state === 'warning'
        ? t('tg.budgetWarnTip')
        : t('tg.budgetTip');
  return (
    <span className={`budget-meter ${budget.state}`} title={tip} aria-label={label}>
      {budget.limitUsd !== null && (
        <span className="budget-bar" aria-hidden>
          <span style={{ width: `${Math.round(ratio * 100)}%` }} />
        </span>
      )}
      {label}
      {budget.state === 'stop' && ` · ${t('tg.assignStopped')}`}
    </span>
  );
}

/** 레이트리밋 쿨다운 칩 (남은 분) */
export function LimitChips({ limits, now }: { limits: HarnessLimit[]; now: number }) {
  const live = limits.filter((l) => l.until > now);
  if (!live.length) return null;
  return (
    <>
      {live.map((l) => (
        <span key={l.kind} className="limit-chip" title={`${msgText(l.reasonMsg, l.reason)}\n${t('tg.noAssignUntil', { time: new Date(l.until).toLocaleTimeString(locale()) })}`}>
          {t('tg.limitChip', { kind: KIND_NAME[l.kind], min: Math.max(1, Math.ceil((l.until - now) / 60_000)) })}
        </span>
      ))}
    </>
  );
}

/**
 * 목표 판 v2 (brief-27 §3-6): 지금 목표 · 제목 · "리더가 N개로 나눠 맡겼어요", 오른쪽 위 비용,
 * 큰 퍼센트(작업별 진행률 평균) + "N개 중 M개 끝냈어요 · K개 하는 중", 세로 칸 40개 (흑백 — 상태 색은 아래 카드가 맡는다)
 */
export function GoalPanel({ tasks, budget }: { tasks: readonly Task[]; budget?: HarnessBudget | undefined }) {
  const g = useMemo(() => goalSummary(tasks), [tasks]);
  if (!g) return null;
  const cost = budget ? (budget.limitUsd === null ? t('gp.costNoLimit', { usd: usd(budget.todayUsd) }) : t('gp.cost', { usd: usd(budget.todayUsd), limit: usd(budget.limitUsd) })) : undefined;
  return (
    <section className="goal-panel" aria-labelledby="goal-panel-title">
      <header className="gp-top">
        <div className="gp-head">
          <span className="gp-label">{t('gp.label')}</span>
          <h2 id="goal-panel-title" className="gp-title" title={g.title}>
            {g.title}
          </h2>
          <span className="gp-split">{t('gp.split', { n: g.total + (g.dropped ?? 0) })}</span>
        </div>
        {cost && (
          <span className="gp-cost" title={budget?.limitUsd !== null ? t('gp.costTip') : undefined}>
            {cost}
          </span>
        )}
      </header>
      <div className="gp-mid">
        <b className="gp-pct">{g.pct}%</b>
        <span className="gp-sum">{(g.stopped ? t('goal.stoppedCount', { done: g.done, n: g.total }) : t('gp.progress', { total: g.total, done: g.done, running: g.running })) + droppedNote(g.dropped)}</span>
      </div>
      <div className="gp-cells" role="img" aria-label={t('gp.bar', { pct: g.pct })}>
        {Array.from({ length: GOAL_CELLS }, (_, i) => (
          <i key={i} className={i < g.filled ? 'on' : ''} />
        ))}
      </div>
      {g.others.length > 0 && (
        <p className="gp-others" title={g.others.join('\n')}>
          {t('gp.others', { n: g.others.length, list: g.others.join(' · ') })}
        </p>
      )}
    </section>
  );
}

/** sticky = 닫을 때까지 남는다 (거절된 머지 사유 등, qa-11 P2-D) */
type Toast = { text: string; kind: 'ok' | 'warn' | 'err'; sticky?: boolean };
/**
 * harness = 이 오피스에 `.oma/` 하네스가 있음, legacy = 하네스 없음 (외부 하네스가 PUT /api/tasks로 올린 목록만, 목표 입력 없음),
 * locked = 다른 SaturnLoft 서버가 이 오피스 하네스를 잡고 있음 (이 서버는 Task가 없다),
 * unreachable = 하네스 오피스인데 서버에 닿지 않음 (끊김) — 마지막으로 받은 Task를 읽기 전용으로 보이고, 다시 연결되면 다시 받는다 (qa-7 P2-2)
 */
type Mode = 'loading' | 'harness' | 'legacy' | 'locked' | 'unreachable';

export function TaskGraph() {
  const officeId = useStore((s) => s.officeId);
  const allTasks = useStore((s) => s.tasks);
  const agents = useStore((s) => s.agents);
  const runtime = useStore((s) => (officeId ? s.runtimes[officeId] : undefined));
  const herdrCheck = useLastHerdrCheck();
  // dollar budget = API-key spend only: no API-key agent in this project → no budget meter / goal cost (dev3-39)
  const budget = runtime?.budget && officeHasApi(agents, officeId) ? runtime.budget : undefined;
  const apply = useStore((s) => s.apply);
  const setView = useStore((s) => s.setView);
  const taskFocus = useStore((s) => s.taskFocus);
  const clearTaskFocus = useStore((s) => s.clearTaskFocus);
  const now = useNow(15_000);
  const [mode, setMode] = useState<Mode>('loading');
  const [confirmClear, setConfirmClear] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filesFor, setFilesFor] = useState<{ id: string; focus?: 'detail' } | null>(null);
  const [gatesOpen, setGatesOpen] = useState(false);
  const [conflictsOpen, setConflictsOpen] = useState(false);
  const [rolesOpen, setRolesOpen] = useState(false);
  const [harnessOpen, setHarnessOpen] = useState(false);
  const [confirmGate, setConfirmGate] = useState<Gate | null>(null);
  const [viewMode, setViewMode] = usePref<TaskViewMode>(TASK_VIEW_KEY, 'board', isTaskViewMode);
  const gates = useStore((s) => (officeId ? s.gates[officeId] : undefined));
  const inboxAll = useInboxItems();
  const inboxItems = officeId ? inboxAll[officeId] : undefined;
  const openConflicts = useStore((s) => (officeId ? openConflictCount(s.conflicts[officeId]) : 0));

  useEffect(() => {
    if (!toast || toast.sticky) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  // 이 오피스에 하네스 런타임이 있나 (있으면 목록을 받아 store에 채운다).
  // 런타임은 WS(snapshot·harness-runtime)로 알려지므로, 없는 오피스는 요청하지 않는다 (404 콘솔 오류 없이 외부 하네스 모드).
  // 나중에 런타임이 생기면(하네스 만들기) hasRuntime이 바뀌어 다시 받는다.
  // 끊긴 동안에는 요청하지 않고(마지막 목록을 읽기 전용으로), 다시 붙어 스냅샷이 오면 한 번 다시 받는다 (qa-8 P1-1)
  const hasRuntime = !!runtime && runtime.state !== 'stopped';
  const locked = runtime?.state === 'locked';
  const snapshotSeq = useStore((s) => s.snapshotSeq);
  const synced = useStore((s) => s.synced);
  const loader = useMemo(
    () =>
      new TaskLoader({
        fetchTasks: fetchOfficeTasks,
        setMode,
        loaded: (id, r) => {
          apply({ type: 'harness-runtime', officeId: id, runtime: r.runtime });
          for (const task of r.tasks) apply({ type: 'task', officeId: id, task });
        },
      }),
    [apply],
  );
  useEffect(() => () => loader.stop(), [loader]);
  useEffect(() => setSelectedId(null), [officeId]);
  useEffect(() => {
    loader.sync({ officeId, hasRuntime, locked, connected: synced, snapshotSeq });
  }, [loader, officeId, hasRuntime, locked, synced, snapshotSeq]);

  // 대시보드 "작업 그래프에서 보기": 목록을 받은 뒤 그 Task를 연다
  useEffect(() => {
    if (mode !== 'harness' || !taskFocus || taskFocus.officeId !== officeId) return;
    if (taskFocus.taskId) setSelectedId(taskFocus.taskId);
    if (taskFocus.gates) setGatesOpen(true);
    // merge 표시를 눌렀을 때 (brief-30 §33): "Merge <branch>를 열었어요" — 조사는 branch 끝소리로
    if (taskFocus.mergeToast) {
      const pending = (useStore.getState().gates[taskFocus.officeId] ?? []).find((g) => g.status === 'pending');
      const branch = pending?.detail?.from ?? 'oma/integration';
      setToast({ text: t('gate.opened', { branch }), kind: 'ok' });
    }
    if (taskFocus.conflicts) setConflictsOpen(true);
    if (taskFocus.roles) setRolesOpen(true);
    // 머리 줄 "일 맡기기": 목표 칸으로 (보드가 그려진 뒤)
    if (taskFocus.goal && officeId) useStore.getState().openAssign(officeId);
    clearTaskFocus();
  }, [mode, taskFocus, officeId, clearTaskFocus]);

  // 보드 "내 승인 필요" 열: 승인 대기 게이트 (이후는 WS 'gates'로 갱신)
  const worktrees = !!runtime?.worktrees;
  const gatesPending = runtime?.gatesPending ?? 0;
  useEffect(() => {
    if (mode !== 'harness' || !officeId || !worktrees) return;
    let alive = true;
    fetchGates(officeId)
      .then((r) => alive && apply({ type: 'gates', officeId, gates: r.gates }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [mode, officeId, worktrees, gatesPending, apply]);

  // 병합 게이트 승인: 확인 창을 거친 뒤에만 (push·PR은 승인 화면이 저장소 미리보기·확인 창을 연다)
  const approveFromBoard = (g: Gate) => {
    if (g.kind === 'merge-main') setConfirmGate(g);
    else setGatesOpen(true);
  };
  const approveMerge = async (g: Gate) => {
    if (!officeId) return;
    try {
      await approveGate(officeId, g.id);
      setToast({ text: t('gate.merged', { to: g.detail?.to ?? 'main' }), kind: 'ok' });
    } catch (e) {
      setToast({ text: t('gate.notMerged', { error: (e as Error).message }), kind: 'warn', sticky: true });
    }
  };

  const tasks = useMemo(() => (mode === 'harness' || mode === 'locked' || mode === 'unreachable' ? allTasks.filter((t) => t.office === officeId) : allTasks.filter((t) => !t.office)), [allTasks, mode, officeId]);
  const selected = selectedId ? tasks.find((t) => t.id === selectedId) : undefined;

  // 빠진 역할 자동 시작 (D49): 담당이 없어 기다리는 Task가 있으면 상태를 읽고, 처음 한 번은 확인 창을 저절로 연다
  const waiting = useMemo(() => waitsForAgent(tasks), [tasks]);
  const [autoStatus, reloadAuto] = useAutoStart(mode === 'harness' ? (officeId ?? undefined) : undefined, mode === 'harness' && waiting);
  const [autoOpen, setAutoOpen] = useState(false);
  const offer = shouldOffer(autoStatus);
  // never on top of another dialog (qa-23 N7: "Add agent" opened Team roles and this one stacked) — it opens after that one closes
  const otherDialog = rolesOpen || gatesOpen || conflictsOpen || harnessOpen || !!confirmGate || confirmClear;
  useEffect(() => {
    if (offer && officeId && !otherDialog && !offeredOnce(officeId)) setAutoOpen(true);
  }, [offer, officeId, otherDialog]);

  const { nodes, edges } = useMemo(() => {
    const layout = layoutTasks(tasks);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const nodes: TaskNode[] = layout.nodes.map((p) => {
      const task = byId.get(p.id)!;
      const a = task.assignee ? agents[task.assignee] : undefined;
      const data: TaskNodeData = { task, selected: task.id === selectedId };
      if (task.assignee || task.assigneeName) {
        data.assigneeName = taskWorkerName(task, agents);
        // 오피스와 같은 별 (떠난 에이전트는 offline 별)
        if (task.assignee) data.assigneeStar = { id: task.assignee, source: a?.source ?? 'webhook', name: data.assigneeName ?? task.assignee, status: a?.status ?? 'offline' };
      }
      return { id: p.id, type: 'task', position: { x: p.x, y: p.y }, data };
    });
    const edges: Edge[] = layout.edges.map((e) => ({
      ...e,
      animated: byId.get(e.target)?.status === 'running',
    }));
    return { nodes, edges };
  }, [tasks, agents, selectedId]);

  const clearAll = async () => {
    try {
      const res = await guardedFetch('/api/tasks', { method: 'DELETE' });
      setToast(res.ok ? { text: t('tg.cleared'), kind: 'ok' } : { text: t('tg.clearFailed', { status: res.status }), kind: 'err' });
    } catch {
      setToast({ text: t('keys.noServer'), kind: 'err' });
    }
  };

  const togglePause = async () => {
    if (!officeId || !runtime) return;
    try {
      const r = await setHarnessPaused(officeId, runtime.state === 'running');
      apply({ type: 'harness-runtime', officeId, runtime: r });
    } catch (e) {
      setToast({ text: t('tg.toggleFailed', { error: (e as Error).message }), kind: 'err' });
    }
  };

  const paused = runtime?.state === 'paused';
  const chip = harnessChip(paused, runtime?.herdrMissing, herdrCheck);
  // dev2-59: while running, say what is true (working / something needs you / idle), not always "팀이 일하는 중"
  const activity = useMemo(() => teamActivity(tasks, runtime?.gatesPending ?? 0), [tasks, runtime?.gatesPending]);
  // brief-27 §3-6 goal panel (universe mode; classic keeps the old page)
  const classic = useStore((s) => s.classicView);
  const goalView = useMemo(() => (mode === 'harness' ? goalPanel(tasks, { gates: gates ?? undefined, gatesPending: runtime?.gatesPending }) : undefined), [mode, tasks, gates, runtime?.gatesPending]);
  const officeName = useStore((s) => (s.officeId ? Object.values(s.agents).find((a) => a.office?.id === s.officeId)?.office?.name : undefined));
  const leadName = useStore((s) => {
    if (!officeId) return undefined;
    const id = pickMainAgent(agentsInOffice(s.agents, officeId), s.mainPinned);
    return id ? s.agents[id]?.name : undefined;
  });
  // 하네스가 없고 작업도 없으면 그래프 자리에 안내 카드 (외부 하네스가 Task를 올렸으면 그래프만). 일 맡기기는 창으로 (brief-27)
  const noHarness = mode === 'legacy' && tasks.length === 0;
  const storeLoaded = useStore((s) => s.loaded);
  const loadingView = tasks.length === 0 && (!storeLoaded || mode === 'loading');
  // M8: a harness exists but `.oma/` is committed → explain + fix instead of "Set up the harness"
  // qa-25 N2: a folder that isn't a git repository root can't have a harness → say so instead of "Set up the harness"
  const [committed, setCommitted] = useState(false);
  const [notRepo, setNotRepo] = useState<NotRepoInfo>();
  const [committedSeq, setCommittedSeq] = useState(0);
  // qa-29 B5: a change history made (or removed) anywhere re-reads this folder's state
  const gitInit = useGitInitMade(officeId).version;
  useEffect(() => {
    setCommitted(false);
    setNotRepo(undefined);
    if (!noHarness || !officeId) return;
    let alive = true;
    fetchHarness(officeId)
      .then((s) => {
        noteHarnessStatus(officeId, s);
        if (!alive) return;
        setCommitted(!!s.committed);
        setNotRepo(s.notRepo ? { root: s.root, notRepo: s.notRepo, ...(s.repoTop ? { repoTop: s.repoTop } : {}) } : undefined);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [noHarness, officeId, committedSeq, gitInit]);
  const stationEmpty = useStationEmpty();
  // "하네스 ▾": 역할 · 승인 · 충돌 · 일시정지/재개 · 하네스 설정 (예전 한 줄 버튼들)
  const harnessItems: MenuItem[] = [
    { id: 'roles', label: t('tg.roles'), title: t('tg.rolesTip'), onSelect: () => setRolesOpen(true) },
    ...(runtime?.worktrees
      ? [{ id: 'gates', label: <>{t('tg.gates')}{runtime.gatesPending ? <span className="pop-n warn">{runtime.gatesPending}</span> : null}</>, title: t('tg.gatesTip'), onSelect: () => setGatesOpen(true) }]
      : []),
    { id: 'conflicts', label: <>{t('tg.conflicts')}{openConflicts ? <span className="pop-n err">{openConflicts}</span> : null}</>, title: t('tg.conflictsTip'), onSelect: () => setConflictsOpen(true) },
    { id: 'pause', label: paused ? t('tg.resume') : t('tg.pause'), onSelect: () => void togglePause(), separated: true },
    { id: 'settings', label: t('tb.harnessSettings'), onSelect: () => setHarnessOpen(true) },
  ];
  const menuBadge = (runtime?.gatesPending ?? 0) + openConflicts;
  return (
    // dev3-58 (app-1 R3): in Graph mode a phone gives the graph the screen (goal card one line, no roster; styles.css)
    <section className={`view view-scroll view-graph tasks${viewMode === 'graph' && !noHarness && tasks.length > 0 ? ' tasks-graph' : ''}`}>
      <header className="tasks-head">
        {/* universe mode: "‹ Dashboard  project  Tasks" (no top bar on this page, brief-27 §3-8) */}
        {!classic && (
          <button type="button" className="link-btn tasks-back" onClick={() => setView('dashboard')} aria-label={t('tab.dashboard')}>
            ‹ <span className="wm-inline" aria-hidden>{t('wm.dashboard')}</span>
          </button>
        )}
        {!classic && officeName && <span className="tasks-project">{officeName}</span>}
        <h1 className="view-title">{t('tab.graph')}</h1>
        {mode === 'locked' && runtime ? (
          // the chip does what the banner's [Take over here] does (dev-73)
          <button type="button" className="chip-btn" title={`${t('tk.chipTip')} · ${t('hx.chipPrefix', { p: runtime.prefix })}`} onClick={() => officeId && void takeOver(officeId)}>
            <StatusPill tone="wait">{runtime.takeover?.moved ? t('tk.movedChip') : t('tg.lockedChip')}</StatusPill>
          </button>
        ) : mode === 'harness' && runtime ? (
          <>
            <StatusPill tone={chip === 'paused' ? 'rest' : chip === 'noHerdr' ? 'wait' : activity === 'working' ? 'work' : activity === 'needsYou' ? 'wait' : 'rest'} title={t('tg.rtTip', { p: runtime.prefix })}>
              {chip === 'paused' ? t('tb.harnessPaused') : chip === 'noHerdr' ? t('tb.harnessNoHerdr') : activity === 'working' ? t('tb.harnessRunning') : activity === 'needsYou' ? t('tb.teamNeedsYou') : t('tb.teamIdle')}
            </StatusPill>
            {budget && <BudgetMeter budget={budget} />}
            <LimitChips limits={runtime.limits ?? []} now={now} />
          </>
        ) : null}
        <span className="tasks-head-gap" />
        {tasks.length > 0 && (
          <Seg<TaskViewMode>
            label={t('tb.viewLabel')}
            value={viewMode}
            onChange={setViewMode}
            items={[
              { value: 'board', label: t('tb.board') },
              { value: 'graph', label: t('tb.graph') },
            ]}
          />
        )}
        {mode === 'harness' && runtime ? (
          <MenuButton
            ariaLabel={t('tb.harnessMenu')}
            label={
              <>
                <span className="term" title={termTip('harness')}>
                  {t('rp.harness')}
                </span>{' '}
                <span aria-hidden>▾</span>
                {menuBadge > 0 && <span className="pop-n warn">{menuBadge}</span>}
              </>
            }
            items={harnessItems}
          />
        ) : (
          mode === 'legacy' &&
          tasks.length > 0 && (
            <button className="btn ghost" type="button" onClick={() => setConfirmClear(true)}>
              {t('tg.clearAll')}
            </button>
          )
        )}
      </header>
      {goalView && !classic && <TaskGoalPanel goal={goalView} direct={runtime?.planner === 'noop'} {...(leadName ? { lead: leadName } : {})} {...(budget ? { budget } : {})} />}
      {mode === 'harness' && (runtime?.herdrMissing ? <HerdrBanner /> : <HerdrDownBanner />)}
      {/* dev3-47: the harness agents — role, state, Task + phase, numbers */}
      {mode === 'harness' && officeId && <TeamRoster officeId={officeId} />}
      {mode === 'harness' && runtime?.roleErrors?.length ? (
        <div className="rt-warn" role="alert">
          {t('tg.roleErrors', { n: runtime.roleErrors.length, list: runtime.roleErrors.join(' · ') })}
        </div>
      ) : null}
      {/* qa-26 M2 / brief-34 §3-6: show the change and what gets weaker; keeping the previous settings is the recommended choice */}
      {mode === 'harness' && officeId && runtime?.orchestrationPending ? (
        <OmaSettingsChange officeId={officeId} pending={runtime.orchestrationPending} onToast={(text, kind) => setToast({ text, kind })} />
      ) : null}
      {/* D78 (dev-79): the approved team got more power since — only the changes, asked once */}
      {mode === 'harness' && officeId && <TeamChangeCard officeId={officeId} onToast={(text, kind) => setToast({ text, kind })} />}
      {mode === 'harness' && officeId && <AutoStartBar officeId={officeId} status={autoStatus} now={now} onOffer={() => setAutoOpen(true)} onToast={(text, kind) => setToast({ text, kind })} onChanged={reloadAuto} />}
      {/* dev-73: who holds it · last signal · [Take over here] (plan-11 D77) */}
      {mode === 'locked' && runtime && officeId && <TakeoverBanner officeId={officeId} runtime={runtime} />}

      {classic && (mode === 'harness' || mode === 'locked' || mode === 'unreachable') && tasks.length > 0 && <GoalPanel tasks={tasks} budget={budget} />}
      <div className="graph-wrap">
        <div className="graph-area" data-tour="tasks">
          {/* dev3-58 (app-1 R5): the first data isn't here yet → say so, not "no tasks" or "connect your team" */}
          {loadingView ? (
            <div className="empty" role="status" aria-busy="true">
              <p>{t('common.loading')}</p>
            </div>
          ) : noHarness ? (
            officeId && notRepo ? (
              <NotRepoCard
                info={notRepo}
                officeId={officeId}
                onNext={() => {
                  setCommittedSeq((n) => n + 1);
                  setHarnessOpen(true);
                }}
              />
            ) : officeId && committed ? (
              <CommittedOmaCard onRecheck={() => setCommittedSeq((n) => n + 1)} />
            ) : officeId ? (
              <EmptyCard
                overlay
                title={t('tg.noneTitle')}
                body={t('tg.noneBody')}
                lead={<GitInitMade officeId={officeId} where="tasks" />}
                action={{ label: t('tg.setupHarness'), onClick: () => setHarnessOpen(true) }}
                link={{ label: t('tg.noneWhat'), href: HARNESS_README_URL }}
                note={tRich('tg.noneNote')}
              />
            ) : stationEmpty ? (
              // nothing connected yet: the lobby would be empty too, so show the welcome card (N-9)
              <EmptyState overlay />
            ) : (
              <EmptyCard overlay title={t('tg.pickTitle')} body={t('tg.pickBody')} action={{ label: t('tg.openLobby'), onClick: () => setView('lobby') }} />
            )
          ) : mode === 'unreachable' && tasks.length === 0 ? (
            <div className="empty" role="status">
              <h2>{t('tb.offlineTitle')}</h2>
              <p>{t('tb.offlineBody')}</p>
            </div>
          ) : tasks.length === 0 ? (
            <div className="empty">
              <h2>{t('tg.emptyTitle')}</h2>
              {mode === 'locked' ? (
                <p>{t('tg.emptyLocked')}</p>
              ) : mode === 'harness' ? (
                <>
                  <p>{t(runtime?.planner === 'noop' ? 'tg.emptyHarnessDirect' : 'tg.emptyHarness', { prefix: runtime?.prefix ?? '' })}</p>
                  {/* 일 맡기기는 창으로만 (brief-27 §3-1): 작업이 비었을 때의 안내에서 연다 */}
                  {officeId && (
                    <button type="button" className="btn primary lg" onClick={() => useStore.getState().openAssign(officeId)}>
                      {t('shell.assign')}
                    </button>
                  )}
                </>
              ) : null}
            </div>
          ) : viewMode === 'board' ? (
            <TaskBoard
              tasks={tasks}
              gates={gates ?? []}
              inbox={inboxItems}
              agents={agents}
              {...(mode === 'harness' ? { onOpen: setSelectedId } : {})}
              onApprove={approveFromBoard}
              onReview={() => setGatesOpen(true)}
            />
          ) : (
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              forceColorMode="dark"
              fitView
              fitViewOptions={{ maxZoom: 1.1 }}
              nodesDraggable={false}
              nodesConnectable={false}
              onNodeClick={mode === 'harness' ? (_, n) => setSelectedId(n.id) : undefined}
              onPaneClick={() => setSelectedId(null)}
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={20} />
              <Controls showInteractive={false} />
            </ReactFlow>
          )}
        </div>
        {/* dev3-58 (app-1 R6): ≤ 900 the panel floats over the board — dim the board behind it; a tap there closes it */}
        {mode === 'harness' && officeId && selected && <button type="button" className="task-scrim" tabIndex={-1} aria-label={t('rp.closePanel')} onClick={() => setSelectedId(null)} />}
        <Presence value={mode === 'harness' && officeId && selected ? { officeId, task: selected } : null}>
          {(p) => (
            <TaskSide
              officeId={p.officeId}
              task={p.task}
              tasks={tasks}
              onClose={() => setSelectedId(null)}
              onFiles={(focus) => setFilesFor({ id: p.task.id, ...(focus ? { focus } : {}) })}
              onToast={(text, kind) => setToast({ text, kind })}
            />
          )}
        </Presence>
      </div>

      {autoOpen && officeId && <AutoStartDialog officeId={officeId} onClose={() => setAutoOpen(false)} onStarted={() => reloadAuto()} onToast={(text, kind) => setToast({ text, kind })} />}
      {rolesOpen && officeId && <RolesPanel officeId={officeId} onClose={() => setRolesOpen(false)} onToast={(text, kind) => setToast({ text, kind })} />}
      {conflictsOpen && officeId && <ConflictsPanel officeId={officeId} onClose={() => setConflictsOpen(false)} onToast={(text, kind) => setToast({ text, kind })} />}
      {gatesOpen && officeId && <GatesPanel officeId={officeId} onClose={() => setGatesOpen(false)} onToast={(text, kind, sticky) => setToast({ text, kind, ...(sticky ? { sticky } : {}) })} />}
      {harnessOpen && officeId && <HarnessDialog officeId={officeId} onClose={() => setHarnessOpen(false)} />}
      {filesFor && officeId && <TaskFilesModal officeId={officeId} taskId={filesFor.id} {...(filesFor.focus ? { focus: filesFor.focus } : {})} onClose={() => setFilesFor(null)} />}
      {confirmGate && (
        <MergeConfirm to={confirmGate.detail?.to ?? 'main'} onClose={() => setConfirmGate(null)} onConfirm={() => void approveMerge(confirmGate)} />
      )}
      {confirmClear && (
        <ConfirmModal title={t('tg.clearTitle')} confirmLabel={t('tg.clearAll')} onClose={() => setConfirmClear(false)} onConfirm={() => void clearAll()}>
          {t('tg.clearBody', { n: tasks.length })}
        </ConfirmModal>
      )}
      <Presence value={toast}>
        {(tt) => (
          <ToastView kind={tt.kind} role={tt.sticky ? 'alert' : undefined} className={tt.sticky ? 'sticky' : ''}>
            {tt.text}
            {tt.sticky && (
              <button type="button" className="toast-close" onClick={() => setToast(null)} aria-label={t('ra.closeToast')}>
                ×
              </button>
            )}
          </ToastView>
        )}
      </Presence>
    </section>
  );
}
