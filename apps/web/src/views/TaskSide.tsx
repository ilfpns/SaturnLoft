import { useEffect, useMemo, useRef, useState } from 'react';
import { REMOTE } from '../remote/mode.ts';
import { QuestionCard, useAgentWait } from '../universe/QuestionCard.tsx';
import { DeniedCard, isDenied } from '../universe/DeniedCard.tsx';
import { msg, type AgentSource, type HerdrCheck, type Task, type TaskAttention, type TaskFiles, type TaskPatch, type TaskPhase, type TaskStatus } from '@oma/shared';
import { decideProtected, fetchHarness, fetchProtectedDiff, fetchTaskFiles, patchOfficeTask, restartTaskBranch } from '../api.ts';
import { useStore } from '../store.ts';
import { useEscLayer } from '../escape.ts';
import { labels, msgText, t } from '../i18n/index.ts';
import { herdrAttentionKey, useLastHerdrCheck } from '../components/HerdrStatus.tsx';
import { Label, More, Notice, StatusDot, type GlyphName, type Tone } from '../components/ui.tsx';
import { StarIcon } from '../components/StarIcon.tsx';
import { usePresenceProps } from '../components/Presence.tsx';
import { useEnterPhase, useExitGhost, useSwapMotion } from '../presence.ts';
import { officeOf } from '../offices.ts';
import { relTime } from '../time.ts';
import { taskTimeline, testCantRun, type StepId, type StepState, type TimelineStep } from './taskBoard.ts';
import { focusTarget } from './autoStartModel.ts';
import { openPane } from './AutoStart.tsx';
import { RoleChangeReview } from './ChangeReview.tsx';
import { ResultSummary } from './ResultSummary.tsx';
import { TEAM_APPROVAL_CODE, showTeamChange } from './TeamReconnect.tsx';
import { taskWorkerName } from '../taskWorker.ts';

export const STATUS_LABEL: Record<TaskStatus, string> = labels({
  pending: 'ts.pending',
  queued: 'ts.queued',
  running: 'tb.running',
  done: 'ts.doneStatus',
  failed: 'ra.fail',
  skipped: 'ts.skipped',
});

export const ATTENTION_LABEL: Record<TaskAttention, string> = labels({
  'no-agent-for-role': 'ta.noAgent',
  'agent-busy': 'ta.busy',
  'agent-blocked': 'ta.blocked',
  'dispatch-failed': 'ta.dispatchFailed',
  'no-result-file': 'ta.noResult',
  'herdr-missing': 'ta.herdrMissing',
  stalled: 'ta.stalled',
  'approval-waiting': 'tb.approval',
  'needs-human': 'ta.needsHuman',
  'budget-stop': 'ta.budgetStop',
  'rate-limited': 'ta.rateLimited',
  'merge-conflict': 'ta.mergeConflict',
  'gate-failed': 'ta.gateFailed',
  'role-error': 'ta.roleError',
  'conflict-hold': 'ta.conflictHold',
  'runner-unavailable': 'ta.runnerUnavailable',
  'plan-invalid': 'ta.planInvalid',
  'specialist-needed': 'ta.specialistNeeded',
  'awaiting-approval': 'ta.awaitingApproval',
  'goal-escalated': 'ta.goalEscalated',
  'contract-review': 'ta.contractReview',
  'role-changed': 'ta.roleChanged',
  'protected-review': 'ta.protectedReview',
  'team-approval': 'ta.teamApproval',
});

/** Attention chip text; 'herdr-missing' follows the shared herdr check (installed → "waiting for herdr", N-7) */
export function attentionLabel(a: TaskAttention, herdr: HerdrCheck | undefined, reasonCode?: string): string {
  if (a === 'herdr-missing') return t(herdrAttentionKey(herdr));
  // a login / first-run screen in the agent's terminal is not an approval (qa-24 C1): the same words as the start bar
  if (a === 'agent-blocked' && reasonCode === 'auto.needsTerminal') return t('ta.needsTerminal');
  // dev3-52 (qa-31 #8): auto-start waits for the team change to be approved (D78), not for a missing agent
  if (a === 'no-agent-for-role' && reasonCode === TEAM_APPROVAL_CODE) return t('ta.needsTeamApproval');
  return ATTENTION_LABEL[a];
}

