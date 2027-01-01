import type { ChatEntry, ChatView, AutoStartPlan, AutoStartStatus, OfficeRoles, PaneStartPlan, PaneStartResult, RoleDraft, RoleScaleAsk, RoleScaleDown, RolePreview, SkillStatus, Conflict, OfficeConflicts, Gate, GateKind, ServerInfo, HarnessRuntimeState, OfficeTasks, Task, TaskFiles, TaskPatch, ChangeGroup, CommitDraft, GitActionPreview, GitActionRequest, GitActionResult, GitActionsInfo, HarnessInitRequest, HarnessInitResult, HarnessStatus, PrefixCheck, RepoCommitDetail, RepoDiff, Msg, HerdrCheck, IntegrationPreview, HarnessTakeoverStatus, HarnessUserSettings, HarnessOrchestration, OfficeInbox, GitInitPreview, GitInitResult, TeamChange } from '@oma/shared';
import { getLang, msgText, subscribeLang } from './i18n/index.ts';

/** 오류 본문 → 지금 언어 문구 (서버가 코드를 보냈으면 번역) */
function errorText(body: { error?: string; errorMsg?: Msg }, status: number): string {
  return body.errorMsg ? msgText(body.errorMsg, body.error) : (body.error ?? `HTTP ${status}`);
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; errorMsg?: Msg };
  if (!res.ok) throw new ApiError(errorText(body, res.status), res.status, body.errorMsg?.code);
  return body;
}

let infoCache: Promise<ServerInfo> | undefined;

/** GET /api/info (서버 포트·버전·작업 기록 경로). 한 번 받아 두고, 실패하면 다음에 다시 */
export function fetchServerInfo(): Promise<ServerInfo> {
  if (!infoCache) {
    infoCache = getJson<ServerInfo>('/api/info');
    infoCache.catch(() => (infoCache = undefined));
  }
  return infoCache;
}

/** GET /api/diagnostics (plain text, already anonymized by the server) + the browser line. Nothing is uploaded */
export async function fetchDiagnostics(browser: string): Promise<string> {
  const res = await fetch('/api/diagnostics');
  if (!res.ok) throw new ApiError(`HTTP ${res.status}`, res.status);
  const lines = (await res.text()).split('\n');
  // right after the OS line (before adapters/errors)
  const at = lines.findIndex((l) => l.startsWith('OS: '));
  lines.splice(at < 0 ? lines.length : at + 1, 0, `Browser: ${browser || 'unknown'}`);
  return lines.join('\n');
}

/** GET /api/herdr — live check (the server looks for herdr again on every call) */
export function fetchHerdr(): Promise<HerdrCheck> {
  return getJson('/api/herdr');
}

/** 변경 파일 하나의 diff (서버가 현재 변경 목록에 있는 경로만 받는다) */
export function fetchDiff(officeId: string, path: string, group: ChangeGroup): Promise<RepoDiff> {
  return getJson(`/api/repos/${encodeURIComponent(officeId)}/diff?path=${encodeURIComponent(path)}&group=${group}`);
}

export function fetchCommit(officeId: string, sha: string): Promise<RepoCommitDetail> {
  return getJson(`/api/repos/${encodeURIComponent(officeId)}/commits/${encodeURIComponent(sha)}`);
}

// ─── 저장소 안전 조작 (CSRF: 같은 Origin + 세션 토큰 헤더) ────────────

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** server message code (errorMsg.code), e.g. `harness.none` */
    readonly code?: string,
  ) {
    super(message);
  }
}

let session: Promise<string> | undefined;

/** app-7: forget the token (the WebSocket reconnected, so the server may be a new process with a new token) */
export function resetSessionToken(): void {
  session = undefined;
}

/** 서버 프로세스마다 바뀌는 세션 토큰 (서버가 다시 뜨면 403 → 한 번 다시 받는다) */
function sessionToken(fresh = false): Promise<string> {
  if (fresh || !session) session = getJson<{ token: string }>('/api/session').then((r) => r.token);
  session.catch(() => (session = undefined));
  return session;
}

