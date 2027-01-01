import { roleWord } from '../agentRole.ts';
import { useMemo } from 'react';
import { noTestCommand, ranTests, type AgentState, type Gate, type InboxItem, type Task } from '@oma/shared';
import { StarIcon } from '../components/StarIcon.tsx';
import { StatusDot, type GlyphName, type Tone } from '../components/ui.tsx';
import { useLastHerdrCheck } from '../components/HerdrStatus.tsx';
import { BOARD_COLUMNS, buildBoard, columnCount, goalTaskId, taskTimeline, testGateFailed, type BoardColumn } from './taskBoard.ts';
import { attentionLabel, failedStepWord, PHASE_LABEL } from './TaskSide.tsx';
import { GATE_QUESTION } from './GatesPanel.tsx';
import { labels, msgText, t } from '../i18n/index.ts';
import { useStore } from '../store.ts';
import { Ticks } from './dashboard/Ticks.tsx';
import { taskProgress } from './taskGoal.ts';
import { breakable } from '../components/breakable.tsx';
import { taskWorkerName } from '../taskWorker.ts';

const COLUMN_TONE: Record<BoardColumn, Tone> = { todo: 'rest', doing: 'work', approval: 'wait', done: 'done' };
const COLUMN_LABEL: Record<BoardColumn, string> = labels({ todo: 'tb.todo', doing: 'tb.doing', approval: 'tb.approval', done: 'tb.done' });
const COLUMN_GLYPH: Record<BoardColumn, GlyphName> = { todo: 'dot', doing: 'work', approval: 'wait', done: 'done' };

/** 게이트 카드 한 줄: 테스트·리뷰 결과 */
function gateLine(g: Gate): string | undefined {
  const d = g.detail;
  if (!d) return undefined;
  const parts: string[] = [];
  // qa-29 N6: only tests that ran a command count as passed
  const ran = ranTests(d.tests);
  if (ran.length) parts.push(ran.every((x) => x.ok) ? t('tb.testsPassed') : t('tb.testsFailed'));
  else if (noTestCommand(d.tests)) parts.push(t('tb.noTestCmd'));
  if (d.reviews.length) parts.push(d.reviews.every((r) => r.blocking === 0) ? t('tb.reviewPassed') : t('tb.reviewBlocked'));
  if (d.files.length) parts.push(t('tb.files', { n: d.files.length }));
  return parts.length ? parts.join(' · ') : undefined;
}

/** 실패 줄: 검사·리뷰·합치기에서 실패했으면 그 단계 이름, 아니면 알림 이름 */
function failedLine(task: Task, herdr: ReturnType<typeof useLastHerdrCheck>): string {
  // dev2-57 (qa-39 B1): the test command couldn't run — say that, not "검사(테스트) 실패"
  if (task.reasonMsg?.code === 'task.testCantRun' || task.reasonMsg?.code === 'task.testCantRunCmd') return t('tb.testCantRun');
  const step = taskTimeline(task).find((s) => s.state === 'failed');
  if (step && (step.byUser || step.outside || (step.id !== 'work' && step.id !== 'assigned'))) return failedStepWord(step);
  return task.attention ? attentionLabel(task.attention, herdr, task.reasonMsg?.code) : t('tb.failed');
}

type Who = Pick<AgentState, 'id' | 'source' | 'name' | 'status'>;
// dev-91: the worker's name comes from taskWorkerName (the live agent first), as on every other view

function Assignee({ task, agents }: { task: Task; agents: Record<string, AgentState> }) {
  const a = task.assignee ? agents[task.assignee] : undefined;
  const name = taskWorkerName(task, agents) ?? task.role;
  if (!name) return null;
  const star: Who | undefined = task.assignee ? { id: task.assignee, source: a?.source ?? 'webhook', name, status: a?.status ?? 'offline' } : undefined;
  return (
    <span className="tb-who">
      {star ? <StarIcon agent={star} size={14} /> : <span aria-hidden>☆</span>}
      {name}
      {/* dev3-47: the role next to the agent ("oma-dev · backend") */}
      {roleWord(name, task.role) && <span className="role-of"> · {task.role}</span>}
    </span>
  );
}

