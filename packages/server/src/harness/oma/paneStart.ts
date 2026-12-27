import { isOpenConflict, isWriteRole, TRUST_PENDING_MESSAGE, type Conflict, type PaneStartPlan, type PaneStartResult, type RoleDef } from '@oma/shared';
import { isRecord } from '../../adapters/summary.ts';
import { HerdrCallError, type HerdrExec } from '../runtime/dispatcher.ts';
import { OMA_DIR } from './config.ts';
import type { OmaError } from './service.ts';

/**
 * 역할 pane 띄우기 (D6, D26, plan-2 §6): 오피스 herdr 탭(라벨 = 접두사, 없으면 만든다)에 pane을 나누고
 * `herdr agent start <prefix>-<role>`. 폴더 신뢰 등 승인 화면에서 멈추면(agent_not_ready) 사용자가 직접 승인한다 —
 * 앱은 그 화면에 키를 보내지 않는다 (send-keys를 부르는 코드 경로가 없다).
 */

export const AGENT_START_TIMEOUT_MS = 60_000;
const PLACEHOLDER = '<새 pane>';

/** 셸에 그대로 붙여 넣을 수 있게 */
export function shellQuote(s: string): string {
  return /^[\w@%+=:,./<>-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** 도구별 시작 인자 (`--` 뒤). codex 플래그는 D29에서 아직 실물 확인 전 */
export function agentArgs(role: RoleDef): string[] {
  if (role.kind === 'codex') {
    const args = ['--sandbox', role.permissions.write ? 'workspace-write' : 'read-only'];
    if (role.model) args.push('-m', role.model);
    return args;
  }
  const args = ['--append-system-prompt', `Follow ${OMA_DIR}/roles/${role.name}.md`, '--permission-mode', isWriteRole(role) ? 'auto' : 'default'];
  if (role.model) args.push('--model', role.model);
  return args;
}

/** `herdr agent start …` argv (herdr 다음부터) */
export function agentStartArgv(prefix: string, role: RoleDef, paneId: string): string[] {
  return ['agent', 'start', `${prefix}-${role.name}`, '--kind', role.kind, '--pane', paneId, '--timeout', String(AGENT_START_TIMEOUT_MS), '--', ...agentArgs(role)];
}

export const showCommand = (argv: readonly string[]) => ['herdr', ...argv].map((a) => (a === PLACEHOLDER ? a : shellQuote(a))).join(' ');

interface Tab {
  tabId: string;
  label: string;
  workspaceId?: string;
}
interface Pane {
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

/** pane 번호 순 (w1:p2 < w1:p10) */
const paneNo = (id: string) => Number(/p(\d+)$/.exec(id)?.[1] ?? 0);

export interface PaneStarterOptions {
  exec: HerdrExec;
  /** 충돌 점검 (이름 공간·권한) — 시작 전에 한 번 */
  scan?: (officeId: string) => Promise<Conflict[] | OmaError>;
  timeoutMs?: number;
}

export interface StartTarget {
  officeId: string;
  root: string;
  prefix: string;
  role: RoleDef;
}

type Layout = { kind: 'create'; argv: string[] } | { kind: 'split'; argv: string[]; tab: Tab };

export class PaneStarter {
  private readonly timeoutMs: number;
  constructor(private readonly opts: PaneStarterOptions) {
    this.timeoutMs = opts.timeoutMs ?? 10_000;
  }

  /** 오피스 탭이 있으면 그 탭의 마지막 pane을 나누고(pane 1개면 오른쪽, 아니면 아래), 없으면 탭을 만든다 */
  private async layout(t: StartTarget): Promise<Layout> {
    const tab = parseTabs(await this.opts.exec(['tab', 'list'], this.timeoutMs)).find((x) => x.label === t.prefix);
    if (!tab) return { kind: 'create', argv: ['tab', 'create', '--label', t.prefix, '--cwd', t.root, '--no-focus'] };
    const panes = parsePanes(await this.opts.exec(['pane', 'list', ...(tab.workspaceId ? ['--workspace', tab.workspaceId] : [])], this.timeoutMs))
      .filter((p) => p.tabId === tab.tabId)
      .sort((a, b) => paneNo(a.paneId) - paneNo(b.paneId));
    const last = panes[panes.length - 1];
    if (!last) return { kind: 'create', argv: ['tab', 'create', '--label', t.prefix, '--cwd', t.root, '--no-focus'] };
    return { kind: 'split', tab, argv: ['pane', 'split', last.paneId, '--direction', panes.length === 1 ? 'right' : 'down', '--cwd', t.root, '--no-focus'] };
  }

  /** 열린 충돌 중 이 역할 시작을 막는 것 (이름 공간 전부, 이 역할·pane을 말하는 권한 항목) */
  private async blockers(t: StartTarget): Promise<string[]> {
    if (!this.opts.scan) return [];
    const r = await this.opts.scan(t.officeId);
    if (!Array.isArray(r)) return [];
    const agent = `${t.prefix}-${t.role.name}`;
    return r
      .filter(isOpenConflict)
      .filter((c) => c.item === 'namespace' || (c.item === 'permission' && (c.what.includes(agent) || c.what.includes(`\`${t.role.name}\``) || c.with.includes(`\`${t.role.name}\``))))
      .map((c) => `${c.code ? `${c.code} ` : ''}${c.what} ↔ ${c.with}`);
  }

  private async live(agent: string): Promise<boolean> {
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
    const agent = `${t.prefix}-${t.role.name}`;
    const plan: PaneStartPlan = {
      agent,
      tab: { label: t.prefix, exists: layout.kind === 'split', ...(layout.kind === 'split' ? { tabId: layout.tab.tabId } : {}) },
      commands: [showCommand(layout.argv), showCommand(agentStartArgv(t.prefix, t.role, PLACEHOLDER))],
      cwd: t.root,
      blockers: await this.blockers(t),
    };
    if (t.role.kind === 'claude') plan.permissionMode = isWriteRole(t.role) ? 'auto' : 'default';
    if (await this.live(agent)) plan.blockers.unshift(`herdr 에이전트 \`${agent}\`가 이미 떠 있습니다`);
    return plan;
  }

  /** 실제로 띄운다. 막는 충돌이 있거나 이미 떠 있으면 409 */
  async start(t: StartTarget): Promise<PaneStartResult | OmaError> {
    const agent = `${t.prefix}-${t.role.name}`;
    if (await this.live(agent)) return { error: `herdr 에이전트 '${agent}'가 이미 떠 있습니다`, status: 409 };
    const blockers = await this.blockers(t);
    if (blockers.length) return { error: `충돌을 먼저 해결하세요: ${blockers.join(' / ')}`, status: 409 };
    const layout = await this.layout(t);
    let paneId: string | undefined;
    try {
      paneId = createdPaneId(await this.opts.exec(layout.argv, this.timeoutMs));
    } catch (e) {
      return { error: `pane을 만들지 못했습니다: ${(e as Error).message}`, status: 502 };
    }
    if (!paneId) return { error: 'herdr가 새 pane id를 돌려주지 않았습니다', status: 502 };
    try {
      await this.opts.exec(agentStartArgv(t.prefix, t.role, paneId), AGENT_START_TIMEOUT_MS + 10_000);
      return { agent, paneId, state: 'ready', message: `${agent}를 띄웠습니다 (pane ${paneId})` };
    } catch (e) {
      // 승인 화면(폴더 신뢰 등)에서 멈춤: 이름은 잡혀 있다. 승인은 사용자가 그 pane에서 직접
      if (e instanceof HerdrCallError && (e.code === 'agent_not_ready' || e.code === 'agent_blocked'))
        return { agent, paneId, state: 'trust-pending', message: TRUST_PENDING_MESSAGE };
      return { error: `에이전트를 시작하지 못했습니다 (pane ${paneId}): ${(e as Error).message}`, status: 502 };
    }
  }
}
