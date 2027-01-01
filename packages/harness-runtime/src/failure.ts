import { msg, type FailureAction, type FailureInfo, type Gate, type HarnessGoal, type RoleDef, type Task } from '@oma/shared';
import { failCause } from './progress.ts';

/**
 * 실패·복구 표준 (plan-16 §5.2 D113, brief-34 §3-5) — 순수 함수.
 * 모든 실패 = 원인 6종 중 하나 + 사람 말 한 줄 + Master가 이미 한 것 + "아직 아무것도 합치지 않았어요" 확인 + 원인별 버튼(첫 번째가 추천, 이유 한 줄).
 * 복구 순서는 고정: 자동 1회 재시도 → Master 재계획 → 사용자 (이 카드는 마지막 단계)
 */

export interface FailureContext {
  officeId: string;
  roles: readonly RoleDef[];
  gates: readonly Gate[];
  goal?: HarnessGoal | undefined;
}

export function failureInfo(t: Task, c: FailureContext): FailureInfo {
  const cause = failCause(t);
  const off = `/api/offices/${encodeURIComponent(c.officeId)}`;
  const url = `${off}/tasks/${encodeURIComponent(t.id)}`;
  const retry = (why?: FailureAction['why']): FailureAction => ({ id: 'retry', label: msg('fail.btnRetry'), method: 'PATCH', url, body: { status: 'queued' }, ...(why ? { why } : {}) });
  const stop: FailureAction = { id: 'stop', label: msg('fail.btnStop'), method: 'PATCH', url, body: { status: 'skipped' } };
  const restart = (why?: FailureAction['why']): FailureAction => ({ id: 'restart', label: msg('fail.btnRestart'), method: 'POST', url: `${url}/restart-branch`, body: {}, ...(why ? { why } : {}) });
  const actions: FailureAction[] = [];

  if (t.revertFailed) {
    // 보호 파일 되돌리기 실패 (D106) → 브랜치를 처음부터
    actions.push(restart(msg('fail.why.revertFailed')));
  } else if (cause === 'permission') {
    // 이 역할이 고칠 수 없는 곳 → 고칠 수 있는 쓰기 역할에게 (있으면)
    const mine = c.roles.find((r) => r.name === t.role);
    const other = c.roles.find((r) => !r.orchestrator && r.permissions.write && r.name !== t.role && (!r.permissions.paths.length || !mine?.permissions.paths.length));
    if (other) actions.push({ id: 'hand-to', label: msg('fail.btnHandTo', { role: other.name }), why: msg('fail.why.permission', { role: other.name }), method: 'PATCH', url, body: { role: other.name, status: 'queued' } });
    else actions.push(retry(msg('fail.why.agent')));
  } else if (cause === 'test') {
    actions.push(retry(msg('fail.why.test')));
  } else if (cause === 'agent') {
    actions.push(retry(msg('fail.why.agent')));
  } else if (cause === 'conflict') {
    // 다시 보내면 통합 브랜치를 먼저 머지해 겹친 곳만 고치게 한다 (dispatch). 안 되면 처음부터
    actions.push({ id: 'retry-latest', label: msg('fail.btnRetryLatest'), why: msg('fail.why.conflict'), method: 'PATCH', url, body: { status: 'queued' } });
    if (t.branch) actions.push(restart());
  } else if (cause === 'budget') {
    actions.push({ id: 'open-budget', label: msg('fail.btnBudget'), why: msg('fail.why.budget'), open: { kind: 'budget' } });
  } else {
    const dirty = t.reasonMsg?.code === 'wt.dirty' || t.reasonMsg?.code === 'wt.holderDirty';
    const setupCode = t.reasonMsg?.code === 'task.testCantRun' || t.reasonMsg?.code === 'task.testCantRunCmd';
    actions.push({ id: 'open-terminal', label: msg('fail.btnTerminal'), why: msg(dirty ? 'fail.why.dirty' : setupCode ? 'fail.why.testSetup' : 'fail.why.environment'), open: { kind: 'terminal', ...(t.assigneeName ? { id: t.assigneeName } : {}) } });
    actions.push(retry(setupCode ? msg('fail.why.testSetupRetry') : undefined));
  }
  actions.push(stop);

  // "아직 아무것도 합치지 않았어요" — 사실일 때만 말한다
  const nothingMerged = !t.mergedAs;
  const projectUnchanged = !c.gates.some((g) => g.kind === 'merge-main' && g.status === 'approved' && g.taskIds.includes(t.id));
  const guarantee = nothingMerged && projectUnchanged ? msg('fail.nothingMerged') : projectUnchanged ? msg('fail.projectUnchanged') : undefined;
  const params: Record<string, string> = { ...(t.test?.command ? { command: t.test.command } : {}), ...(t.assigneeName ? { agent: t.assigneeName } : {}) };
  // dev2-57: a test command that couldn't run says so plainly ("테스트를 돌리지 못했어요: npm을 찾지 못했어요…")
  // qa-40 m8: a plan that failed its checks says what was wrong with it (not "작업자가 일을 끝내지 못했어요")
  const setup = t.reasonMsg && (t.reasonMsg.code === 'task.testCantRun' || t.reasonMsg.code === 'task.testCantRunCmd' || t.attention === 'plan-invalid') ? t.reasonMsg : undefined;
  return {
    cause,
    reason: setup ?? msg(`fail.reason.${cause}` as 'fail.reason.agent', params),
    ...(t.reasonMsg ? { detail: t.reasonMsg } : t.reason ? { detail: t.reason } : {}),
    tried: { attempts: t.attempts ?? 0, ...(c.goal ? { replans: c.goal.replans } : {}) },
    nothingMerged,
    projectUnchanged,
    ...(guarantee ? { guarantee } : {}),
    ...(t.kept ? { kept: msg('fail.kept', { n: t.kept.files, branch: t.kept.branch }) } : {}),
    actions: actions.slice(0, 4),
  };
}
