import { goalTitle, HUMAN_ATTENTIONS, msg, type FailCause, type Gate, type HarnessGoal, type HarnessRuntimeState, type InboxAction, type InboxItem, type MasterHead, type PermissionWait, type ProgressEvent, type QuestionData, type RoleDef, type Task } from '@oma/shared';
import { failCause, failureInfo } from '@oma/harness-runtime';
import { roleSummary } from '../oma/teamTrust.ts';

/**
 * "지금 확인할 것" 함 (plan-16 §5.1 D109, brief-34 §3-1) — 순수 함수.
 * 흩어진 승인(게이트·보호 변경·권한 질문·작업자 질문·팀 설정·계획 미리보기·계약·막힘·실패)을 하나의 목록으로:
 * 위험 높은 것 → 오래 기다린 것, 같은 원인은 묶음. 항목마다 안정 id와 그 답이 되는 API (기존 위치의 버튼과 같은 것)
 */

export interface InboxInput {
  officeId: string;
  tasks: readonly Task[];
  goals: readonly HarnessGoal[];
  gates: readonly Gate[];
  runtime?: HarnessRuntimeState | undefined;
  /** MasterFlow 진행 줄 (권한 질문·사용자 질문) */
  feed: readonly ProgressEvent[];
  /** 실패 카드의 "다른 역할에게 맡기기" (D113) */
  roles?: readonly RoleDef[];
  now: number;
}

const RISK = { high: 0, medium: 1, low: 2 } as const;

/** dev2-57 (qa-39 B1): several tasks whose test command couldn't run for the same reason → that plain sentence, not "실행 환경에 문제가 있어요" */
function sharedSetup(ts: readonly Task[]): Task['reasonMsg'] {
  const first = ts[0]?.reasonMsg;
  if (!first || (first.code !== 'task.testCantRun' && first.code !== 'task.testCantRunCmd')) return undefined;
  return ts.every((t) => JSON.stringify(t.reasonMsg) === JSON.stringify(first)) ? first : undefined;
}

