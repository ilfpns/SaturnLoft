import { isOpenConflict, koText, msg, TRUST_PENDING_MESSAGE, type Conflict, type Msg, type PaneStartPlan, type PaneStartResult, type RoleDef } from '@oma/shared';
import { isRecord } from '../../adapters/summary.ts';
import { OMA_DIR } from '@oma/harness-core';
import { HerdrCallError, type HerdrExec } from '@oma/harness-runtime';
import { omaError, type OmaError } from './service.ts';
import type { GuardFiles } from './guard.ts';

/**
 * 역할 pane 띄우기 (D6, D26, plan-2 §6): 오피스 herdr 탭(라벨 = 접두사, 없으면 만든다)에 pane을 나누고
 * `herdr agent start <prefix>-<role>`. 폴더 신뢰 등 승인 화면에서 멈추면(agent_not_ready) 사용자가 직접 승인한다 —
 * 앱은 그 화면에 키를 보내지 않는다 (send-keys를 부르는 코드 경로가 없다).
 * 권한: claude는 항상 일반 승인 모드(`--permission-mode default`)로 띄운다 — auto·bypass 플래그는 붙이지 않는다 (D49).
 * 쓰기 역할이 승인을 물으면 사용자가 그 pane에서 답하고, 앱은 blocked = 승인 대기로 보여 준다 (D16).
 */

export const AGENT_START_TIMEOUT_MS = 60_000;
const PLACEHOLDER = koText(msg('ph.newPane'));