/**
 * fetch with the CSRF session token (server mutations other than the git/harness ones: connections, goals, DELETE tasks).
 * Returns the raw Response; refreshes the token once if the server restarted.
 */
export async function guardedFetch(url: string, init: { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown }, retry = true): Promise<Response> {
  const token = await sessionToken();
  const headers: Record<string, string> = { 'x-oma-session': token };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, { method: init.method, headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
  if (res.status === 403 && retry) {
    const json = (await res.clone().json().catch(() => ({}))) as { error?: string };
    if (json.error === 'bad session token') {
      await sessionToken(true);
      return guardedFetch(url, init, false);
    }
  }
  return res;
}

async function postJson<T>(url: string, body: unknown, retry = true, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'POST'): Promise<T> {
  const token = await sessionToken();
  const res =
    method === 'DELETE'
      ? await fetch(url, { method, headers: { 'x-oma-session': token } })
      : await fetch(url, { method, headers: { 'content-type': 'application/json', 'x-oma-session': token }, body: JSON.stringify(body ?? {}) });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; errorMsg?: Msg };
  if (res.status === 403 && retry && json.error === 'bad session token') {
    await sessionToken(true);
    return postJson(url, body, false, method);
  }
  if (!res.ok) throw new ApiError(errorText(json, res.status), res.status, json.errorMsg?.code);
  return json;
}

/** PUT /api/ui-lang — tells the server the app language so agents write result summaries in it (dev-70). Best effort */
export function putUiLang(lang = getLang()): Promise<void> {
  return guardedFetch('/api/ui-lang', { method: 'PUT', body: { lang } }).then(
    () => undefined,
    () => undefined,
  );
}

/** Send the language now and on every switch (laptop only — the phone listener is read-only). Returns unsubscribe */
export function watchUiLang(): () => void {
  void putUiLang();
  return subscribeLang(() => void putUiLang());
}

const repoUrl = (officeId: string, rest: string) => `/api/repos/${encodeURIComponent(officeId)}/actions${rest}`;

export function fetchActionInfo(officeId: string): Promise<GitActionsInfo> {
  return getJson(repoUrl(officeId, ''));
}

export function previewAction(officeId: string, req: GitActionRequest): Promise<GitActionPreview> {
  return postJson(repoUrl(officeId, '/preview'), req);
}

export function executeAction(officeId: string, token: string, confirmText?: string): Promise<GitActionResult> {
  return postJson(repoUrl(officeId, ''), confirmText === undefined ? { token } : { token, confirmText });
}

export function draftCommit(officeId: string): Promise<CommitDraft> {
  return postJson(repoUrl(officeId, '/draft'), {});
}

export function setAutoFetch(officeId: string, on: boolean): Promise<{ autoFetch: boolean }> {
  return postJson(repoUrl(officeId, '/auto-fetch'), { on });
}

// ─── 오피스 하네스 (.oma/) ───────────────────────────────────

const harnessUrl = (officeId: string, rest = '') => `/api/offices/${encodeURIComponent(officeId)}/harness${rest}`;

export function fetchHarness(officeId: string): Promise<HarnessStatus> {
  return getJson(harnessUrl(officeId));
}

export function checkHarnessPrefix(officeId: string, prefix: string): Promise<PrefixCheck> {
  return getJson(harnessUrl(officeId, `/prefix-check?prefix=${encodeURIComponent(prefix)}`));
}

export function initHarness(officeId: string, req: HarnessInitRequest): Promise<HarnessInitResult> {
  return postJson(harnessUrl(officeId, '/init'), req);
}

// ─── "바뀐 내용 기록 만들기" (D119: git init + first commit, on the user's click only) ───

export function fetchGitInit(officeId: string): Promise<GitInitPreview & { undoable?: boolean }> {
  return getJson(`/api/offices/${encodeURIComponent(officeId)}/git-init`);
}