function TaskCard({ task, tasks, agents, onOpen }: { task: Task; tasks: readonly Task[]; agents: Record<string, AgentState>; onOpen?: (id: string) => void }) {
  const herdr = useLastHerdrCheck();
  // universe mode: running cards show their stage progress as ticks (brief-27 §3-9)
  const ticks = useStore((s) => !s.classicView) && task.status === 'running';
  // 선택적 한 줄: 기다리는 선행 작업 / 하는 일 / 단계
  const waitingOn = task.status === 'pending' || task.status === 'queued' ? task.deps.map((d) => tasks.find((x) => x.id === d)).filter((x): x is Task => !!x && x.status !== 'done') : [];
  const line =
    waitingOn.length > 0
      ? t('tb.after', { names: waitingOn.map((x) => taskWorkerName(x, agents) ?? x.title).join(', ') })
      : task.status === 'running'
        ? (task.detail ?? (task.phase ? PHASE_LABEL[task.phase] : undefined))
        : task.status === 'done' && task.test?.ok && task.test.command
          ? t('tb.testsPassed')
          : task.status === 'skipped'
            ? t('ts.skipped')
            : task.detail;
  const failed = task.status === 'failed';
  const body = (
    <>
      <span className="tb-title">{task.title}</span>
      <Assignee task={task} agents={agents} />
      {failed ? (
        <>
          <span className="tb-fail" title={msgText(task.reasonMsg, task.reason)}>
            <StatusDot tone="err" /> {failedLine(task, herdr)}
          </span>
          {/* qa-39 A1: what to do next, on the card itself (the task panel has the buttons) */}
          {testGateFailed(task) && <span className="tb-line">{t('tb.failedNext')}</span>}
        </>
      ) : task.attention && task.status !== 'done' ? (
        <span className="tb-line warn-text">{attentionLabel(task.attention, herdr, task.reasonMsg?.code)}</span>
      ) : (
        line && <span className="tb-line">{line}</span>
      )}
      {ticks && <Ticks n={40} ratio={taskProgress(task)} height={10} radius={1} color="var(--st-work)" className="tb-ticks" />}
    </>
  );
  return onOpen ? (
    <button type="button" className={`tb-card ${task.status}`} onClick={() => onOpen(task.id)} title={task.title}>
      {body}
    </button>
  ) : (
    <div className={`tb-card ${task.status}`}>{body}</div>
  );
}

const NO_ITEMS: readonly InboxItem[] = [];

/**
 * 작업 보드 (brief-10 §3-6): 할 일 · 진행 중 · 내 승인 필요 · 끝남.
 * 승인 대기 게이트는 "내 승인 필요" 열 맨 위 — 승인은 항상 확인 창(병합) 또는 승인 화면(push·PR 미리보기)을 거친다.
 */
export function TaskBoard({
  tasks,
  gates,
  inbox = NO_ITEMS,
  agents,
  onOpen,
  onApprove,
  onReview,
}: {
  tasks: readonly Task[];
  gates: readonly Gate[];
  /** this project's server inbox items (laptop): escalated goals get a card, "approval" counts like the inbox (qa-29 N2) */
  inbox?: readonly InboxItem[];
  agents: Record<string, AgentState>;
  onOpen?: (taskId: string) => void;
  onApprove: (g: Gate) => void;
  onReview: (g: Gate) => void;
}) {
  const board = useMemo(() => buildBoard(tasks, gates, inbox), [tasks, gates, inbox]);
  return (
    <div className="tb" role="list" aria-label={t('tb.label')}>
      {BOARD_COLUMNS.map((col) => (
        <section key={col} className={`tb-col tb-${col}`} role="listitem" aria-label={`${COLUMN_LABEL[col]}, ${t('tb.colCount', { n: columnCount(board, col, inbox) })}`}>
          <h2 className="tb-head">
            <StatusDot tone={COLUMN_TONE[col]} glyph={COLUMN_GLYPH[col]} />
            {COLUMN_LABEL[col]}
            <span className="tb-count">{t('tb.colCount', { n: columnCount(board, col, inbox) })}</span>
          </h2>
          <div className="tb-list">
            {col === 'approval' &&
              board.gates.map((g) => (
                <div key={g.id} className="tb-card gate" data-tip={g.kind === 'merge-main' ? 'merge' : undefined}>
                  <span className="tb-title">{GATE_QUESTION[g.kind]}</span>
                  <span className="tb-who">
                    <span aria-hidden>♛</span>
                    {g.detail ? breakable(`${g.detail.from} → ${g.detail.to}`) : msgText(g.summaryMsg, g.summary)}
                  </span>
                  {gateLine(g) && <span className="tb-line">{gateLine(g)}</span>}
                  <div className="tb-btns">
                    <button type="button" className="btn sm primary" onClick={() => onApprove(g)}>
                      {t('tb.approve')}
                    </button>
                    <button type="button" className="btn sm" onClick={() => onReview(g)}>
                      {t('tb.review')}
                    </button>
                  </div>
                </div>
              ))}
            {col === 'approval' &&
              board.goals.map((g) => {
                const open = goalTaskId(tasks, g.goalId);
                return (
                  <div key={g.id} className="tb-card goal failed" data-kind={g.kind}>
                    <span className="tb-title">{msgText(g.what)}</span>
                    {g.why && (
                      <span className="tb-fail">
                        <StatusDot tone="err" /> {msgText(g.why)}
                      </span>
                    )}
                    {open && onOpen && (
                      <div className="tb-btns">
                        <button type="button" className="btn sm" onClick={() => onOpen(open)}>
                          {t('tb.review')}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            {board.columns[col].map((task) => (
              <TaskCard key={task.id} task={task} tasks={tasks} agents={agents} {...(onOpen ? { onOpen } : {})} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