/** 담당 카드의 출처 표시 이름 (fix-2 P2-1) */
const SOURCE_NAME: Partial<Record<AgentSource, string>> = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI', ollama: 'Ollama', api: 'API', webhook: 'Webhook', mcp: 'MCP' };

export const PHASE_LABEL: Record<TaskPhase, string> = labels({ work: 'tp.work', test: 'hx.test', review: 'tp.review', merge: 'tp.merge' });

const STEP_LABEL: Record<StepId, string> = labels({ assigned: 'tb.stAssigned', work: 'tb.stWork', test: 'tb.stTest', review: 'tb.stReview', merge: 'tb.stMerge' });
export const STEP_FAILED: Record<StepId, string> = labels({ assigned: 'tb.stAssignedFail', work: 'tb.stWorkFail', test: 'tb.stTestFail', review: 'tb.stReviewFail', merge: 'tb.stMergeFail' });
/** a failed step's word: "Rejected by you" (P2), "Stopped: files outside its area" (owns, qa-28 N4), "Couldn't run the tests" (qa-40 m2), else "<step> failed" */
export function failedStepWord(st: Pick<TimelineStep, 'id' | 'byUser' | 'outside' | 'cantRun'>): string {
  return st.byUser ? t('tb.stRejectedByMe') : st.outside ? t('tb.stOutsideArea') : st.cantRun ? t('tb.testCantRun') : STEP_FAILED[st.id];
}
const STEP_STATE: Record<StepState, string> = labels({ done: 'tb.stateDone', failed: 'tb.stateFailed', current: 'tb.stateCurrent', todo: 'tb.stateTodo', skipped: 'tb.stateSkipped' });
const STEP_TONE: Record<StepState, Tone> = { done: 'done', failed: 'err', current: 'work', todo: 'rest', skipped: 'rest' };
const STEP_GLYPH: Record<StepState, GlyphName> = { done: 'done', failed: 'err', current: 'work', todo: 'dot', skipped: 'dot' };
const hhmm = (ts: number) => {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** 진행 단계 타임라인 (brief-10 §3-7): 맡김 → 작업 완료 → 검사 → 리뷰 → 합치기 */
export function TaskTimeline({ task }: { task: Task }) {
  // dev3-47: the review step names the reviewer's role (the review Task's role)
  const reviewId = task.reviewTask ?? task.review?.taskId;
  const reviewerRole = useStore((s) => (reviewId ? s.tasks.find((x) => x.id === reviewId)?.role : undefined));
  return (
    <ol className="tl-steps">
      {taskTimeline(task).map((st) => (
        <li key={st.id} className={`tl-step ${st.state}`} aria-current={st.state === 'current' ? 'step' : undefined}>
          <StatusDot tone={STEP_TONE[st.state]} glyph={STEP_GLYPH[st.state]} />
          <span className="tl-step-name">
            {st.state === 'failed' ? failedStepWord(st) : st.state === 'skipped' ? t('tb.stMergeNone') : st.state === 'current' && st.id === 'work' ? t('tb.stWorking') : STEP_LABEL[st.id]}
            {st.id === 'review' && reviewerRole && <span className="role-of"> · {reviewerRole}</span>}
            <span className="sr-only"> · {STEP_STATE[st.state]}</span>
          </span>
          {st.ts !== undefined && <span className="tl-step-ts">{hhmm(st.ts)}</span>}
        </li>
      ))}
    </ol>
  );
}

/** 사람이 봐야 하는 알림 (노드·패널에서 강조) */
export const LOUD_ATTENTIONS: ReadonlySet<TaskAttention> = new Set(['stalled', 'approval-waiting', 'needs-human', 'budget-stop', 'rate-limited', 'merge-conflict', 'gate-failed', 'role-error']);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 담당 고정 후보: `<접두사>-<역할>` + 지금 보이는 `<접두사>-<역할>-<n>` herdr 에이전트 */
export function pinOptions(prefix: string | undefined, role: string | undefined, names: readonly string[]): string[] {
  if (!prefix || !role) return [];
  const re = new RegExp(`^${escapeRe(prefix)}-${escapeRe(role)}(?:-\\d+)?$`);
  return [...new Set([`${prefix}-${role}`, ...names.filter((n) => re.test(n))])].sort((a, b) => a.length - b.length || a.localeCompare(b));
}

type Form = { title: string; goal: string; scope: string; doneCriteria: string; feature: string; role: string; pin: string; deps: string[] };

const formOf = (t: Task): Form => ({
  title: t.title,
  goal: t.goal ?? '',
  scope: t.scope ?? '',
  doneCriteria: t.doneCriteria ?? '',
  feature: t.feature ?? '',
  role: t.role ?? '',
  pin: t.pin ?? '',
  deps: t.deps,
});

/** 바뀐 필드만 */
function diff(t: Task, f: Form): TaskPatch {
  const p: TaskPatch = {};
  const o = formOf(t);
  for (const k of ['title', 'goal', 'scope', 'doneCriteria', 'feature'] as const) if (f[k] !== o[k]) p[k] = f[k];
  if (f.role && f.role !== o.role) p.role = f.role;
  if (f.pin !== o.pin) p.assigneeName = f.pin || null;
  if (f.deps.join('\n') !== o.deps.join('\n')) p.deps = f.deps;
  return p;
}

/**
 * 보류 Task의 최소 동작 (sec-25 / D101, 전체 카드는 다음 UI 작업):
 * - role-changed: 앱 밖에서 바뀐 역할 파일 [받아들이기] [되돌리기]
 * - protected-review: package.json 변경 [차이 보기] [merge] [거절]
 */
function HoldActions({ officeId, task, onToast }: { officeId: string; task: Task; onToast: (text: string, kind: 'ok' | 'warn' | 'err') => void }) {
  const apply = useStore((s) => s.apply);
  const [busy, setBusy] = useState(false);
  const [diffText, setDiffText] = useState<string | undefined>();
  useEffect(() => setDiffText(undefined), [task.id]);
  const run = async (fn: () => Promise<void>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) onToast(ok, 'ok');
    } catch (e) {
      onToast(t('ts.holdFailed', { error: (e as Error).message }), 'err');
    } finally {
      setBusy(false);
    }
  };
  // qa-26 M2/N6: the role file's diff first; restoring is the recommended choice, using the change asks once more
  if (task.attention === 'role-changed' && task.role) return <RoleChangeReview officeId={officeId} role={task.role} onToast={onToast} />;
  // D106: 보호 파일 되돌리기 실패 → 브랜치를 integration에서 새로 + 대기열
  if (task.revertFailed)
    return (
      <div className="ts-btns">
        <button
          className="btn primary ez-grow"
          type="button"
          disabled={busy}
          title={t('ts.restartBranchTip')}
          onClick={() => void run(async () => apply({ type: 'task', officeId, task: await restartTaskBranch(officeId, task.id) }), t('ts.restartBranchDone'))}
        >
          {t('ts.restartBranch')}
        </button>
      </div>
    );
  if (task.attention !== 'protected-review') return null;
  const decide = (approve: boolean) =>
    run(
      async () => apply({ type: 'task', officeId, task: await decideProtected(officeId, task.id, approve) }),
      approve ? t('ts.protectedMerged') : t('ts.protectedRejected'),
    );
  return (
    <>
      <div className="ts-btns">
        <button
          className="btn"
          type="button"
          disabled={busy}
          aria-expanded={diffText !== undefined}
          onClick={() => (diffText !== undefined ? setDiffText(undefined) : void run(async () => setDiffText((await fetchProtectedDiff(officeId, task.id)).diff)))}
        >
          {t('ts.protectedDiff')}
        </button>
        <button className="btn primary ez-grow" type="button" disabled={busy} onClick={() => void decide(true)}>
          {t('ts.protectedMerge')}
        </button>
        <button className="btn" type="button" disabled={busy} onClick={() => void decide(false)}>
          {t('ts.protectedReject')}
        </button>
      </div>
      {diffText !== undefined && <pre className="modal-pre">{diffText || t('ts.protectedNoDiff')}</pre>}
    </>
  );
}