export function createGitInit(officeId: string): Promise<GitInitResult> {
  return postJson(`/api/offices/${encodeURIComponent(officeId)}/git-init`, {});
}

export function undoGitInit(officeId: string): Promise<{ ok: true }> {
  return postJson(`/api/offices/${encodeURIComponent(officeId)}/git-init/undo`, {});
}

// ─── 오피스 하네스 런타임 (Task 대기열) ──────────────────────

const officeUrl = (officeId: string, rest: string) => `/api/offices/${encodeURIComponent(officeId)}${rest}`;

export function fetchOfficeTasks(officeId: string): Promise<OfficeTasks> {
  return getJson(officeUrl(officeId, '/tasks'));
}

export function postOfficeGoal(officeId: string, goal: string): Promise<{ planner: string; tasks: Task[] }> {
  return postJson(officeUrl(officeId, '/goals'), { goal });
}

/** Master chat (plan-11 D79): history + whether [chat] can go to the lead pane now */
export function fetchChat(officeId: string): Promise<ChatView> {
  return getJson(officeUrl(officeId, '/chat'));
}

/** a refused chat post: the server's message + the `/ ! #` lines that need one more confirm */
export class ChatPostError extends ApiError {
  constructor(
    message: string,
    status: number,
    code: string | undefined,
    readonly lines: number[] | undefined,
  ) {
    super(message, status, code);
  }
}

export async function postChat(officeId: string, body: { text: string; mode: 'chat' | 'goal'; confirmCommand?: boolean }): Promise<{ entry: ChatEntry; tasks?: Task[] }> {
  const res = await guardedFetch(officeUrl(officeId, '/chat'), { method: 'POST', body });
  const json = (await res.json().catch(() => ({}))) as { entry: ChatEntry; tasks?: Task[]; error?: string; errorMsg?: Msg; needConfirm?: boolean; lines?: number[]; reasonMsg?: Msg };
  if (!res.ok) throw new ChatPostError(errorText(json, res.status), res.status, json.errorMsg?.code, undefined);
  // nothing was sent: a line runs as a command → the UI asks once more (plan-13 D99)
  if (json.needConfirm) throw new ChatPostError(msgText(json.reasonMsg, ''), 200, 'chat.confirmCommand', json.lines);
  return json;
}

export function patchOfficeTask(officeId: string, taskId: string, patch: TaskPatch): Promise<Task> {
  return postJson(officeUrl(officeId, `/tasks/${encodeURIComponent(taskId)}`), patch, true, 'PATCH');
}

export function fetchTaskFiles(officeId: string, taskId: string): Promise<TaskFiles> {
  return getJson(officeUrl(officeId, `/tasks/${encodeURIComponent(taskId)}/files`));
}

/** P2 보호 파일 변경 (D101): 차이 보기 · 머지/거절 */
/** dev-88 B5: the changed lines a main merge would add */
export function fetchGateDiff(officeId: string, gateId: string): Promise<{ files: string[]; diff: string }> {
  return getJson(officeUrl(officeId, `/gates/${encodeURIComponent(gateId)}/diff`));
}

export function fetchProtectedDiff(officeId: string, taskId: string): Promise<{ files: string[]; diff: string }> {
  return getJson(officeUrl(officeId, `/tasks/${encodeURIComponent(taskId)}/protected`));
}

export function decideProtected(officeId: string, taskId: string, approve: boolean): Promise<Task> {
  return postJson(officeUrl(officeId, `/tasks/${encodeURIComponent(taskId)}/protected`), { approve });
}

/** [브랜치 버리고 처음부터 다시] (D106) */
export function restartTaskBranch(officeId: string, taskId: string): Promise<Task> {
  return postJson(officeUrl(officeId, `/tasks/${encodeURIComponent(taskId)}/restart-branch`), {});
}