export function buildInbox(i: InboxInput): InboxItem[] {
  const off = `/api/offices/${encodeURIComponent(i.officeId)}`;
  const task = (id: string) => `${off}/tasks/${encodeURIComponent(id)}`;
  const items: InboxItem[] = [];
  const act = (id: string, label: InboxAction['label'], url: string, body?: Record<string, unknown>, method: InboxAction['method'] = 'POST'): InboxAction => ({ id, label, method, url, ...(body ? { body } : {}) });

  // 사람 승인 게이트 (main 반영 = 항상 묻는다 D108, push·PR)
  for (const g of i.gates) {
    if (g.status !== 'pending') continue;
    const main = g.kind === 'merge-main';
    items.push({
      id: `gate:${g.id}`,
      kind: main ? 'merge-main' : 'gate',
      risk: main ? 'medium' : 'high',
      since: g.createdAt,
      what: main ? msg('inbox.mergeMain', { n: g.taskIds.length }) : msg('inbox.gate', { kind: g.kind }),
      why: msg('inbox.mergeWhy'),
      ifIgnored: msg('inbox.ignoreMerge'),
      primary: act('approve', msg('inbox.btnMerge'), `${off}/gates/${encodeURIComponent(g.id)}/approve`, {}),
      link: { kind: 'gate', id: g.id },
      taskIds: [...g.taskIds],
      feedId: `merge:${g.id}`,
    });
  }

  // dev2-56 (qa-38 B1): a team made outside the app and never OK'd — one card before any work goes out (the lead first)
  const teamWait = i.tasks.filter((t) => t.attention === 'team-approval' && t.status === 'queued');
  if (teamWait.length) {
    const roles = [...(i.roles ?? [])].sort((a, b) => Number(!!b.orchestrator) - Number(!!a.orchestrator) || a.name.localeCompare(b.name)).map(roleSummary);
    items.push({
      id: 'team-approval',
      kind: 'team-approval',
      risk: 'high',
      since: Math.min(...teamWait.map((t) => t.createdAt ?? i.now)),
      what: msg('inbox.teamApproval'),
      why: msg('inbox.teamApprovalWhy'),
      ifIgnored: msg('inbox.ignoreGoal'),
      primary: act('approve', msg('inbox.btnEntrust'), `${off}/autostart/approve-team`, {}),
      taskIds: teamWait.map((t) => t.id),
      team: { ...(i.runtime?.prefix ? { prefix: i.runtime.prefix } : {}), roles },
    });
  }

  // 작업별 대기
  const failedByCause = new Map<FailCause, Task[]>();
  const previews = new Map<string, Task[]>();
  const heldRoles = new Set<string>();
  let heldSince = Infinity;
  for (const t of i.tasks) {
    if (t.kind || t.reviewOf) continue;
    const since = t.endedAt ?? t.startedAt ?? t.createdAt ?? i.now;
    // dev2-51: the user said no to its command → its own row (not a worker failure): "try another way" / "drop the task"
    if (t.status === 'failed' && t.reasonMsg?.code === 'task.userDenied') {
      items.push({
        id: `denied:${t.id}`,
        kind: 'user-denied',
        risk: 'low',
        since,
        what: msg('inbox.userDenied', { title: goalTitle(t.title) }),
        why: t.reasonMsg,
        ifIgnored: msg('inbox.ignoreGoal'),
        secondary: act('skip', msg('inbox.btnSkipTask'), task(t.id), { status: 'skipped' }, 'PATCH'),
        link: { kind: 'task', id: t.id },
        taskIds: [t.id],
        denied: { taskId: t.id, command: t.deniedCommand ?? '', ...(t.assigneeName ? { agent: t.assigneeName } : {}) },
      });
      continue;
    }
    if (t.attention === 'protected-review') {
      // 위험 높음 → 추천은 안전한 쪽 (거절), 다른 선택이 합치기
      items.push({
        id: `protected:${t.id}`,
        kind: 'protected-review',
        risk: 'high',
        since,
        what: msg('inbox.protected', { files: (t.gatedFiles ?? []).slice(0, 5).join(', '), title: t.title }),
        why: msg('inbox.protectedWhy'),
        ifIgnored: msg('inbox.ignoreGoal'),
        primary: act('reject', msg('inbox.btnReject'), `${task(t.id)}/protected`, { approve: false }),
        secondary: act('approve', msg('inbox.btnMerge'), `${task(t.id)}/protected`, { approve: true }),
        link: { kind: 'task', id: t.id },
        taskIds: [t.id],
        ...(t.planGoalId ? { goalId: t.planGoalId } : {}),
        feedId: `task:${t.id}`,
      });
    } else if (t.attention === 'role-changed' && t.role) {
      heldRoles.add(t.role);
      heldSince = Math.min(heldSince, since);
    } else if (t.attention === 'awaiting-approval' && t.planGoalId) {
      previews.set(t.planGoalId, [...(previews.get(t.planGoalId) ?? []), t]);
    } else if (t.attention === 'contract-review' && t.status === 'pending') {
      items.push({
        id: `contract:${t.id}`,
        kind: 'contract-review',
        risk: 'low',
        since,
        what: msg('inbox.contract', { title: t.title }),
        ifIgnored: msg('inbox.ignoreGoal'),
        primary: act('approve', msg('inbox.btnApprove'), `${task(t.id)}/contract`, { approve: true }),
        secondary: act('reject', msg('inbox.btnReject'), `${task(t.id)}/contract`, { approve: false }),
        link: { kind: 'task', id: t.id },
        taskIds: [t.id],
        ...(t.planGoalId ? { goalId: t.planGoalId } : {}),
      });
    } else if (t.status === 'failed' && (!t.attention || HUMAN_ATTENTIONS.includes(t.attention))) {
      const c = failCause(t);
      failedByCause.set(c, [...(failedByCause.get(c) ?? []), t]);
    }
  }

  // 계획 미리보기 (L 등급)
  for (const [goalId, ts] of previews) {
    items.push({
      id: `preview:${goalId}`,
      kind: 'plan-preview',
      risk: 'low',
      since: Math.min(...ts.map((t) => t.createdAt ?? i.now)),
      what: msg('inbox.preview', { n: ts.length }),
      ifIgnored: msg('inbox.ignoreGoal'),
      primary: act('approve', msg('inbox.btnStart'), `${off}/goals/${encodeURIComponent(goalId)}/approve`, {}),
      link: { kind: 'goal', id: goalId },
      goalId,
      taskIds: ts.map((t) => t.id),
    });
  }

  // 팀 설정이 밖에서 바뀜: 역할 파일 변경 + .oma 설정 대기를 한 항목으로 (버튼은 각각 — roles·settingsPending)
  const settingsPending = !!i.runtime?.orchestrationPending && Object.keys(i.runtime.orchestrationPending).length > 0;
  if (heldRoles.size || settingsPending) {
    items.push({
      id: 'team-settings',
      kind: 'team-settings',
      risk: 'high',
      since: heldRoles.size ? heldSince : i.now,
      what: msg('inbox.teamSettings'),
      why: msg('inbox.teamSettingsWhy'),
      ifIgnored: msg(heldRoles.size ? 'inbox.ignoreRoles' : 'inbox.ignoreSettings'),
      ...(heldRoles.size === 1 ? { primary: act('restore', msg('inbox.btnKeepOld'), `${off}/role-changes/${encodeURIComponent([...heldRoles][0]!)}/restore`, {}) } : {}),
      ...(heldRoles.size ? { roles: [...heldRoles].sort() } : {}),
      settingsPending,
    });
  }

  // 막힘 보고 (목표)
  for (const g of i.goals) {
    if (g.state !== 'escalated' || !g.escalation) continue;
    items.push({
      id: `escalated:${g.goalId}`,
      kind: 'goal-escalated',
      risk: 'high',
      since: g.updatedAt ?? g.createdAt,
      what: msg('inbox.escalated', { goal: (g.title ?? goalTitle(g.goal)).slice(0, 80) }),
      why: g.escalation === 'replan-cap' ? msg('inbox.escReplanCap') : msg(`esc.${g.escalation}` as 'esc.criteria-conflict'),
      ifIgnored: msg('inbox.ignoreGoal'),
      link: { kind: 'goal', id: g.goalId },
      goalId: g.goalId,
      feedId: `goal:${g.goalId}`,
    });
  }

  // 실패: 원인별 묶음 (D113). 하나면 실패 표준 데이터 — 원인별 버튼(첫 번째 추천 + 이유), 보장 문구. primary/secondary = 그 앞 두 API 버튼
  for (const [cause, ts] of failedByCause) {
    const one = ts.length === 1 ? ts[0]! : undefined;
    const failure = one ? failureInfo(one, { officeId: i.officeId, roles: i.roles ?? [], gates: i.gates, goal: i.goals.find((g) => g.goalId === one.planGoalId) }) : undefined;
    // primary = 추천(첫 번째)이 API일 때만 (예산·환경은 화면을 여는 버튼이 추천 → failure.actions로 그린다), secondary = 다음 API 버튼
    const acts = failure?.actions ?? [];
    const asApi = (a: (typeof acts)[number]) => act(a.id, a.label, a.url!, a.body, a.method);
    const first = acts[0]?.url && acts[0]?.method ? asApi(acts[0]) : undefined;
    const next = acts.slice(1).find((a) => a.url && a.method);
    const apiActs = [first, next ? asApi(next) : undefined];
    items.push({
      id: `failed:${cause}`,
      kind: 'task-failed',
      risk: 'medium',
      since: Math.min(...ts.map((t) => t.endedAt ?? t.createdAt ?? i.now)),
      what: one ? msg('inbox.failedOne', { title: one.title }) : msg('inbox.failedMany', { n: ts.length }),
      why: failure?.reason ?? sharedSetup(ts) ?? msg(`fail.reason.${cause}` as 'fail.reason.agent'),
      ifIgnored: msg('inbox.ignoreGoal'),
      ...(one && failure
        ? {
            failure,
            ...(apiActs[0] ? { primary: apiActs[0] } : {}),
            ...(apiActs[1] ? { secondary: apiActs[1] } : {}),
            link: { kind: 'task' as const, id: one.id },
            feedId: `task:${one.id}`,
          }
        : {}),
      ...(ts.length > 1 ? { count: ts.length } : {}),
      taskIds: ts.map((t) => t.id),
    });
  }

  // 진행 줄에서: 권한 질문 (경로 B), 사용자에게 온 작업자 질문 (D111)
  for (const e of i.feed) {
    if (e.kind === 'pane.waitingPermission' && e.data?.state === 'waiting' && e.agent) {
      const w = e.data as unknown as PermissionWait;
      const url = `${off}/master/permissions/${encodeURIComponent(e.agent)}`;
      const choice = w.kind === 'choice';
      const { state: _state, ...perm } = e.data as unknown as PermissionWait & { state?: string };
      items.push({
        id: `perm:${e.agent}`,
        kind: 'permission',
        risk: w.writes ? 'high' : 'medium',
        since: e.at,
        what: choice ? msg('inbox.choice', { agent: e.agent }) : msg('inbox.permission', { agent: e.agent, tool: w.tool }),
        ...(w.refusal ? { why: w.refusal } : {}),
        ifIgnored: msg('inbox.ignoreAgent', { agent: e.agent }),
        // dev2-48: the parsed question rides along (the row shows it; a choice is answered with its own buttons)
        perm,
        ...(w.oneTimeAllowed && !choice ? { primary: act('allow', msg('inbox.btnAllowOnce'), url, { action: 'allow', fingerprint: w.fingerprint }) } : {}),
        ...(choice ? {} : { secondary: act('deny', msg('inbox.btnDeny'), url, { action: 'deny', fingerprint: w.fingerprint }) }),
        link: { kind: 'agent', id: e.agent },
        ...(e.taskId ? { taskIds: [e.taskId] } : {}),
        feedId: e.id,
      });
    }
    if (e.kind === 'question.asked' && (e.data as unknown as QuestionData | undefined)?.to === 'user' && e.data?.state === 'open') {
      const q = e.data as unknown as QuestionData;
      items.push({
        id: `question:${q.qid}`,
        kind: 'question',
        risk: q.topic === 'cost' || q.topic === 'permissions' || q.topic === 'protected' ? 'high' : q.topic === 'criteria' ? 'medium' : 'low',
        since: e.firstAt,
        what: msg('inbox.question', { title: q.taskTitle }),
        why: msg('raw', { s: q.text }),
        ifIgnored: msg('inbox.ignoreGoal'),
        // 답 글은 사용자가 채운다 (body.text)
        primary: act('answer', msg('inbox.btnAnswer'), `${off}/master/questions/${encodeURIComponent(q.qid)}/answer`),
        link: { kind: 'task', id: q.taskId },
        taskIds: [q.taskId],
        ...(e.goalId ? { goalId: e.goalId } : {}),
        feedId: e.id,
      });
    }
  }

  return items.sort((a, b) => RISK[a.risk] - RISK[b.risk] || a.since - b.since || a.id.localeCompare(b.id));
}