/** 작업 그래프 오른쪽: Task 상세 + 편집 (실행 중이면 읽기만) */
export function TaskSide({
  officeId,
  task,
  tasks,
  onClose,
  onFiles,
  onToast,
}: {
  officeId: string;
  task: Task;
  tasks: Task[];
  onClose: () => void;
  /** 지시·결과 파일 보기 (focus = 'detail': 자세히 파일로 바로) */
  onFiles: (focus?: 'detail') => void;
  onToast: (text: string, kind: 'ok' | 'warn' | 'err') => void;
}) {
  const apply = useStore((s) => s.apply);
  const enterOffice = useStore((s) => s.enterOffice);
  const select = useStore((s) => s.select);
  const herdr = useLastHerdrCheck();
  const prefix = useStore((s) => s.runtimes[officeId]?.prefix);
  const agents = useStore((s) => s.agents);
  // 지금 보이는 herdr 이름 (meta.displayName) + 이 오피스 Task들이 썼던 담당
  const herdrNames = useMemo(() => {
    const out: string[] = [];
    for (const a of Object.values(agents)) if (a.status !== 'offline' && typeof a.meta?.displayName === 'string') out.push(a.meta.displayName);
    for (const t of tasks) if (t.assigneeName) out.push(t.assigneeName);
    return out;
  }, [agents, tasks]);
  const [form, setForm] = useState<Form>(() => formOf(task));
  const [roles, setRoles] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const running = task.status === 'running';
  // 끝난 Task는 편집하지 않는다 (서버도 409) — "다시 시도"로 대기열에 넣은 뒤 고친다
  const finished = task.status === 'done' || task.status === 'skipped';

  // Esc는 서랍만 닫는다 (그래프는 그대로). 입력칸에서는 먼저 입력칸만 벗어난다
  // 열고 닫기 (brief-12): 닫는 동안은 Esc 겹에서 빠진다. 다른 Task를 고르면 서랍은 그대로, 내용만 바뀐다
  const motion = usePresenceProps();
  const closing = motion['data-state'] === 'closing';
  const box = useRef<HTMLElement>(null);
  const enter = useEnterPhase(closing);
  useSwapMotion(box, task.id, { children: true });
  useEscLayer(onClose, { blurInputsFirst: true, active: !closing });
  // 다른 Task를 고르거나 서버에서 바뀌면 폼을 다시 채운다
  useEffect(() => setForm(formOf(task)), [task]);
  useEffect(() => {
    let alive = true;
    fetchHarness(officeId)
      .then((s) => alive && setRoles(s.roles.flatMap((r) => (r.role ? [r.role.name] : []))))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [officeId]);

  const save = async (extra: TaskPatch = {}) => {
    const patch = { ...diff(task, form), ...extra };
    if (Object.keys(patch).length === 0) return;
    setBusy(true);
    try {
      const next = await patchOfficeTask(officeId, task.id, patch);
      apply({ type: 'task', officeId, task: next });
      onToast(
        extra.status === 'skipped' ? t('ts.skippedToast') : extra.otherAgent ? t('ts.otherToast') : extra.status === 'queued' ? t('ts.retryToast') : t('ts.savedToast'),
        'ok',
      );
    } catch (e) {
      onToast(t('ts.saveFailed', { error: (e as Error).message }), 'err');
    } finally {
      setBusy(false);
    }
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const dirty = Object.keys(diff(task, form)).length > 0;
  const others = tasks.filter((t) => t.id !== task.id);

  const assignee = task.assignee ? agents[task.assignee] : undefined;
  // dev-91: the live agent's name first, the stored one only when it has gone
  const assigneeName = taskWorkerName(task, agents);
  const showAssignee = () => {
    if (!assignee) return;
    enterOffice(officeOf(assignee).id);
    select(assignee.id);
  };
  const reason = task.reason ? msgText(task.reasonMsg, task.reason) : undefined;
  // 승인·질문·폴더 신뢰 대기 → herdr에서 그 pane으로 (D16, D49)
  const paneAgent = focusTarget(task);
  const failed = task.status === 'failed';
  // dev2-48: the question on that pane, read and answerable here
  const wait = useAgentWait(officeId, task.status === 'running' && (task.attention === 'agent-blocked' || task.attention === 'approval-waiting') ? task.assigneeName : undefined);
  // 검사·리뷰·합치기에서 실패했으면 그 단계 이름 (알림 이름보다 쉽다)
  const failedStep = failed ? taskTimeline(task).find((st) => st.state === 'failed') : undefined;
  const failedStepLabel = failedStep && (failedStep.byUser || failedStep.outside || (failedStep.id !== 'work' && failedStep.id !== 'assigned')) ? failedStepWord(failedStep) : undefined;
  // qa-40 m2: a test that never ran is titled so; the advice under it is whole (the notice wraps)
  const cantRun = testCantRun(task);
  const cantRunWhy = cantRun && task.reasonMsg ? msgText(msg(task.reasonMsg.code === 'task.testCantRun' ? 'task.testCantRunWhy' : 'task.testCantRunCmdWhy', task.reasonMsg.params)) : undefined;
  const when = task.endedAt ?? task.startedAt;
  const noticeSub = [task.test && !task.test.ok && task.test.command ? task.test.command : undefined, when !== undefined ? relTime(when, Date.now()) : undefined].filter(Boolean).join(' · ');

  return (
    <aside ref={box} className="task-side" aria-label={t('ts.label')} {...motion} data-enter={enter} inert={closing}>
      <header className="task-side-head">
        <div>
          <div className="ez-dim small">{t('tab.graph')}</div>
          <h3 title={task.title}>{task.title}</h3>
        </div>
        <button className="close" onClick={onClose} aria-label={t('common.close')} title={t('common.close')}>
          ×
        </button>
      </header>

      {failed ? (
        <Notice
          tone="err"
          className="notice-wrap"
          title={
            isDenied(task) ? (
              // dev2-53 (qa-36): a task the user said no to isn't a failure
              <b>{t('dn.header')}</b>
            ) : cantRun ? (
              <b>{t('tb.testCantRun')}</b>
            ) : (
              <>
                <b>{t('tb.failedTitle')}</b>
                {failedStepLabel ? ` · ${failedStepLabel}` : task.attention ? ` · ${attentionLabel(task.attention, herdr, task.reasonMsg?.code)}` : reason ? ` · ${reason}` : ''}
              </>
            )
          }
          sub={isDenied(task) ? reason : cantRunWhy ? `${cantRunWhy}${noticeSub ? ` · ${noticeSub}` : ''}` : (task.attention || failedStepLabel) && reason ? `${reason}${noticeSub ? ` · ${noticeSub}` : ''}` : noticeSub}
        />
      ) : task.attention ? (
        <Notice
          tone={LOUD_ATTENTIONS.has(task.attention) ? 'wait' : 'rest'}
          title={attentionLabel(task.attention, herdr, task.reasonMsg?.code)}
          sub={reason}
          action={
            task.reasonMsg?.code === TEAM_APPROVAL_CODE ? (
              <button className="btn sm" type="button" onClick={() => showTeamChange(officeId)}>
                {t('ts.reviewTeamChange')}
              </button>
            ) : paneAgent ? (
              <button className="btn sm term-act" type="button" onClick={() => void openPane(officeId, paneAgent, onToast)}>
                {t('auto.openPane')}
              </button>
            ) : undefined
          }
        />
      ) : null}

      {/* 결과 요약은 맨 위에, 펼치지 않아도 보이게 (qa-24 N1). 고치기 양식은 아래 "자세히" 안에 접혀 있다 */}
      {task.summary && (
        <div className="ez-card ts-summary">
          <Label>{t('ts.summary')}</Label>
          <ResultSummary text={task.summary} {...(task.resultPath ? { onDetail: () => onFiles('detail') } : {})} />
        </div>
      )}
      {isDenied(task) && !REMOTE && (
        <div className="ez-card ts-question">
          <DeniedCard officeId={officeId} taskId={task.id} command={task.deniedCommand ?? ''} onDone={(what) => onToast(what === 'skip' ? t('ts.skippedToast') : t('dn.sent'), 'ok')} />
        </div>
      )}
      {wait && !REMOTE && (
        <div className="ez-card ts-question">
          <Label>{t('ez.asking')}</Label>
          <QuestionCard officeId={officeId} wait={wait} compact />
        </div>
      )}
      {(task.attention === 'role-changed' || task.attention === 'protected-review' || task.revertFailed) && <HoldActions officeId={officeId} task={task} onToast={onToast} />}

      {(failed || assignee) && (
        <div className="ts-btns">
          {failed && (
            <button className="btn primary ez-grow" type="button" title={t('ts.retryTip')} disabled={busy} onClick={() => void save({ status: 'queued' })}>
              {t('common.retry')}
            </button>
          )}
          {/* qa-40 m1: dropping the task is a visible button here too ("작업 빼기", the same word as the chat and the inbox) */}
          {failed && !isDenied(task) && (
            <button className="btn ghost" type="button" title={t('ts.skipTip')} disabled={busy} onClick={() => void save({ status: 'skipped' })}>
              {t('ts.skip')}
            </button>
          )}
          {assignee && (
            <button className="btn" type="button" onClick={showAssignee}>
              {t('tb.showAssignee')}
            </button>
          )}
        </div>
      )}

      {assigneeName && (
        <div className="ez-card">
          <Label>{t('tb.assignee')}</Label>
          <div className="ez-row">
            <span className="ts-star">{task.assignee ? <StarIcon agent={{ id: task.assignee, source: assignee?.source ?? 'webhook', name: assigneeName, status: assignee?.status ?? 'offline' }} size={18} /> : '☆'}</span>
            <div>
              <b>{assigneeName}</b>
              {/* dev3-47: runner and the role it plays for this Task */}
              {(assignee || task.role) && <div className="ez-sub">{[assignee ? (SOURCE_NAME[assignee.source] ?? assignee.source) : undefined, task.role ? t('ts.roleIs', { role: task.role }) : undefined].filter(Boolean).join(' · ')}</div>}
            </div>
          </div>
        </div>
      )}

      <div className="ez-card">
        <Label>{t('tb.steps')}</Label>
        <TaskTimeline task={task} />
      </div>

      <More screen="task" title={t('tb.more')} end>
        <div className="mini-label">
          {task.id} · {STATUS_LABEL[task.status]}
          {task.status === 'running' && task.phase ? ` (${PHASE_LABEL[task.phase]})` : ''}
          {task.attempts ? ` · ${t('ts.attempts', { n: task.attempts })}` : ''}
          {task.failedOn?.length ? ` · ${t('ts.failures', { n: task.failedOn.length })}` : ''}
        </div>
        {task.screenTail && (
          <>
            <div className="mini-label">{t('ts.screen')}</div>
            <pre className="modal-pre screen-tail">{task.screenTail}</pre>
          </>
        )}
        {!task.attention && task.reason && <p className="task-side-note">{msgText(task.reasonMsg, task.reason)}</p>}
        {(task.branch || task.worktree) && (
          <dl className="task-side-git">
            {task.branch && (
              <>
                <dt>{t('ra.branch')}</dt>
                <dd className="mono-sm">{task.branch}</dd>
              </>
            )}
            {task.worktree && (
              <>
                <dt>worktree</dt>
                <dd className="mono-sm" title={task.worktree}>
                  {task.worktree}
                </dd>
              </>
            )}
            {task.mergedAs && (
              <>
                <dt>{t('ts.integration')}</dt>
                <dd className="mono-sm">{task.mergedAs.slice(0, 7)} → oma/integration</dd>
              </>
            )}
            {task.review && (
              <>
                <dt>{t('tp.review')}</dt>
                <dd>
                  {task.review.blocking === null ? t('ts.noVerdictLine') : task.review.blocking === 0 ? t('gate.noBlocking') : `Blocking ${task.review.blocking}`} ({task.review.taskId})
                </dd>
              </>
            )}
            {task.reviewOf && (
              <>
                <dt>{t('ts.reviewOf')}</dt>
                <dd className="mono-sm">{task.reviewOf}</dd>
              </>
            )}
          </dl>
        )}
        {task.conflictFiles?.length ? (
          <>
            <div className="mini-label">{t('ts.conflictFiles')}</div>
            <pre className="modal-pre">{task.conflictFiles.join('\n')}</pre>
          </>
        ) : null}
        {task.test && (
          <>
            <div className="mini-label">
              {t('hx.test')} {task.test.ok ? t('gate.pass') : task.test.timedOut ? t('ts.timedOut') : t('ts.failedExit', { code: task.test.code ?? '?' })}
            </div>
            <pre className={`modal-pre test-tail${task.test.ok ? '' : ' fail'}`}>
              {task.test.command ? `$ ${task.test.command}\n` : ''}
              {task.test.tail}
            </pre>
          </>
        )}
        {running && <p className="task-side-note">{t('ts.runningNoEdit')}</p>}
        {finished && <p className="task-side-note">{task.status === 'done' ? t('ts.doneNoEdit') : t('ts.skippedNoEdit')}</p>}

        <fieldset className="task-form" disabled={running || finished || busy}>
          <label>
            {t('ra.title')}
            <input className="input" value={form.title} onChange={(e) => set('title', e.target.value)} />
          </label>
          <label>
            {t('ts.goal')}
            <textarea className="input" rows={2} value={form.goal} onChange={(e) => set('goal', e.target.value)} />
          </label>
          <label>
            {t('ts.scope')}
            <textarea className="input" rows={2} value={form.scope} onChange={(e) => set('scope', e.target.value)} />
          </label>
          <label>
            {t('ts.done')}
            <textarea className="input" rows={2} value={form.doneCriteria} onChange={(e) => set('doneCriteria', e.target.value)} />
          </label>
          <label>
            {t('ts.feature')} <span className="muted small">({t('ts.featureNote')})</span>
            <input className="input" value={form.feature} placeholder={t('ts.featurePh')} onChange={(e) => set('feature', e.target.value)} />
          </label>
          <label>
            {t('hx.role')}
            <select className="input" value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value, pin: '' }))}>
              {!form.role && <option value="">({t('hx.gitNone')})</option>}
              {[...new Set([...roles, ...(form.role ? [form.role] : [])])].map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('ts.pin')}
            <select className="input" value={form.pin} onChange={(e) => set('pin', e.target.value)} disabled={!prefix || !form.role}>
              <option value="">({t('ts.autoAssign')})</option>
              {pinOptions(prefix, form.role, [...herdrNames, ...(form.pin ? [form.pin] : [])]).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {others.length > 0 && (
            <div className="task-deps">
              <span>{t('ts.deps')}</span>
              {others.map((o) => (
                <label key={o.id} className="check">
                  <input
                    type="checkbox"
                    checked={form.deps.includes(o.id)}
                    onChange={(e) => set('deps', e.target.checked ? [...form.deps, o.id] : form.deps.filter((d) => d !== o.id))}
                  />
                  <span title={o.id}>{o.title}</span>
                </label>
              ))}
            </div>
          )}
          <div className="task-actions">
            <button className="btn primary sm" type="button" disabled={!dirty} onClick={() => void save()}>
              {t('ts.save')}
            </button>
            {(task.status === 'failed' || task.status === 'skipped' || task.status === 'pending' || task.status === 'done') && (
              <button className="btn sm" type="button" title={t('ts.retryTip')} onClick={() => void save({ status: 'queued' })}>
                {t('common.retry')}
              </button>
            )}
            {(task.status === 'failed' || task.status === 'queued') && (task.assigneeName || task.failedOn?.length) && (
              <button className="btn sm" type="button" title={t('ts.otherTip')} onClick={() => void save({ status: 'queued', otherAgent: true })}>
                {t('ts.other')}
              </button>
            )}
            {(task.status === 'queued' || task.status === 'pending') && (
              <button className="btn ghost sm" type="button" onClick={() => void save({ status: 'skipped' })}>
                {t('ts.skip')}
              </button>
            )}
          </div>
        </fieldset>

        {(task.instructionPath || task.resultPath) && (
          <button className="btn ghost sm" type="button" onClick={() => onFiles()}>
            {t('ts.viewFiles')}
          </button>
        )}
        {task.fallbackOutput && (
          <>
            <div className="mini-label">{t('ts.paneOutput')}</div>
            <pre className="modal-pre">{task.fallbackOutput}</pre>
          </>
        )}
      </More>
    </aside>
  );
}