/** 앱 밖에서 바뀐 역할 파일 받아들이기·되돌리기 (sec-25 S25-2) */
export function roleChangeAction(officeId: string, role: string, action: 'accept' | 'restore'): Promise<{ role: string; action: string }> {
  return postJson(officeUrl(officeId, `/role-changes/${encodeURIComponent(role)}/${action}`), {});
}

/** user harness settings + the `.oma/config.json` orchestration (qa-26 M2: shown before anything is applied) */
export function fetchHarnessSettings(officeId: string): Promise<{ settings: HarnessUserSettings; local: Partial<HarnessOrchestration> | null }> {
  return getJson(officeUrl(officeId, '/harness/settings'));
}

/** [이전 설정 유지]: don't use the `.oma` orchestration change and don't ask again until it changes (qa-26 M2) */
export function keepLocalOrchestration(officeId: string): Promise<unknown> {
  return postJson(officeUrl(officeId, '/harness/settings/keep-local'), {});
}

/** role files changed outside the app: approved vs current text (qa-26 M2/N6) */
/** team = this role's part of a pending team change (D78) — accepting the card approves it too (dev3-55) */
export function fetchRoleChanges(officeId: string): Promise<{ role: string; file: string; approved?: string; current?: string; team?: TeamChange[] }[]> {
  return getJson(officeUrl(officeId, '/role-changes'));
}

/** `.oma/config.json`의 orchestration 변경을 적용 (sec-25 S25-4) */
export function acceptLocalOrchestration(officeId: string): Promise<unknown> {
  return postJson(officeUrl(officeId, '/harness/settings/accept-local'), {});
}

export function setHarnessPaused(officeId: string, paused: boolean): Promise<HarnessRuntimeState> {
  return postJson(officeUrl(officeId, `/harness/${paused ? 'pause' : 'resume'}`), {});
}

// ─── 하네스 게이트 (main 머지·push·PR 승인) ─────────────────

/** "Done today": commits in this repo today / yesterday (local midnight day0). Missing fields = git couldn't tell */
export function fetchCommitCounts(officeId: string, day0: number, week0?: number): Promise<{ today?: number; yesterday?: number; week?: number }> {
  return getJson(`/api/repos/${encodeURIComponent(officeId)}/commit-counts?day0=${day0}${week0 !== undefined ? `&week0=${week0}` : ''}`);
}

export function fetchGates(officeId: string): Promise<{ gates: Gate[] }> {
  return getJson(officeUrl(officeId, '/gates'));
}

/** GET /api/inbox/count — "waiting for you" per project (plan-16 S2; the phone may read it too) */
export function fetchInboxCount(): Promise<{ total: number; offices: Record<string, number>; asking?: Record<string, string[]> }> {
  return getJson('/api/inbox/count');
}

/** GET /api/offices/:id/inbox — the items behind that count (laptop only) */
export function fetchInbox(officeId: string): Promise<OfficeInbox> {
  return getJson(officeUrl(officeId, '/inbox'));
}

/** "Discard integration" preview (qa-23 M5): what would be parked — nothing runs */
export function fetchIntegration(officeId: string): Promise<IntegrationPreview> {
  return getJson(officeUrl(officeId, '/integration'));
}

/** park the integration content in `oma/parked-…` and reset integration to the default branch (after the preview) */
// ─── 하네스 이어받기 (dev-73, plan-11 D77) ───────────────────

export function fetchTakeover(officeId: string): Promise<HarnessTakeoverStatus> {
  return getJson(harnessUrl(officeId, '/takeover'));
}

/** [여기서 이어받기] (force = 멈춘 잠금일 때만 [강제로 이어받기]) */
export function requestTakeover(officeId: string, force = false): Promise<HarnessTakeoverStatus> {
  return postJson(harnessUrl(officeId, '/takeover'), force ? { force: true } : {});
}

