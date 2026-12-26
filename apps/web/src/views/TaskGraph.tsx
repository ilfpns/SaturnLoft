import { useEffect, useMemo, useState } from 'react';
import { Background, Controls, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { Task, TaskStatus } from '@oma/shared';
import { useStore } from '../store.ts';
import { BackBar } from '../components/BackBar.tsx';
import { cssColor, lookFor } from '../office/palette.ts';
import { layoutTasks } from './taskLayout.ts';

const TASK_COLORS: Record<TaskStatus, number> = {
  pending: 0x8d8a83,
  running: 0x5b8def,
  done: 0x6fd08c,
  failed: 0xe0533f,
};

type TaskNodeData = { task: Task; assigneeName?: string; assigneeColor?: string };
type TaskNode = Node<TaskNodeData, 'task'>;

function TaskNodeView({ data }: NodeProps<TaskNode>) {
  const { task, assigneeName, assigneeColor } = data;
  return (
    <div className={`task-node ${task.status}`}>
      <Handle type="target" position={Position.Left} />
      <div className="task-title" title={task.title}>
        {task.title}
      </div>
      <div className="task-meta">
        <span className="badge" style={{ background: cssColor(TASK_COLORS[task.status]) }}>
          {task.status}
        </span>
        {assigneeName && (
          <span className="assignee" title={task.assignee}>
            <span className="dot" style={{ background: assigneeColor }} />
            {assigneeName}
          </span>
        )}
      </div>
      {task.detail && <div className="task-detail">{task.detail}</div>}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { task: TaskNodeView };

type Toast = { text: string; kind: 'ok' | 'warn' | 'err' };

export function TaskGraph() {
  const tasks = useStore((s) => s.tasks);
  const agents = useStore((s) => s.agents);
  const [goal, setGoal] = useState('');
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const { nodes, edges } = useMemo(() => {
    const layout = layoutTasks(tasks);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const nodes: TaskNode[] = layout.nodes.map((p) => {
      const task = byId.get(p.id)!;
      const a = task.assignee ? agents[task.assignee] : undefined;
      const data: TaskNodeData = { task };
      if (task.assignee) {
        data.assigneeName = a?.name ?? task.assignee;
        // 오피스 캐릭터 옷 색과 같은 해시 색
        data.assigneeColor = cssColor(lookFor(task.assignee, a?.source ?? 'webhook').shirt);
      }
      return { id: p.id, type: 'task', position: { x: p.x, y: p.y }, data };
    });
    const edges: Edge[] = layout.edges.map((e) => ({
      ...e,
      animated: byId.get(e.target)?.status === 'running',
    }));
    return { nodes, edges };
  }, [tasks, agents]);

  const send = async () => {
    const text = goal.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const res = await fetch('/api/goals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ goal: text }),
      });
      if (res.status === 404) setToast({ text: '하네스가 아직 연결되지 않았습니다', kind: 'warn' });
      else if (!res.ok) setToast({ text: `보내지 못했습니다 (HTTP ${res.status})`, kind: 'err' });
      else {
        const json = (await res.json()) as { harness?: string; tasks?: unknown[] };
        setToast({ text: `하네스(${json.harness ?? '?'})가 작업 ${json.tasks?.length ?? 0}개로 나눴습니다`, kind: 'ok' });
        setGoal('');
      }
    } catch {
      setToast({ text: '서버에 연결할 수 없습니다', kind: 'err' });
    } finally {
      setSending(false);
    }
  };

  const clearAll = async () => {
    try {
      const res = await fetch('/api/tasks', { method: 'DELETE' });
      setToast(res.ok ? { text: '작업을 모두 지웠습니다', kind: 'ok' } : { text: `지우지 못했습니다 (HTTP ${res.status})`, kind: 'err' });
    } catch {
      setToast({ text: '서버에 연결할 수 없습니다', kind: 'err' });
    }
  };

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
            placeholder="목표 입력 → 하네스에 보내기"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
          <button className="btn" type="submit" disabled={!goal.trim() || sending}>
            {sending ? '보내는 중…' : '보내기'}
          </button>
        </form>
        <button className="btn ghost" type="button" onClick={() => void clearAll()} disabled={tasks.length === 0}>
          모두 지우기
        </button>
      </BackBar>

      <div className="graph-area">
        {tasks.length === 0 ? (
          <div className="empty">
            <h2>아직 작업이 없습니다</h2>
            <p>하네스가 일을 나누면 여기에 작업 그래프가 그려집니다.</p>
            <p>
              외부 하네스는 <code>PUT /api/tasks</code>로 작업을 보고할 수 있습니다.
            </p>
          </div>
        ) : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            forceColorMode="dark"
            fitView
            nodesDraggable={false}
            nodesConnectable={false}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={20} />
            <Controls showInteractive={false} />
          </ReactFlow>
        )}
      </div>

      {toast && <div className={`toast ${toast.kind}`}>{toast.text}</div>}
    </section>
  );
}