/** 셸에 그대로 붙여 넣을 수 있게 */
export function shellQuote(s: string): string {
  return /^[\w@%+=:,./<>-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * 읽기 전용 Claude 역할에서 빼는 도구 (sec-25 S25-1, D90 → D104): role-guard 훅이 붙으면 Write는 켜 둔다
 * (훅이 이 지시의 출력 파일 말고는 모두 거부). 훅이 없으면 Write도 뺀다 (실패 닫힘)
 */
export const READ_ONLY_DISALLOWED = 'Edit,NotebookEdit,MultiEdit';
export const READ_ONLY_DISALLOWED_NO_HOOK = 'Edit,Write,NotebookEdit,MultiEdit';

/**
 * 도구별 시작 인자 (`--` 뒤). codex: sandbox (읽기 전용 역할은 read-only). claude는 일반 승인 모드 (D49) +
 * 읽기 전용 역할은 쓰기 도구 빼기, settingsPath(role-guard 훅)가 있으면 `--settings` (D90)
 */
export function agentArgs(role: RoleDef, settingsPath?: string): string[] {
  if (role.kind === 'codex') {
    const args = ['--sandbox', role.permissions.write ? 'workspace-write' : 'read-only'];
    if (role.model) args.push('-m', role.model);
    return args;
  }
  const args = ['--append-system-prompt', `Follow ${OMA_DIR}/roles/${role.name}.md`, '--permission-mode', 'default'];
  if (!role.permissions.write) args.push('--disallowedTools', settingsPath ? READ_ONLY_DISALLOWED : READ_ONLY_DISALLOWED_NO_HOOK);
  if (settingsPath) args.push('--settings', settingsPath);
  if (role.model) args.push('--model', role.model);
  return args;
}

/** `herdr agent start …` argv (herdr 다음부터). agent = 같은 역할의 추가 담당 이름 (`<prefix>-<role>-N`, dev2-46) */
export function agentStartArgv(prefix: string, role: RoleDef, paneId: string, settingsPath?: string, agent = `${prefix}-${role.name}`): string[] {
  return ['agent', 'start', agent, '--kind', role.kind, '--pane', paneId, '--timeout', String(AGENT_START_TIMEOUT_MS), '--', ...agentArgs(role, settingsPath)];
}

export const showCommand = (argv: readonly string[]) => ['herdr', ...argv].map((a) => (a === PLACEHOLDER ? a : shellQuote(a))).join(' ');

/** 보여 줄 명령 → 코드 (새 pane 자리표시자만 언어마다) */
export function commandMsg(cmd: string): Msg {
  const i = cmd.indexOf(PLACEHOLDER);
  if (i < 0) return msg('raw', { s: cmd });
  return msg('cmd.ph', { before: cmd.slice(0, i), ph: msg('ph.newPane'), after: cmd.slice(i + PLACEHOLDER.length) });
}

const joinSlash = (parts: readonly Msg[]): Msg | string => (parts.length ? parts.slice(1).reduce<Msg>((a, b) => msg('join.slash', { a, b }), parts[0]!) : '');

export interface Tab {
  tabId: string;
  label: string;
  workspaceId?: string;
}
export interface Pane {
  paneId: string;
  tabId?: string;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

export function parseTabs(out: string): Tab[] {
  const j = JSON.parse(out) as unknown;
  const tabs = isRecord(j) && isRecord(j.result) && Array.isArray(j.result.tabs) ? j.result.tabs : [];
  return tabs.flatMap((t): Tab[] => {
    if (!isRecord(t) || !str(t.tab_id)) return [];
    const ws = str(t.workspace_id);
    return [{ tabId: t.tab_id as string, label: str(t.label) ?? '', ...(ws ? { workspaceId: ws } : {}) }];
  });
}

export function parsePanes(out: string): Pane[] {
  const j = JSON.parse(out) as unknown;
  const panes = isRecord(j) && isRecord(j.result) && Array.isArray(j.result.panes) ? j.result.panes : [];
  return panes.flatMap((p): Pane[] => {
    if (!isRecord(p) || !str(p.pane_id)) return [];
    const tab = str(p.tab_id);
    return [{ paneId: p.pane_id as string, ...(tab ? { tabId: tab } : {}) }];
  });
}

/** 생성 응답의 pane id (`tab create` → root_pane, `pane split` → pane) */
export function createdPaneId(out: string): string | undefined {
  const j = JSON.parse(out) as unknown;
  if (!isRecord(j) || !isRecord(j.result)) return undefined;
  for (const k of ['pane', 'root_pane']) {
    const p = j.result[k];
    if (isRecord(p) && str(p.pane_id)) return p.pane_id as string;
  }
  return undefined;
}

/** herdr 서버가 없다 (설치는 됨, `herdr`를 아직 안 띄움 — qa-23 M2) */
export function herdrNotRunning(e: unknown): boolean {
  const code = e instanceof HerdrCallError ? e.code : '';
  return code === 'server_not_running' || /server_not_running|no herdr server is running|ECONNREFUSED/i.test(String((e as Error)?.message ?? ''));
}

/** `workspace list` 응답에 워크스페이스가 하나도 없다 (헤드리스 서버만 떠 있음 — M9) */
export function noWorkspace(out: string): boolean {
  try {
    const j = JSON.parse(out) as unknown;
    return isRecord(j) && isRecord(j.result) && Array.isArray(j.result.workspaces) && j.result.workspaces.length === 0;
  } catch {
    return false;
  }
}

/** herdr 오류 JSON의 message (없으면 원문 앞부분) — 화면에 JSON을 그대로 보이지 않게 */
function herdrMessage(e: unknown): string {
  const text = String((e as Error)?.message ?? e);
  for (const chunk of [text, ...text.split('\n')]) {
    try {
      const j = JSON.parse(chunk) as unknown;
      if (isRecord(j) && isRecord(j.error) && typeof j.error.message === 'string') return j.error.message.slice(0, 200);
    } catch {
      // JSON 아님
    }
  }
  return text.split('\n')[0]!.slice(0, 200);
}

/** herdr 호출 실패 → 사람이 읽을 이유 (N2: 원문 JSON 대신. 127 = 도구가 설치되지 않음) */
export function herdrErrorMsg(e: unknown, kind?: RoleDef['kind']): Msg {
  const code = e instanceof HerdrCallError ? e.code : '';
  if (herdrNotRunning(e)) return msg('herdr.notRunning');
  if (code === 'workspace_not_found') return msg('herdr.noWorkspace');
  if (code === 'timeout') return msg('herdr.timedOut');
  if (code === 'aborted') return msg('herdr.cancelled');
  const text = herdrMessage(e);
  if (/status 127|exit(ed)?( with)?( code| status)? 127|command not found/i.test(text)) return msg('herdr.toolMissing', { tool: kind === 'codex' ? 'Codex' : kind === 'claude' ? 'Claude Code' : 'claude / codex' });
  return msg('herdr.failed', { error: text });
}

/** pane 번호 순 (w1:p2 < w1:p10) */
const paneNo = (id: string) => Number(/p(\d+)$/.exec(id)?.[1] ?? 0);

export interface PaneStarterOptions {
  exec: HerdrExec;
  /** 충돌 점검 (이름 공간·권한) — 시작 전에 한 번 */
  scan?: (officeId: string) => Promise<Conflict[] | OmaError>;
  timeoutMs?: number;
  /** role-guard 훅 (D90). 있으면 Claude pane은 `--settings`로 띄우고, 준비하지 못하면 띄우지 않는다 */
  guard?: GuardFiles;
}

export interface StartTarget {
  officeId: string;
  root: string;
  prefix: string;
  role: RoleDef;
  /** 띄울 herdr 이름 (없으면 `<prefix>-<role>`). "한 명 더"는 `<prefix>-<role>-N` (dev2-46) */
  agent?: string;
}

/** 시작할 herdr 이름 */
export const targetAgent = (t: Pick<StartTarget, 'prefix' | 'role' | 'agent'>): string => t.agent ?? `${t.prefix}-${t.role.name}`;

type Layout = { kind: 'create'; argv: string[] } | { kind: 'split'; argv: string[]; tab: Tab };

export class PaneStarter {
  private readonly timeoutMs: number;
  /** 이 서버가 role-guard 훅을 붙여 띄운 담당 (저장소 최상위 → 이름). 나머지(직접 띄운 pane)는 "권한 강제 안 됨" (plan-13) */
  private readonly guarded = new Map<string, Set<string>>();
  constructor(private readonly opts: PaneStarterOptions) {
    this.timeoutMs = opts.timeoutMs ?? 10_000;
  }

  /** 오피스 탭 (라벨 = 접두사)과 그 탭의 pane들 (번호 순). 탭이 없으면 undefined */
  async officeTab(prefix: string): Promise<{ tab: Tab; panes: Pane[] } | undefined> {
    const tab = parseTabs(await this.opts.exec(['tab', 'list'], this.timeoutMs)).find((x) => x.label === prefix);
    if (!tab) return undefined;
    const panes = parsePanes(await this.opts.exec(['pane', 'list', ...(tab.workspaceId ? ['--workspace', tab.workspaceId] : [])], this.timeoutMs))
      .filter((p) => p.tabId === tab.tabId)
      .sort((a, b) => paneNo(a.paneId) - paneNo(b.paneId));
    return { tab, panes };
  }

  /**
   * 오피스 탭이 있으면 그 탭의 마지막 pane을 나누고(pane 1개면 오른쪽, 아니면 아래), 없으면 탭을 만든다.
   * 여러 역할을 차례로 띄우면 첫 pane(lead)이 왼쪽, 나머지는 오른쪽 열에 쌓인다 (D26)
   */
  private async layout(t: StartTarget): Promise<Layout> {
    const found = await this.officeTab(t.prefix);
    if (!found) return { kind: 'create', argv: ['tab', 'create', '--label', t.prefix, '--cwd', t.root, '--no-focus'] };
    const { tab, panes } = found;
    const last = panes[panes.length - 1];
    if (!last) return { kind: 'create', argv: ['tab', 'create', '--label', t.prefix, '--cwd', t.root, '--no-focus'] };
    return { kind: 'split', tab, argv: ['pane', 'split', last.paneId, '--direction', panes.length === 1 ? 'right' : 'down', '--cwd', t.root, '--no-focus'] };
  }

  /** 열린 충돌 중 이 역할 시작을 막는 것 (이름 공간 전부, 이 역할·pane을 말하는 권한 항목) */
  async blockingConflicts(t: StartTarget): Promise<Conflict[]> {
    if (!this.opts.scan) return [];
    const r = await this.opts.scan(t.officeId);
    if (!Array.isArray(r)) return [];
    const agent = targetAgent(t);
    return r
      .filter(isOpenConflict)
      .filter(
        (c) =>
          c.item === 'namespace' ||
          // S27-2: 저장소 설정이 role-guard를 약하게 함 → Claude pane만
          (c.key.startsWith('permission:settings:') && t.role.kind === 'claude') ||
          (c.item === 'permission' && (c.what.includes(agent) || c.what.includes(`\`${t.role.name}\``) || c.with.includes(`\`${t.role.name}\``))),
      );
  }

  async blockers(t: StartTarget): Promise<Msg[]> {
    return (await this.blockingConflicts(t))
      .map((c) => {
        const what = c.whatMsg ?? c.what;
        const w = c.withMsg ?? c.with;
        return c.code ? msg('pane.blockerCode', { code: c.code, what, with: w }) : msg('pane.blocker', { what, with: w });
      });
  }

  /** 훅을 붙여 띄운 담당 이름들 */
  guardedAgents(root: string): string[] {
    return [...(this.guarded.get(root) ?? [])].sort();
  }

  /** 이 역할 pane의 `--settings` 경로 (Claude + 훅이 있을 때) */
  settingsPath(t: Pick<StartTarget, 'root' | 'prefix' | 'role' | 'agent'>): string | undefined {
    return this.opts.guard && t.role.kind === 'claude' ? this.opts.guard.settingsPath(t.root, targetAgent(t)) : undefined;
  }

  async live(agent: string): Promise<boolean> {
    try {
      await this.opts.exec(['agent', 'get', agent], this.timeoutMs);
      return true;
    } catch (e) {
      if (e instanceof HerdrCallError && /not_found|unknown|no agent/i.test(`${e.code} ${e.message}`)) return false;
      throw e;
    }
  }

  /** 확인 창에 보여 줄 정확한 명령 (실행하지 않음; 충돌 점검은 한다) */
  async plan(t: StartTarget): Promise<PaneStartPlan> {
    const layout = await this.layout(t);
    const agent = targetAgent(t);
    const commands = [showCommand(layout.argv), showCommand(agentStartArgv(t.prefix, t.role, PLACEHOLDER, this.settingsPath(t), agent))];
    const blockersMsg = await this.blockers(t);
    if (await this.live(agent)) blockersMsg.unshift(msg('pane.alreadyRunning', { agent }));
    const plan: PaneStartPlan = {
      agent,
      tab: { label: t.prefix, exists: layout.kind === 'split', ...(layout.kind === 'split' ? { tabId: layout.tab.tabId } : {}) },
      commands,
      commandsMsg: commands.map(commandMsg),
      cwd: t.root,
      blockers: blockersMsg.map(koText),
      blockersMsg,
    };
    if (t.role.kind === 'claude') plan.permissionMode = 'default';
    return plan;
  }

  /**
   * 워크스페이스가 아직 없다 (헤드리스 `herdr server`, TUI를 한 번도 안 염 — M9): 저장소 폴더로 하나 만들고 첫 탭 이름을 접두사로.
   * 만든 워크스페이스의 첫 pane을 돌려준다
   */
  private async createWorkspace(t: StartTarget, signal?: AbortSignal): Promise<string | undefined> {
    const out = await this.opts.exec(['workspace', 'create', '--cwd', t.root, '--label', t.prefix, '--no-focus'], this.timeoutMs, signal);
    const j = JSON.parse(out) as unknown;
    const tab = isRecord(j) && isRecord(j.result) && isRecord(j.result.tab) ? str(j.result.tab.tab_id) : undefined;
    if (tab) await this.opts.exec(['tab', 'rename', tab, t.prefix], this.timeoutMs, signal).catch(() => undefined);
    return createdPaneId(out);
  }

  /** 시작에 실패한 새 pane을 닫는다 (다시 시도할 때 빈 pane이 쌓이지 않게 — N1). 닫기 실패는 무시 */
  private async closePane(paneId: string): Promise<void> {
    await this.opts.exec(['pane', 'close', paneId], this.timeoutMs).catch(() => undefined);
  }

  /** 실제로 띄운다. 막는 충돌이 있거나 이미 떠 있으면 409. signal = 사용자가 취소 (N3) */
  async start(t: StartTarget, signal?: AbortSignal): Promise<PaneStartResult | OmaError> {
    const agent = targetAgent(t);
    try {
      if (await this.live(agent)) return omaError(409, msg('pane.alreadyRunning', { agent }));
    } catch (e) {
      return omaError(herdrNotRunning(e) ? 503 : 502, msg('role.herdrReadFailed', { error: herdrErrorMsg(e) }));
    }
    const blockers = await this.blockers(t);
    if (blockers.length) return omaError(409, msg('pane.resolveFirst', { list: joinSlash(blockers) }));
    // role-guard 훅 준비 (실패 닫힘: 못 하면 띄우지 않는다 — pane을 만들기 전에)
    let settings: string | undefined;
    if (this.opts.guard && t.role.kind === 'claude') {
      try {
        settings = await this.opts.guard.prepare(t.root, t.prefix, t.role, agent);
      } catch (e) {
        return omaError(500, msg('pane.guardFailed', { error: (e as Error).message.slice(0, 200) }));
      }
    }
    let paneId: string | undefined;
    try {
      const layout = await this.layout(t);
      try {
        paneId = createdPaneId(await this.opts.exec(layout.argv, this.timeoutMs, signal));
      } catch (e) {
        if (!(e instanceof HerdrCallError && e.code === 'workspace_not_found')) throw e;
        paneId = await this.createWorkspace(t, signal);
      }
    } catch (e) {
      return omaError(herdrNotRunning(e) ? 503 : 502, msg('pane.createFailed', { error: herdrErrorMsg(e) }));
    }
    if (!paneId) return omaError(502, msg('pane.noPaneId'));
    try {
      const mark = () => {
        if (!settings) return;
        const set = this.guarded.get(t.root) ?? new Set<string>();
        set.add(agent);
        this.guarded.set(t.root, set);
      };
      try {
        await this.opts.exec(agentStartArgv(t.prefix, t.role, paneId, settings, agent), AGENT_START_TIMEOUT_MS + 10_000, signal);
      } finally {
        mark(); // 승인 화면에서 멈춰도 그 pane은 훅을 단 채로 떠 있다
      }
      const started = msg('pane.started', { agent, pane: paneId });
      return { agent, paneId, state: 'ready', message: koText(started), messageMsg: started };
    } catch (e) {
      // 승인 화면(폴더 신뢰 등)에서 멈춤: 이름은 잡혀 있다. 승인은 사용자가 그 pane에서 직접
      if (e instanceof HerdrCallError && (e.code === 'agent_not_ready' || e.code === 'agent_blocked'))
        return { agent, paneId, state: 'trust-pending', message: TRUST_PENDING_MESSAGE, messageMsg: msg('pane.trustPending') };
      // the pane is closed here, so the message doesn't name it (qa-24 C2)
      await this.closePane(paneId);
      const timedOut = e instanceof HerdrCallError && e.code === 'timeout';
      return omaError(timedOut ? 504 : 502, timedOut ? msg('pane.startTimedOut', { agent, s: Math.round(AGENT_START_TIMEOUT_MS / 1000) }) : msg('pane.startFailed', { error: herdrErrorMsg(e, t.role.kind) }));
    }
  }
}