/** [그대로 두기]: 보낸 요청 거두기 */
export function cancelTakeover(officeId: string): Promise<HarnessTakeoverStatus> {
  return postJson(harnessUrl(officeId, '/takeover/cancel'), {});
}

/** 보유자 [넘겨주기] (미완료 이어받기 뒤 확인이 필요한 오피스, sec-29 S29-2 c) */
export function acceptTakeover(officeId: string): Promise<HarnessTakeoverStatus> {
  return postJson(harnessUrl(officeId, '/takeover/accept'), {});
}

/** 보유자 [거절] */
export function rejectTakeover(officeId: string): Promise<HarnessTakeoverStatus> {
  return postJson(harnessUrl(officeId, '/takeover/reject'), {});
}

export function discardIntegration(officeId: string): Promise<IntegrationPreview> {
  return postJson(officeUrl(officeId, '/integration/discard'), { confirm: true });
}

export function createGate(officeId: string, kind: Exclude<GateKind, 'merge-main'>): Promise<Gate> {
  return postJson(officeUrl(officeId, '/gates'), { kind });
}

/** 승인. 거절된 main 머지(409)는 서버가 200 { refused }로 돌려준다(콘솔 오류 없이) → 여기서 ApiError(409)로 던진다 (qa-11 P2-D) */
export async function approveGate(officeId: string, gateId: string, note?: string): Promise<Gate> {
  const r = await postJson<Gate | { refused: { error?: string; errorMsg?: Msg } }>(officeUrl(officeId, `/gates/${encodeURIComponent(gateId)}/approve?soft=1`), note ? { note } : {});
  if ('refused' in r) throw new ApiError(errorText(r.refused, 409), 409, r.refused.errorMsg?.code);
  return r;
}

export function rejectGate(officeId: string, gateId: string, reason: string): Promise<Gate> {
  return postJson(officeUrl(officeId, `/gates/${encodeURIComponent(gateId)}/reject`), { reason });
}

// ─── 하네스 충돌 (다른 하네스와의 공존) ─────────────────────

export function fetchConflicts(officeId: string): Promise<OfficeConflicts> {
  return getJson(officeUrl(officeId, '/conflicts'));
}

export function scanConflicts(officeId: string): Promise<OfficeConflicts> {
  return postJson(officeUrl(officeId, '/conflicts/scan'), {});
}

export function conflictAction(conflictId: string, action: string): Promise<{ conflict: Conflict; conflicts: Conflict[] }> {
  return postJson(`/api/conflicts/${encodeURIComponent(conflictId)}/actions/${encodeURIComponent(action)}`, {});
}

// ─── 하네스 역할 (역할 폼·pane 띄우기·/oma-agent 스킬) ──────

export function fetchRoles(officeId: string): Promise<OfficeRoles> {
  return getJson(officeUrl(officeId, '/roles'));
}

export function previewRoleDraft(officeId: string, draft: RoleDraft, editing?: string): Promise<RolePreview> {
  return postJson(officeUrl(officeId, `/roles/preview${editing ? `?editing=${encodeURIComponent(editing)}` : ''}`), draft);
}

export function saveRole(officeId: string, draft: RoleDraft, editing?: string): Promise<RolePreview> {
  return editing ? postJson(officeUrl(officeId, `/roles/${encodeURIComponent(editing)}`), draft, true, 'PUT') : postJson(officeUrl(officeId, '/roles'), draft);
}

/** dev2-56 (qa-38 A1): take a kept project (team or goal history) off the project list */
export function forgetProject(officeId: string): Promise<{ ok: true }> {
  return postJson(`/api/projects/${encodeURIComponent(officeId)}`, undefined, true, 'DELETE');
}

export function deleteRole(officeId: string, name: string): Promise<{ removed: string }> {
  return postJson(officeUrl(officeId, `/roles/${encodeURIComponent(name)}`), undefined, true, 'DELETE');
}

export function planPaneStart(officeId: string, name: string): Promise<PaneStartPlan> {
  return postJson(officeUrl(officeId, `/roles/${encodeURIComponent(name)}/start/preview`), {});
}