/**
 * Master 머리 (D115 → 칩 5가지 + 다음 행동 1개). 순서: 하네스 없음 → 옮겨짐 → 넘겨주는 중 → 당신을 기다림 → Master 꺼짐 → 일하는 중 → 쉬는 중.
 * 칩: blocked(막힘·실패·예산·역할 오류·herdr 없음) > waiting(함에 항목) > planning > working > idle
 */
export function masterHead(i: { hasHarness: boolean; runtime?: HarnessRuntimeState | undefined; tasks: readonly Task[]; goals: readonly HarnessGoal[]; items: readonly InboxItem[]; leadLive: boolean | undefined; takeover?: 'handing-over' | 'moved' | undefined }): MasterHead {
  if (!i.hasHarness) return { chip: 'idle', phase: 'no-harness', next: 'setup' };
  const rt = i.runtime;
  const blocked =
    i.items.some((x) => x.kind === 'goal-escalated' || x.kind === 'task-failed') || rt?.budget?.state === 'stop' || !!rt?.roleErrors?.length || !!rt?.herdrMissing;
  const planning = i.goals.some((g) => g.state === 'planning' || g.state === 'replanning') || i.tasks.some((t) => t.kind && t.status === 'running');
  const working = i.tasks.some((t) => t.status === 'running');
  const chip = blocked ? 'blocked' : i.items.length ? 'waiting' : planning ? 'planning' : working ? 'working' : 'idle';
  if (i.takeover === 'moved' || rt?.state === 'locked') return { chip: 'blocked', phase: 'moved', next: 'take-over-here' };
  if (i.takeover === 'handing-over') return { chip: 'waiting', phase: 'handing-over' };
  if (i.items.length) return { chip, phase: 'waiting', next: 'open-inbox' };
  if (i.leadLive === false) return { chip, phase: 'lead-off', next: 'start-lead' };
  if (working || planning) return { chip, phase: 'working' };
  return { chip, phase: 'idle' };
}