/** 지시·결과 파일 보기 (읽기 전용) */
export function TaskFilesModal({ officeId, taskId, focus, onClose }: { officeId: string; taskId: string; focus?: 'detail'; onClose: () => void }) {
  const [files, setFiles] = useState<TaskFiles | null>(null);
  const detailRef = useRef<HTMLParagraphElement>(null);
  // 요약의 "자세히" 링크로 열었으면 자세히 파일로 스크롤 (dev-70)
  useEffect(() => {
    if (focus === 'detail' && files?.detail) detailRef.current?.scrollIntoView({ block: 'start' });
  }, [focus, files]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchTaskFiles(officeId, taskId)
      .then((f) => alive && setFiles(f))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [officeId, taskId]);
  useEscLayer(onClose);
  const back = useRef<HTMLDivElement>(null);
  useExitGhost(back);

  return (
    <div ref={back} className="modal-back" data-state="open" onClick={onClose}>
      <div className="modal task-files" data-state="open" role="dialog" aria-label={t('ts.files')} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{t('ts.files')}</h3>
          <button className="close" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </div>
        {error && <p className="modal-summary">{t('ts.readFailed', { error })}</p>}
        {!files && !error && <p className="modal-summary">{t('common.reading')}</p>}
        {files && (
          <>
            <p className="modal-sub">{t('ts.instruction')} {files.instruction ? <span className="mono-sm">{files.instruction.path}</span> : `— ${t('hx.gitNone')}`}</p>
            {files.instruction && <pre className="modal-pre">{files.instruction.text}</pre>}
            <p className="modal-sub">{t('ts.result')} {files.result ? <span className="mono-sm">{files.result.path}</span> : `— ${t('ts.notYet')}`}</p>
            {files.result && <pre className="modal-pre">{files.result.text}</pre>}
            {(files.detail || focus === 'detail') && (
              <p ref={detailRef} className="modal-sub">
                {t('rs.detail')} {files.detail ? <span className="mono-sm">{files.detail.path}</span> : `— ${t('ts.notYet')}`}
              </p>
            )}
            {files.detail && <pre className="modal-pre">{files.detail.text}</pre>}
          </>
        )}
      </div>
    </div>
  );
}