export function startPane(officeId: string, name: string): Promise<PaneStartResult> {
  return postJson(officeUrl(officeId, `/roles/${encodeURIComponent(name)}/start`), {});
}

/** "한 명 더" (dev2-46): one more pane of an approved write role → `<prefix>-<role>-N` */
export function scaleRole(officeId: string, name: string, approve = false): Promise<PaneStartResult | RoleScaleAsk> {
  // dev3-57: approve = the user pressed [띄우기] on "한 명 더 띄울까요?" (OKs this role only, not the team)
  return postJson(officeUrl(officeId, `/roles/${encodeURIComponent(name)}/scale`), approve ? { approve: true } : {});
}

/** close one idle extra pane of the role (never the main one, never a busy one); agent = exactly that one (dev3-57) */
export function scaleRoleDown(officeId: string, name: string, agent?: string): Promise<RoleScaleDown> {
  const q = agent ? `?agent=${encodeURIComponent(agent)}` : '';
  return postJson(officeUrl(officeId, `/roles/${encodeURIComponent(name)}/scale${q}`), undefined, true, 'DELETE');
}

/** dev3-54: close an idle pane of a deleted role */
export function closeRetiredPane(officeId: string, agent: string): Promise<RoleScaleDown> {
  return postJson(officeUrl(officeId, `/autostart/retired/${encodeURIComponent(agent)}`), undefined, true, 'DELETE');
}

// ─── 빠진 역할 자동 시작 (D49) ──────

export function fetchAutoStart(officeId: string): Promise<AutoStartStatus> {
  return getJson(officeUrl(officeId, '/autostart'));
}

export function planAutoStart(officeId: string): Promise<AutoStartPlan> {
  return getJson(officeUrl(officeId, '/autostart/plan'));
}

/** 확인 창 동의 → 띄우기 (always = 이 오피스는 다음부터 묻지 않음) */
/** roles: only these roles (a failed row's "Retry") */
/** approveTeam: the user saw "Newly allowed: …" in the dialog and approves that team change with this start (dev3-54) */
export function runAutoStart(officeId: string, always: boolean, roles?: string[], approveTeam = false): Promise<AutoStartStatus> {
  return postJson(officeUrl(officeId, '/autostart'), { always, ...(roles?.length ? { roles } : {}), ...(approveTeam ? { approveTeam: true } : {}) });
}

/** stop starting agents (a hung `herdr agent start`, qa-23 N3) */
export function cancelAutoStart(officeId: string): Promise<AutoStartStatus> {
  return postJson(officeUrl(officeId, '/autostart/cancel'), {});
}

/** D78: approve the team as it is now (it changed since the last approval) and reconnect (dev-79) */
export function approveTeam(officeId: string): Promise<AutoStartStatus> {
  return postJson(officeUrl(officeId, '/autostart/approve-team'), {});
}

export function setAutoStart(officeId: string, enabled: boolean): Promise<AutoStartStatus> {
  return postJson(officeUrl(officeId, '/autostart'), { enabled }, true, 'PUT');
}

/** herdr에서 그 담당 pane으로 옮긴다 */
export function focusAgentPane(officeId: string, agent: string): Promise<{ ok: true }> {
  return postJson(officeUrl(officeId, '/autostart/focus'), { agent });
}

/** "에이전트 준비됨" (codex: 사용자가 신뢰 화면을 지난 뒤에만 핸드셰이크 — sec-10 S10-2) */
export function confirmAgentReady(officeId: string, agent: string): Promise<AutoStartStatus> {
  return postJson(officeUrl(officeId, '/autostart/ready'), { agent });
}

export function fetchSkill(): Promise<SkillStatus> {
  return getJson('/api/skills/oma-agent');
}

export function installSkill(): Promise<SkillStatus> {
  return postJson('/api/skills/oma-agent/install', { confirm: true });
}
