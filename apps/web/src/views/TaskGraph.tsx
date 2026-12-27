import { useEffect, useMemo, useState } from 'react';
import { Background, Controls, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { AgentState, HarnessBudget, HarnessLimit, Task, TaskStatus } from '@oma/shared';
import { useStore } from '../store.ts';
import { BackBar } from '../components/BackBar.tsx';
import { cssColor } from '../office/palette.ts';
import { StarIcon } from '../components/StarIcon.tsx';
import { layoutTasks } from './taskLayout.ts';
import { ApiError, fetchOfficeTasks, guardedFetch, postOfficeGoal, setHarnessPaused } from '../api.ts';
import { ATTENTION_LABEL, LOUD_ATTENTIONS, PHASE_LABEL, STATUS_LABEL, TaskFilesModal, TaskSide } from './TaskSide.tsx';
import { GatesPanel } from './GatesPanel.tsx';
import { ConflictsPanel } from './ConflictsPanel.tsx';
import { RolesPanel } from './RolesPanel.tsx';
import { openConflictCount } from '../harness.ts';
import { useNow } from '../hooks.ts';
import { ConfirmModal } from '../components/ConfirmModal.tsx';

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
          <span className="task-attempts" title={task.failedOn?.length ? `실패: ${task.failedOn.join(', ')}` : undefined}>
            재시도 {(task.attempts ?? 1) - 1}
          </span>
        )}
      </div>
      {assigneeName && (
        <div className="assignee" title={task.assignee}>
          {assigneeStar && <StarIcon agent={assigneeStar} size={16} />}
          {assigneeName}
        </div>
      )}
      {task.branch && (
        <div className="task-branch" title={task.worktree ? `worktree: ${task.worktree}` : undefined}>
          ⎇ {task.branch}
          {task.mergedAs ? ' · 머지됨' : ''}
        </div>
      )}
      {task.attention && (
        <div className={`task-attention${LOUD_ATTENTIONS.has(task.attention) ? ` loud ${task.attention}` : ''}`} title={task.reason}>
          ! {ATTENTION_LABEL[task.attention]}
          {task.attention === 'approval-waiting' && task.screenTail ? ' · 화면 보기' : ''}
        </div>
      )}
      {task.detail && <div className="task-detail">{task.detail}</div>}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { task: TaskNodeView };

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(1)}`;
const KIND_NAME: Record<HarnessLimit['kind'], string> = { claude: 'Claude', codex: 'Codex' };

/** 하네스 머리: 오늘 예산 (상한 없으면 사용액만) */
export function BudgetMeter({ budget }: { budget: HarnessBudget }) {
  const ratio = budget.limitUsd ? Math.min(1, budget.todayUsd / budget.limitUsd) : 0;
  const label = budget.limitUsd === null ? `오늘 ${usd(budget.todayUsd)} · 예산 없음` : `오늘 ${usd(budget.todayUsd)} / ${usd(budget.limitUsd)}`;
  const tip =
    budget.state === 'stop'
      ? '오늘 예산을 넘어 새 배정을 멈췄습니다 (실행 중인 Task는 끝까지). 내일 또는 .oma/config.json의 dailyBudgetUsd를 올리면 재개합니다.'
      : budget.state === 'warning'
        ? '오늘 예산의 80%를 넘었습니다'
        : '이 오피스 에이전트들의 오늘 추정 비용 (공개 단가 기준)';
  return (
    <span className={`budget-meter ${budget.state}`} title={tip} aria-label={label}>
      {budget.limitUsd !== null && (
        <span className="budget-bar" aria-hidden>
          <span style={{ width: `${Math.round(ratio * 100)}%` }} />
        </span>
      )}
      {label}
      {budget.state === 'stop' && ' · 배정 중지'}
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
        <span key={l.kind} className="limit-chip" title={`${l.reason}\n${new Date(l.until).toLocaleTimeString()}까지 새 배정 없음`}>
          {KIND_NAME[l.kind]} 레이트리밋 · {Math.max(1, Math.ceil((l.until - now) / 60_000))}분
        </span>
      ))}
    </>
  );
}

type Toast = { text: string; kind: 'ok' | 'warn' | 'err' };
/**
 * harness = 이 오피스에 `.oma/` 하네스가 있음, legacy = 외부 하네스(PUT /api/tasks)·noop 전역 목록,
 * locked = 다른 Oh-my-Agents 서버가 이 오피스 하네스를 잡고 있음 (이 서버는 Task가 없다)
 */
type Mode = 'loading' | 'harness' | 'legacy' | 'locked';

export function TaskGraph() {
  const officeId = useStore((s) => s.officeId);
  const allTasks = useStore((s) => s.tasks);
  const agents = useStore((s) => s.agents);
  const runtime = useStore((s) => (officeId ? s.runtimes[officeId] : undefined));
  const apply = useStore((s) => s.apply);
  const taskFocus = useStore((s) => s.taskFocus);
  const clearTaskFocus = useStore((s) => s.clearTaskFocus);
  const now = useNow(15_000);
  const [mode, setMode] = useState<Mode>('loading');
  const [goal, setGoal] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filesFor, setFilesFor] = useState<string | null>(null);
  const [gatesOpen, setGatesOpen] = useState(false);
  const [conflictsOpen, setConflictsOpen] = useState(false);
  const [rolesOpen, setRolesOpen] = useState(false);
  const openConflicts = useStore((s) => (officeId ? openConflictCount(s.conflicts[officeId]) : 0));

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  // 이 오피스에 하네스 런타임이 있나 (있으면 목록을 받아 store에 채운다).
  // 런타임은 WS(snapshot·harness-runtime)로 알려지므로, 없는 오피스는 요청하지 않는다 (404 콘솔 오류 없이 외부 하네스 모드).
  // 나중에 런타임이 생기면(하네스 만들기) hasRuntime이 바뀌어 다시 받는다
  const hasRuntime = !!runtime;
  const locked = runtime?.state === 'locked';
  useEffect(() => {
    setSelectedId(null);
    if (!officeId || !hasRuntime) {
      setMode('legacy');
      return;
    }
    if (locked) {
      setMode('locked');
      return;
    }
    let alive = true;
    setMode('loading');
    fetchOfficeTasks(officeId)
      .then((r) => {
        if (!alive) return;
        apply({ type: 'harness-runtime', officeId, runtime: r.runtime });
        for (const task of r.tasks) apply({ type: 'task', officeId, task });
        setMode('harness');
      })
      .catch(() => alive && setMode('legacy'));
    return () => {
      alive = false;
    };
  }, [officeId, hasRuntime, locked, apply]);

  // 대시보드 "작업 그래프에서 보기": 목록을 받은 뒤 그 Task를 연다
  useEffect(() => {
    if (mode !== 'harness' || !taskFocus || taskFocus.officeId !== officeId) return;
    if (taskFocus.taskId) setSelectedId(taskFocus.taskId);
    if (taskFocus.gates) setGatesOpen(true);
    if (taskFocus.conflicts) setConflictsOpen(true);
    clearTaskFocus();
  }, [mode, taskFocus, officeId, clearTaskFocus]);

  const tasks = useMemo(() => (mode === 'harness' || mode === 'locked' ? allTasks.filter((t) => t.office === officeId) : allTasks.filter((t) => !t.office)), [allTasks, mode, officeId]);
  const selected = selectedId ? tasks.find((t) => t.id === selectedId) : undefined;

  const { nodes, edges } = useMemo(() => {
    const layout = layoutTasks(tasks);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const nodes: TaskNode[] = layout.nodes.map((p) => {
      const task = byId.get(p.id)!;
      const a = task.assignee ? agents[task.assignee] : undefined;
      const data: TaskNodeData = { task, selected: task.id === selectedId };
      if (task.assignee || task.assigneeName) {
        data.assigneeName = task.assigneeName ?? a?.name ?? task.assignee;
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

  const send = async () => {
    const text = goal.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      if (mode === 'harness' && officeId) {
        const r = await postOfficeGoal(officeId, text);
        setToast({ text: `하네스(${r.planner})가 작업 ${r.tasks.length}개를 대기열에 넣었습니다`, kind: 'ok' });
        setGoal('');
        return;
      }
      const res = await guardedFetch('/api/goals', { method: 'POST', body: { goal: text } });
      if (res.status === 404) setToast({ text: '하네스가 아직 연결되지 않았습니다', kind: 'warn' });
      else if (!res.ok) setToast({ text: `보내지 못했습니다 (HTTP ${res.status})`, kind: 'err' });
      else {
        const json = (await res.json()) as { harness?: string; tasks?: unknown[] };
        setToast({ text: `하네스(${json.harness ?? '?'})가 작업 ${json.tasks?.length ?? 0}개로 나눴습니다`, kind: 'ok' });
        setGoal('');
      }
    } catch (e) {
      setToast({ text: e instanceof ApiError ? `보내지 못했습니다: ${e.message}` : '서버에 연결할 수 없습니다', kind: 'err' });
    } finally {
      setSending(false);
    }
  };

  const clearAll = async () => {
    try {
      const res = await guardedFetch('/api/tasks', { method: 'DELETE' });
      setToast(res.ok ? { text: '작업을 모두 지웠습니다', kind: 'ok' } : { text: `지우지 못했습니다 (HTTP ${res.status})`, kind: 'err' });
    } catch {
      setToast({ text: '서버에 연결할 수 없습니다', kind: 'err' });
    }
  };

  const togglePause = async () => {
    if (!officeId || !runtime) return;
    try {
      const r = await setHarnessPaused(officeId, runtime.state === 'running');
      apply({ type: 'harness-runtime', officeId, runtime: r });
    } catch (e) {
      setToast({ text: `바꾸지 못했습니다: ${(e as Error).message}`, kind: 'err' });
    }
  };

  const paused = runtime?.state === 'paused';
  return (
    <section className="view view-graph">
      <BackBar title="작업 그래프">
        <form
          className="goal"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <input
            className="input"
            placeholder={mode === 'harness' ? '목표 입력 → 이 오피스 하네스 대기열로' : '목표 입력 → 하네스에 보내기'}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
          <button className="btn" type="submit" disabled={!goal.trim() || sending || mode === 'loading' || mode === 'locked'}>
            {sending ? '보내는 중…' : '보내기'}
          </button>
        </form>
        {mode === 'locked' && runtime ? (
          <span className="rt-state locked" title={`접두사 ${runtime.prefix}`}>
            다른 서버가 실행 중 · {runtime.prefix}-*
          </span>
        ) : mode === 'harness' && runtime ? (
          <>
            <span className={`rt-state ${runtime.state}`} title={`접두사 ${runtime.prefix} · 계획 ${runtime.planner}`}>
              {paused ? '일시정지' : '실행 중'} · {runtime.prefix}-*
            </span>
            {runtime.budget && <BudgetMeter budget={runtime.budget} />}
            <LimitChips limits={runtime.limits ?? []} now={now} />
            <button className="btn ghost" type="button" onClick={() => setRolesOpen(true)} title="역할 목록·추가·편집, pane 띄우기, /oma-agent 스킬">
              역할
            </button>
            {runtime.worktrees && (
              <button
                className={`btn ${runtime.gatesPending ? 'gate-btn pending' : 'ghost'}`}
                type="button"
                onClick={() => setGatesOpen(true)}
                title="oma/integration → main 머지, push, PR 승인"
              >
                게이트{runtime.gatesPending ? ` ${runtime.gatesPending}` : ''}
              </button>
            )}
            <button
              className={`btn ${openConflicts ? 'gate-btn conflict' : 'ghost'}`}
              type="button"
              onClick={() => setConflictsOpen(true)}
              title="다른 하네스와의 충돌 (해결 필요 + 자동 처리 기록)"
            >
              충돌{openConflicts ? ` ${openConflicts}` : ''}
            </button>
            <button className="btn ghost" type="button" onClick={() => void togglePause()}>
              {paused ? '재개' : '일시정지'}
            </button>
          </>
        ) : (
          <button className="btn ghost" type="button" onClick={() => setConfirmClear(true)} disabled={tasks.length === 0}>
            모두 지우기
          </button>
        )}
      </BackBar>
      {mode === 'harness' && runtime?.herdrMissing && <div className="rt-warn">herdr를 찾을 수 없어 지시를 보낼 수 없습니다. Task는 대기열에 남습니다.</div>}
      {mode === 'harness' && runtime?.roleErrors?.length ? (
        <div className="rt-warn" role="alert">
          역할 설정 오류 {runtime.roleErrors.length}개 — 고칠 때까지 새 배정을 멈춥니다: {runtime.roleErrors.join(' · ')}
        </div>
      ) : null}
      {mode === 'locked' && runtime?.lockedBy && (
        <div className="rt-warn" role="status">
          다른 Oh-my-Agents 서버(pid {runtime.lockedBy.pid}, {runtime.lockedBy.host})가 이 오피스 하네스를 실행 중입니다. 이 서버는 지시를 보내지 않으며, 그 서버를 끄면 이어서 맡습니다.
        </div>
      )}

      <div className="graph-wrap">
        <div className="graph-area">
          {tasks.length === 0 ? (
            <div className="empty">
              <h2>아직 작업이 없습니다</h2>
              {mode === 'locked' ? (
                <p>이 오피스의 Task는 하네스를 실행 중인 다른 서버 화면에서 볼 수 있습니다.</p>
              ) : mode === 'harness' ? (
                <p>목표를 입력하면 하네스가 Task로 나눠 역할 담당(herdr {runtime?.prefix}-&lt;역할&gt;)에게 보냅니다.</p>
              ) : (
                <>
                  <p>하네스가 일을 나누면 여기에 작업 그래프가 그려집니다.</p>
                  <p>
                    외부 하네스는 <code>PUT /api/tasks</code>로 작업을 보고할 수 있습니다.
                  </p>
                </>
              )}
            </div>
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
        {mode === 'harness' && officeId && selected && (
          <TaskSide
            officeId={officeId}
            task={selected}
            tasks={tasks}
            onClose={() => setSelectedId(null)}
            onFiles={() => setFilesFor(selected.id)}
            onToast={(text, kind) => setToast({ text, kind })}
          />
        )}
      </div>

      {rolesOpen && officeId && <RolesPanel officeId={officeId} onClose={() => setRolesOpen(false)} onToast={(text, kind) => setToast({ text, kind })} />}
      {conflictsOpen && officeId && <ConflictsPanel officeId={officeId} onClose={() => setConflictsOpen(false)} onToast={(text, kind) => setToast({ text, kind })} />}
      {gatesOpen && officeId && <GatesPanel officeId={officeId} onClose={() => setGatesOpen(false)} onToast={(text, kind) => setToast({ text, kind })} />}
      {filesFor && officeId && <TaskFilesModal officeId={officeId} taskId={filesFor} onClose={() => setFilesFor(null)} />}
      {confirmClear && (
        <ConfirmModal title="작업 모두 지우기" confirmLabel="모두 지우기" onClose={() => setConfirmClear(false)} onConfirm={() => void clearAll()}>
          작업 그래프의 작업 {tasks.length}개를 모두 지웁니다. 되돌릴 수 없습니다.
        </ConfirmModal>
      )}
      {toast && <div className={`toast ${toast.kind}`}>{toast.text}</div>}
    </section>
  );
}
