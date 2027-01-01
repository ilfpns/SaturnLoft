import { AUTO_START_MAX_PANES, ROLE_MAX_PANES, koText, resultFormatText, msg, type AutoStartAgent, type AutoStartPlace, type AutoStartPlan, type AutoStartPlanItem, type AutoStartStatus, type Msg, type PaneStartResult, type RoleDef, type RoleScaleAsk, type RoleScaleDown, type SummaryLang, type TeamCheckView } from '@oma/shared';
import { isRoleAgent, OMA_DIR, type HerdrPane } from '@oma/harness-core';
import { HerdrDispatcher, judgeScreen, SCREEN_LINES, TASKS_DIR, type AutoStartNote, type AutoStartPort, type HerdrExec, type ScreenVerdict } from '@oma/harness-runtime';
import { agentStartArgv, commandMsg, herdrErrorMsg, herdrNotRunning, showCommand, type PaneStarter } from './paneStart.ts';
import { isOmaError, omaError, type OmaError } from './service.ts';
import { pendingRoles } from './teamTrust.ts';
import { Background } from '../../background.ts';

/**
 * 빠진 역할 자동 시작 (dev2-20, D49).
 * - 오피스마다 opt-in ("빠진 에이전트 자동 시작", 기본 꺼짐). 동의는 `~/.oh-my-agents/config.json`에만 — 저장소가 스스로 켤 수 없다.
 * - 처음에는 웹이 확인 창(만들 탭·pane, 이름, 종류, 명령, 승인 모드)을 보여 주고, 동의하면 띄운다. "이 오피스는 항상"이면 다음부터 바로.
 * - 배치: 오피스 탭(라벨 = 접두사)의 왼쪽에 lead(orchestrator), 나머지는 오른쪽 열에 쌓는다 (PaneStarter 레이아웃을 lead부터 차례로).
 * - 안전: 일반 승인 모드로만 띄운다(auto·bypass 없음). 폴더 신뢰 화면은 절대 대신 승인하지 않는다 — 사용자가 그 pane에서.
 *   한 번에 최대 maxPanes개. 예산 멈춤·레이트리밋 중인 종류는 띄우지 않는다.
 * - 핸드셰이크: 준비되면 역할 파일로 만든 짧은 첫 메시지(누구인지, 역할 파일, 결과 형식)를 보내고, 받은 뒤 쉬면 "연결됨".
 *   연결 전에는 런타임이 그 담당에게 배정하지 않는다 (AutoStartPort.pending). 연결되면 런타임을 깨워 기다리던 Task를 보낸다.
 * - codex: 핸드셰이크를 저절로 보내지 않는다 — 사용자가 "에이전트 준비됨"을 눌러야 (confirm, sec-10 S10-2).
 *   herdr가 Codex의 폴더 신뢰 화면을 idle로 보고하면 핸드셰이크의 Enter가 신뢰를 승인할 수 있다 (확인되지 않음 → 클릭을 요구).
 * - 화면 확인 (qa-23 M1): herdr는 Claude의 로그인·첫 실행 화면도 idle로 본다. 그래서 핸드셰이크 전에 pane 화면을 읽어
 *   - 로그인·첫 실행·신뢰·권한 화면이면 보내지 않는다 ("터미널에서 기다려요" + 터미널 열기). 화면이 바뀌면 poll이 다시 본다.
 *   - 입력 대기 표시가 보이면(긍정 신호) 보낸다. 둘 다 아니면 readyWaitMs까지 다시 보고, 그래도 모르면 "에이전트 준비됨" 클릭을 기다린다.
 *   - 클릭해도 화면이 로그인·신뢰 화면이면 보내지 않는다 (409).
 */

export interface AutoStartInfo {
  root: string;
  prefix: string;
  roles: RoleDef[];
}

/** 런타임에서 읽는 것 (없으면 런타임이 아직 없음) */
export interface AutoStartRuntimeView {
  /** 대기 중(queued)인 Task들의 역할 */
  needed: string[];
  budgetStop: boolean;
  /** 레이트리밋 쿨다운 중인 종류 */
  limitedKinds: ReadonlySet<string>;
  /** false = 작업용 사본(worktree)이 없어 쓰기 Task가 하나씩 (pane을 늘려도 소용없다, dev2-46) */
  parallel?: boolean;
  /** 지금 Task를 맡은 herdr 이름 (닫지 않는다) */
  busyAgents?: ReadonlySet<string>;
}

export interface AutoStartSettings {
  get(root: string): Promise<boolean>;
  set(root: string, on: boolean): Promise<void>;
}

/** D78 (dev-79): the approved team per repo (TeamTrust). When given, it replaces `settings` as the consent */
export interface AutoStartTeam {
  check(info: AutoStartInfo): Promise<TeamCheckView>;
  /** keep = roles held by role-trust: their part is decided on that card (dev3-55) */
  approve(info: AutoStartInfo, keep?: readonly string[]): Promise<unknown>;
  forget(root: string): Promise<void>;
  /** dev2-46: this role is in the approved team as it is now (TeamTrust.roleApproved) */
  roleApproved?(info: AutoStartInfo, role: string): Promise<boolean>;
  /** dev3-57: the user OK'd this role for one more pane (TeamTrust.approveRole: not the team approval) */
  approveRole?(info: AutoStartInfo, role: string): Promise<boolean>;
}

export interface AutoStarterOptions {
  /** herdr CLI (없으면 자동 시작 불가 → 웹은 복사할 명령 안내) */
  exec: HerdrExec | undefined;
  starter: PaneStarter | undefined;
  info: (officeId: string) => Promise<AutoStartInfo | OmaError>;
  settings: AutoStartSettings;
  /** D78: approved-team records (same store as the consent). With it, a matching team reconnects without asking */
  team?: AutoStartTeam;
  /**
   * sec-33 S33-1: a role whose file changed outside the app and isn't accepted yet (role-trust hold, D92). Starting without the
   * user (reconnect / consented kick) skips it — its new pane would be told to read and follow the unreviewed file
   */
  roleHeld?: (root: string, role: string) => Promise<boolean>;
  /** dev3-57: the user saw the changed role file on the "한 명 더" confirm and started it → accept that file (role-trust only) */
  acceptRoleFile?: (root: string, role: string) => Promise<unknown>;
  /** the approved team was reconnected by itself (server start / takeover) → the web says so with [Stop] */
  onReconnect?: (officeId: string) => void;
  /** 다른 살아 있는 서버가 이 오피스의 `.oma/lock`을 잡고 있으면 그 잠금 (qa-23 M4: 그동안 pane을 띄우지 않는다) */
  heldBy?: (officeId: string) => Promise<{ pid: number; host: string } | undefined>;
  /** 사용자 앱 화면 언어 (핸드셰이크의 요약 언어, dev-70). 없으면 en */
  summaryLang?: () => Promise<SummaryLang>;
  runtime: (officeId: string) => AutoStartRuntimeView | undefined;
  /** "한 명 더"로 같은 역할 pane을 하나 더 띄웠다 (→ Master 대화의 "에이전트 추가" 줄·초록 테두리, dev2-46) */
  onScaled?: (officeId: string, agent: string, role: RoleDef) => void;
  /** 상태가 바뀜 (→ 런타임 tick: Task 알림 갱신, 연결되면 배정) */
  onChange?: (officeId: string) => void;
  maxPanes?: number;
  /** 신뢰 대기·핸드셰이크 점검 주기 (0 = 타이머 없음, 테스트는 poll()을 직접) */
  pollMs?: number;
  /** 메시지를 보낸 뒤 working을 못 봤어도 이만큼 지나 idle이면 받은 것으로 본다 */
  settleMs?: number;
  /** 자동(동의함) 모드에서 같은 오피스를 다시 시도하는 최소 간격 */
  retryMs?: number;
  /** 화면에 입력 대기 표시가 안 보일 때 다시 보는 시간. 지나면 "에이전트 준비됨" 클릭을 기다린다 */
  readyWaitMs?: number;
  now?: () => number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

interface OfficeState {
  prefix: string;
  agents: Map<string, AutoStartAgent>;
  /** 핸드셰이크를 보낸 시각 */
  sentAt: Map<string, number>;
  /** 핸드셰이크 뒤 working/blocked를 봤다 (= 메시지를 읽기 시작) */
  sawWork: Set<string>;
  /** 지켜보던 담당이 herdr 목록에서 처음 안 보인 시각 (pane을 닫음 → 잠시 뒤 잊는다, qa-10 P2-7) */
  goneAt: Map<string, number>;
  /** 화면이 준비 표시도, 사람 할 일도 아닌 상태로 처음 보인 시각 (M1) */
  unknownSince: Map<string, number>;
  running: boolean;
  lastKick: number;
  /** dev3-52: the last consent check found the approved team changed (D78) — auto-start waits for the user's approval */
  teamBlocked?: boolean;
}

const ONE_LINE = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

/** 역할 파일로 만든 첫 메시지 (영어, 한 줄 — 비밀 없음: 이름·경로·권한만) */
export function handshakeText({ agent, role, root, lang = 'en' }: { agent: string; role: RoleDef; root: string; lang?: SummaryLang }): string {
  const roleFile = `${root}/${OMA_DIR}/roles/${role.name}.md`;
  const task = `${TASKS_DIR}/${agent}--<N>`;
  const perms = [`write ${role.permissions.write ? 'yes' : 'no'}`, `git ${role.permissions.git}`];
  if (role.permissions.write && role.permissions.paths.length) perms.push(`paths ${role.permissions.paths.join(', ')}`);
  return ONE_LINE(
    [
      `[SaturnLoft harness] Hello ${agent}: you are the "${role.name}" role${role.orchestrator ? ' (lead)' : ''} of this repository (${root}).`,
      `Your role file is ${roleFile} — read it now and follow it. Permissions from it: ${perms.join('; ')}.`,
      `You are connected to SaturnLoft's harness. It will send you one line like "Read and do ${task}.md"; do exactly that task.`,
      resultFormatText(`${task}-result.md`, role.name, lang),
      `Do not start any work now. Reply with one line: "${agent} connected".`,
    ].join(' '),
  );
}

/** 새 pane 자리 (탭이 없으면 첫 칸이 새 탭, pane 1개면 오른쪽, 그다음은 오른쪽 열 아래로) */
export function placesFor(existingPanes: number | undefined, n: number): AutoStartPlace[] {
  const out: AutoStartPlace[] = [];
  let panes = existingPanes ?? 0;
  for (let i = 0; i < n; i++) {
    out.push(panes === 0 ? 'tab' : panes === 1 ? 'right' : 'below');
    panes++;
  }
  return out;
}

/** 핸드셰이크 전에 사용자의 "에이전트 준비됨" 클릭이 필요한 종류 (sec-10 S10-2) */
export const needsReadyClick = (kind: RoleDef['kind']): boolean => kind === 'codex';

const NEED_KEY = { login: 'auto.need.login', 'first-run': 'auto.need.firstRun', trust: 'auto.need.trust', permission: 'auto.need.permission' } as const;

/** 사용자 클릭을 기다리는 신뢰 대기 (poll이 저절로 핸드셰이크하지 않는다) */
const confirmWait = (base: AutoStartAgent): AutoStartAgent => {
  const why = msg('auto.confirmWait', { agent: base.agent });
  return { ...base, state: 'trust-pending', confirm: true, messageMsg: why, message: koText(why) };
};

/** lead(orchestrator) 먼저, 나머지는 역할 파일 순서 */
const leadFirst = (roles: readonly RoleDef[]) => [...roles].sort((a, b) => Number(b.orchestrator) - Number(a.orchestrator));

export class AutoStarter {
  private readonly offices = new Map<string, OfficeState>();
  /** 띄우는 중인 오피스 (확인 요청이 겹쳐도 한 번만 — 비동기 읽기 전에 동기로 잡는다) */
  private readonly claimed = new Set<string>();
  /** "에이전트 준비됨"을 처리 중인 담당 (두 번 눌러도 핸드셰이크는 한 번) */
  private readonly readying = new Set<string>();
  /** "한 명 더"를 처리 중인 오피스 (두 번 눌러도 하나만) */
  private readonly scaling = new Set<string>();
  /** 띄우는 중인 오피스의 취소 (N3: herdr agent start가 멈춰도 사용자가 끊을 수 있게) */
  private readonly aborts = new Map<string, AbortController>();
  private readonly maxPanes: number;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  /** dev-93: work started without waiting (handshake, start run, poll, kick), so close() can wait for it */
  private readonly bg: Background;

  constructor(private readonly opts: AutoStarterOptions) {
    this.maxPanes = opts.maxPanes ?? AUTO_START_MAX_PANES;
    this.bg = new Background((err) => opts.log?.('harness autostart background work failed', { error: err instanceof Error ? err.message : String(err) }));
    this.now = opts.now ?? Date.now;
  }

  private get herdr(): boolean {
    return !!this.opts.exec && !!this.opts.starter;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** dev-93: handshakes, starts and polls still running (the server's close waits for them, see `settleAll`) */
  get busy(): boolean {
    return this.bg.busy;
  }

  settle(deadline: number): Promise<void> {
    return this.bg.settle(deadline);
  }

  private office(officeId: string, prefix: string): OfficeState {
    let o = this.offices.get(officeId);
    if (!o || o.prefix !== prefix) {
      o = { prefix, agents: new Map(), sentAt: new Map(), sawWork: new Set(), goneAt: new Map(), unknownSince: new Map(), running: false, lastKick: 0 };
      this.offices.set(officeId, o);
    }
    return o;
  }

  private dispatcher(prefix: string): HerdrDispatcher {
    return new HerdrDispatcher({ prefix, exec: this.opts.exec! });
  }

  private set(officeId: string, o: OfficeState, a: AutoStartAgent): void {
    o.agents.set(a.agent, { ...a, at: this.now() });
    this.opts.onChange?.(officeId);
  }

  // ─── 런타임 쪽 (동기) ─────────────────────────

  /** 런타임에 넘기는 포트 (오피스·접두사마다) */
  port(officeId: string, prefix: string): AutoStartPort {
    return {
      missing: (role) => this.missing(officeId, prefix, role),
      pending: (name) => {
        const a = this.offices.get(officeId)?.agents.get(name);
        return a && (a.state === 'starting' || a.state === 'trust-pending' || a.state === 'handshake') ? noteOf(a) : undefined;
      },
    };
  }

  private missing(officeId: string, prefix: string, role: RoleDef): AutoStartNote | undefined {
    const o = this.office(officeId, prefix);
    const name = `${prefix}-${role.name}`;
    const a = o.agents.get(name);
    if (a && a.state !== 'connected') return noteOf(a);
    // 연결됐던 담당이 사라졌다 → 다시 띄울 수 있게 잊는다
    if (a) o.agents.delete(name);
    if (this.herdr) this.bg.run(this.kick(officeId));
    // dev3-52 (qa-31 #8): auto-start is on but waits for the team change to be approved — say that, not "no agent for role"
    if (this.herdr && o.teamBlocked) return { attention: 'no-agent-for-role', reason: msg('task.roleNeedsApproval', { role: role.name, name }) };
    return undefined;
  }

  /** dev3-55: roles whose file waits on a role-trust card — a team approval never decides their change */
  private async heldRoles(info: AutoStartInfo): Promise<string[]> {
    if (!this.opts.roleHeld) return [];
    const held = await Promise.all(info.roles.map((r) => this.opts.roleHeld!(info.root, r.name).catch(() => false)));
    return info.roles.filter((_, i) => held[i]).map((r) => r.name);
  }

  /** dev3-54 (qa-33 B1): roles/:name/start asks this — a role held by a pending team change doesn't start */
  async teamHolds(officeId: string, role: string): Promise<boolean> {
    const info = await this.opts.info(officeId).catch(() => undefined);
    if (!info || isOmaError(info)) return false;
    return !!(await this.teamChange(info))?.includes(role);
  }

  /** dev3-54: the roles held by a pending D78 change (another repo / prefix → all of them), or undefined when nothing is pending */
  private async teamChange(info: AutoStartInfo): Promise<string[] | undefined> {
    if (!this.opts.team) return undefined;
    const view = await this.opts.team.check(info).catch(() => undefined);
    if (!view || (view.state !== 'changed' && view.state !== 'repo-changed')) return undefined;
    const roles = pendingRoles(view, info.roles.map((r) => r.name));
    return roles.length ? roles : undefined;
  }

  /** dev3-52: the user changed the team in the app (roles editor) and the record followed — try starting again now */
  teamApproved(officeId: string): void {
    const o = this.offices.get(officeId);
    if (o) o.lastKick = 0;
    if (this.herdr) this.bg.run(this.kick(officeId).then(() => this.opts.onChange?.(officeId)));
  }

  /** consent = the approved team still matches (D78), or the plain per-repo flag when no TeamTrust is wired */
  private async consent(info: AutoStartInfo, o?: OfficeState): Promise<boolean> {
    if (this.opts.team) {
      const view = await this.opts.team.check(info).catch(() => ({ state: 'none' as const }));
      let ok = view.state === 'ok';
      // dev3-55: a change only in roles held by role-trust is decided on that card (and those roles never start meanwhile)
      if (view.state === 'changed') {
        const pending = pendingRoles(view, info.roles.map((r) => r.name));
        const held = await this.heldRoles(info);
        ok = pending.length > 0 && pending.every((r) => held.includes(r));
      }
      if (o) o.teamBlocked = !ok && (view.state === 'changed' || view.state === 'repo-changed');
      return ok;
    }
    return this.opts.settings.get(info.root).catch(() => false);
  }

  /** 동의한 오피스면 빠진 역할을 띄운다 (너무 자주는 아니게). Returns whether it started agents */
  private async kick(officeId: string): Promise<boolean> {
    const info = await this.opts.info(officeId).catch(() => undefined);
    if (!info || isOmaError(info)) return false;
    const o = this.office(officeId, info.prefix);
    if (this.claimed.has(officeId) || this.now() - o.lastKick < (this.opts.retryMs ?? 30_000)) return false;
    o.lastKick = this.now();
    const wasBlocked = !!o.teamBlocked;
    const ok = await this.consent(info, o);
    // the waiting tasks' reason depends on it (dev3-52) → let the runtime look again when it flips
    if (!!o.teamBlocked !== wasBlocked) this.opts.onChange?.(officeId);
    if (!ok) return false;
    if (await this.lockedOut(officeId)) return false;
    if (this.claimed.has(officeId)) return false;
    this.claimed.add(officeId);
    // sec-33 S33-1: never start a held role without the user
    const held = this.opts.roleHeld ? await Promise.all(info.roles.map((r) => this.opts.roleHeld!(info.root, r.name).catch(() => true))) : [];
    const startable: AutoStartInfo = held.some(Boolean) ? { ...info, roles: info.roles.filter((_, i) => !held[i]) } : info;
    if (startable !== info) this.opts.log?.('harness autostart skips roles changed outside the app', { office: officeId, roles: info.roles.filter((_, i) => held[i]).map((r) => r.name) });
    const plan = await this.planFor(officeId, startable).catch((e: Error) => {
      this.opts.log?.('harness autostart plan failed', { office: officeId, err: e.message });
      return undefined;
    });
    if (!plan || !plan.items.length || plan.blockers.length) {
      if (plan?.blockers.length) this.opts.log?.('harness autostart blocked', { office: officeId, blockers: plan.blockers });
      this.claimed.delete(officeId);
      return false;
    }
    this.opts.log?.('harness autostart (consented)', { office: officeId, agents: plan.items.map((i) => i.agent) });
    this.bg.run(this.run(officeId, startable, plan.items));
    return true;
  }

  /**
   * D78: the office's runtime just started (server start, restart, takeover). If the approved team still matches, start the
   * missing agents now — no wizard, no consent dialog — and tell the web ("reconnected [Stop]"). New panes still wait at
   * their folder-trust screen for the user: the handshake never types into a trust / login screen (qa-23 M1)
   */
  async reconnect(officeId: string): Promise<boolean> {
    if (!this.herdr || !this.opts.team) return false;
    const info = await this.opts.info(officeId).catch(() => undefined);
    if (!info || isOmaError(info)) return false;
    this.office(officeId, info.prefix).lastKick = 0;
    const started = await this.kick(officeId);
    if (started) {
      this.opts.log?.('harness team reconnected without asking (D78)', { office: officeId });
      this.opts.onReconnect?.(officeId);
    }
    return started;
  }

  /** [Reconnect as it is] after the team changed (only weaker changes ask): approve the team as it is now, then start */
  async approveTeam(officeId: string): Promise<AutoStartStatus | OmaError> {
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    const locked = await this.lockedOut(officeId);
    if (locked) return locked;
    if (this.opts.team) await this.opts.team.approve(info, await this.heldRoles(info));
    else await this.opts.settings.set(info.root, true);
    this.office(officeId, info.prefix).lastKick = 0;
    if (this.herdr) await this.kick(officeId);
    this.opts.onChange?.(officeId);
    return this.status(officeId);
  }

  // ─── API ─────────────────────────

  private async liveAgents(prefix: string): Promise<HerdrPane[]> {
    return this.dispatcher(prefix).list();
  }

  /** herdr에 담당이 하나도 없는 역할 (lead 먼저) */
  private missingRoles(info: AutoStartInfo, live: readonly HerdrPane[]): RoleDef[] {
    const names = info.roles.map((r) => r.name);
    return leadFirst(info.roles).filter((r) => !live.some((p) => p.name && isRoleAgent(p.name, info.prefix, r.name, names)));
  }

  async status(officeId: string): Promise<AutoStartStatus | OmaError> {
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    const o = this.offices.get(officeId);
    const out: AutoStartStatus = {
      herdr: this.herdr,
      enabled: await this.consent(info),
      maxPanes: this.maxPanes,
      needed: [],
      agents: o && o.prefix === info.prefix ? [...o.agents.values()].map((a) => ({ ...a })) : [],
      ...(this.claimed.has(officeId) ? { starting: true } : {}),
    };
    if (this.opts.team) out.team = await this.opts.team.check(info).catch(() => ({ state: 'none' as const }));
    // dev3-55: changes of roles held by role-trust belong to that card (it approves both) — tell the D78 card to leave them out
    if (out.team?.state === 'changed' && this.opts.roleHeld) {
      const roles = [...new Set(out.team.changes.map((c) => c.role).filter(Boolean))];
      const held = await Promise.all(roles.map((r) => this.opts.roleHeld!(info.root, r).catch(() => false)));
      const covered = roles.filter((_, i) => held[i]);
      if (covered.length) out.roleTrust = covered;
    }
    const queued = new Set(this.opts.runtime(officeId)?.needed ?? []);
    if (this.herdr) {
      try {
        const live = await this.liveAgents(info.prefix);
        // a failed row stays until retried — or until that agent shows up in herdr (started by hand)
        if (o && o.prefix === info.prefix)
          for (const [k, a] of o.agents)
            if (a.state === 'failed' && live.some((p) => p.name === k)) {
              o.agents.delete(k);
              out.agents = out.agents.filter((x) => x.agent !== k);
            }
        out.needed = this.missingRoles(info, live)
          .filter((r) => queued.has(r.name))
          .map((r) => r.name);
      } catch (e) {
        // herdr 서버가 꺼져 있으면 "연결됨"으로 보이지 않게 알린다 (M2)
        out.herdrDown = herdrNotRunning(e) ? 'not-running' : 'error';
        this.opts.log?.('harness autostart status: herdr list failed', { office: officeId, err: (e as Error).message });
      }
    }
    return out;
  }

  /** M4: 잠금을 다른 서버가 잡고 있으면 409 */
  private async lockedOut(officeId: string): Promise<OmaError | undefined> {
    const held = await this.opts.heldBy?.(officeId).catch(() => undefined);
    return held ? omaError(409, msg('lock.heldBy', { pid: held.pid, host: held.host })) : undefined;
  }

  async plan(officeId: string): Promise<AutoStartPlan | OmaError> {
    if (!this.herdr) return omaError(503, msg('role.noHerdr'));
    const locked = await this.lockedOut(officeId);
    if (locked) return locked;
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    try {
      return await this.planFor(officeId, info);
    } catch (e) {
      return omaError(502, msg('role.herdrReadFailed', { error: herdrErrorMsg(e) }));
    }
  }

  /**
   * 띄울 역할(lead 먼저, 최대 maxPanes)과 자리·명령. 실행하지 않는다.
   * 대기 중인 Task가 필요로 하는 역할만 (N4: Task 하나에 팀 전체를 띄우지 않는다). 기다리는 Task가 없으면 빠진 역할 전부.
   * only = 그 역할만 (실패한 줄의 "다시 시도")
   */
  private async planFor(officeId: string, info: AutoStartInfo, only?: readonly string[]): Promise<AutoStartPlan> {
    const starter = this.opts.starter!;
    const view = this.opts.runtime(officeId);
    const allMissing = this.missingRoles(info, await this.liveAgents(info.prefix));
    const want = only?.length ? new Set(only) : new Set(view?.needed ?? []);
    const needed = allMissing.filter((r) => want.has(r.name));
    const missing = only?.length || needed.length ? needed : allMissing;
    // 레이트리밋 중인 종류는 이번에 띄우지 않는다 (deferred)
    const limited = missing.filter((r) => view?.limitedKinds.has(r.kind));
    const startable = missing.filter((r) => !view?.limitedKinds.has(r.kind));
    const now = startable.slice(0, this.maxPanes);
    const tab = await starter.officeTab(info.prefix);
    const places = placesFor(tab?.panes.length, now.length);
    const items: AutoStartPlanItem[] = now.map((role, i) => {
      const argv = agentStartArgv(info.prefix, role, koText(msg('ph.newPane')), starter.settingsPath({ root: info.root, prefix: info.prefix, role }));
      const command = showCommand(argv);
      const item: AutoStartPlanItem = { role: role.name, agent: `${info.prefix}-${role.name}`, kind: role.kind, orchestrator: role.orchestrator, place: places[i]!, command, commandMsg: commandMsg(command) };
      if (role.kind === 'claude') item.permissionMode = 'default';
      return item;
    });
    const blockersMsg: Msg[] = [];
    const blockerActions: NonNullable<AutoStartPlan['blockerActions']> = [];
    if (view?.budgetStop) blockersMsg.push(msg('auto.budgetStop'));
    const seen = new Set<string>();
    for (const role of now) {
      for (const c of await starter.blockingConflicts({ officeId, root: info.root, prefix: info.prefix, role })) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        const what = c.whatMsg ?? c.what;
        const w = c.withMsg ?? c.with;
        blockersMsg.push(c.code ? msg('pane.blockerCode', { code: c.code, what, with: w }) : msg('pane.blocker', { what, with: w }));
        if (c.actions.length) blockerActions.push({ conflictId: c.id, ...(c.code ? { code: c.code } : {}), what: c.what, ...(c.whatMsg ? { whatMsg: c.whatMsg } : {}), actions: c.actions });
      }
    }
    // dev3-54 (qa-33 B1): roles that got more power since the team was approved start only after the user approves that change
    const team = this.opts.team ? await this.opts.team.check(info).catch(() => undefined) : undefined;
    const pending = team ? pendingRoles(team, now.map((r) => r.name)) : [];
    return {
      tab: { label: info.prefix, exists: !!tab?.panes.length },
      cwd: info.root,
      items,
      ...(team && pending.length ? { teamPending: { roles: pending, team } } : {}),
      deferred: [...startable.slice(this.maxPanes), ...limited].map((r) => r.name),
      maxPanes: this.maxPanes,
      blockers: blockersMsg.map(koText),
      blockersMsg,
      ...(blockerActions.length ? { blockerActions } : {}),
    };
  }

  /** 확인 창에서 동의 → 띄우기 시작 (백그라운드, 웹은 status를 다시 읽는다). always면 이 오피스는 다음부터 묻지 않는다 */
  async start(officeId: string, body: unknown): Promise<AutoStartStatus | OmaError> {
    if (!this.herdr) return omaError(503, msg('role.noHerdr'));
    if (this.claimed.has(officeId)) return omaError(409, msg('auto.busy'));
    this.claimed.add(officeId); // 응답 전에 잡아 둔다 (두 번 눌러도 한 번만)
    let launched = false;
    try {
      const locked = await this.lockedOut(officeId);
      if (locked) return locked;
      const info = await this.opts.info(officeId);
      if (isOmaError(info)) return info;
      const o = this.office(officeId, info.prefix);
      const only = isRecord(body) && Array.isArray(body.roles) ? body.roles.filter((x): x is string => typeof x === 'string').slice(0, 20) : undefined;
      let plan: AutoStartPlan;
      try {
        plan = await this.planFor(officeId, info, only);
      } catch (e) {
        return omaError(502, msg('role.herdrReadFailed', { error: herdrErrorMsg(e) }));
      }
      if (plan.blockersMsg?.length) return omaError(409, msg('pane.resolveFirst', { list: plan.blockersMsg.slice(1).reduce<Msg>((a, b) => msg('join.slash', { a, b }), plan.blockersMsg[0]!) }));
      if (!plan.items.length) return omaError(409, msg('auto.nothing'));
      const always = isRecord(body) && body.always === true;
      // dev3-54 (qa-33 B1): never approve a team change the user wasn't shown. With a D78 change pending, a widened role
      // starts (and "always" approves the team) only with `approveTeam: true` — the dialog that listed "Newly allowed: …"
      const changed = await this.teamChange(info);
      if (changed) {
        const approveTeam = isRecord(body) && body.approveTeam === true;
        if (approveTeam) await this.opts.team!.approve(info, await this.heldRoles(info));
        else if (plan.teamPending || always) return omaError(409, msg('auto.teamPending', { roles: (plan.teamPending?.roles ?? changed).join(', ') }));
      } else if (always) {
        if (this.opts.team) await this.opts.team.approve(info, await this.heldRoles(info));
        else await this.opts.settings.set(info.root, true);
      }
      for (const it of plan.items) o.agents.delete(it.agent);
      launched = true;
      this.bg.run(this.run(officeId, info, plan.items));
      return this.status(officeId);
    } finally {
      if (!launched) this.claimed.delete(officeId);
    }
  }

  /** 띄우기 취소 (N3): 지금 기다리는 herdr 호출을 끊고, 남은 역할은 띄우지 않는다. 띄우는 중이 아니면 409 */
  async cancel(officeId: string): Promise<AutoStartStatus | OmaError> {
    const ac = this.aborts.get(officeId);
    if (!ac) return omaError(409, msg('auto.notStarting'));
    ac.abort();
    this.opts.log?.('harness autostart cancelled', { office: officeId });
    return this.status(officeId);
  }

  async setEnabled(officeId: string, body: unknown): Promise<AutoStartStatus | OmaError> {
    if (!isRecord(body) || typeof body.enabled !== 'boolean') return omaError(400, msg('val.bool', { field: 'enabled' }));
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    // dev3-54: turning it on approves the team as it is — not while a change the user hasn't seen is pending
    const changed = body.enabled && body.approveTeam !== true ? await this.teamChange(info) : undefined;
    if (changed) return omaError(409, msg('auto.teamPending', { roles: changed.join(', ') }));
    if (this.opts.team) await (body.enabled ? this.opts.team.approve(info, await this.heldRoles(info)) : this.opts.team.forget(info.root));
    else await this.opts.settings.set(info.root, body.enabled);
    const o = this.office(officeId, info.prefix);
    o.lastKick = 0;
    // 다시 켜면 지난 실패도 다시 시도
    if (body.enabled) for (const [k, a] of o.agents) if (a.state === 'failed') o.agents.delete(k);
    this.opts.onChange?.(officeId);
    return this.status(officeId);
  }

  /** herdr에서 그 담당 pane으로 옮긴다 (키는 보내지 않는다 — 화면 전환만) */
  async focus(officeId: string, body: unknown): Promise<{ ok: true } | OmaError> {
    if (!this.herdr) return omaError(503, msg('role.noHerdr'));
    const agent = isRecord(body) && typeof body.agent === 'string' ? body.agent : '';
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    const d = this.dispatcher(info.prefix);
    if (!d.owns(agent) || !/^[a-z0-9][a-z0-9._-]*$/.test(agent)) return omaError(400, msg('auto.unknownAgent', { agent: agent.slice(0, 80) }));
    try {
      await this.opts.exec!(['agent', 'focus', agent], 10_000);
      return { ok: true };
    } catch {
      return omaError(502, msg('auto.focusFailed', { tab: info.prefix, agent }));
    }
  }

  /** 역할 탭에서 손으로 띄운 담당도 같은 핸드셰이크를 받는다 */
  adopt(officeId: string, prefix: string, role: RoleDef, root: string, r: PaneStartResult): void {
    const o = this.office(officeId, prefix);
    const base: AutoStartAgent = { role: role.name, agent: r.agent, kind: role.kind, ...(r.paneId ? { paneId: r.paneId } : {}), state: 'starting', at: this.now() };
    if (needsReadyClick(role.kind)) this.set(officeId, o, confirmWait(base));
    else if (r.state === 'trust-pending') {
      this.set(officeId, o, { ...base, state: 'trust-pending', messageMsg: msg('auto.trustWait', { agent: r.agent }), message: koText(msg('auto.trustWait', { agent: r.agent })) });
      this.ensureTimer();
    } else this.bg.run(this.handshake(officeId, o, base, role, root));
  }

  // ─── "한 명 더" (dev2-46) ─────────────────────────

  /** 이 역할의 담당 이름 → 살아 있음·띄우는 중 (실패한 줄은 빈 자리) */
  private roleAgents(o: OfficeState, info: AutoStartInfo, role: RoleDef, live: readonly HerdrPane[]): Set<string> {
    const names = info.roles.map((r) => r.name);
    const out = new Set(live.flatMap((p) => (p.name && isRoleAgent(p.name, info.prefix, role.name, names) ? [p.name] : [])));
    for (const a of o.agents.values()) if (a.role === role.name && a.state !== 'failed') out.add(a.agent);
    return out;
  }

  /**
   * 승인된 쓰기 역할에 pane 하나 더: `<prefix>-<role>-N` (N = 2..ROLE_MAX_PANES 중 빈 번호). 역할 탭 "띄우기"와 같은 길
   * (PaneStarter: 일반 승인 모드, role-guard 훅, 충돌 점검) + 같은 핸드셰이크. 팀 기록은 바꾸지 않는다 (역할이 늘지 않음)
   */
  async scale(officeId: string, name: string, opts: { approve?: boolean } = {}): Promise<PaneStartResult | RoleScaleAsk | OmaError> {
    if (!this.herdr) return omaError(503, msg('role.noHerdr'));
    const locked = await this.lockedOut(officeId);
    if (locked) return locked;
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    const role = info.roles.find((r) => r.name === name);
    if (!role) return omaError(404, msg('role.missingOrBroken', { name: name.slice(0, 80) }));
    if (role.orchestrator || !role.permissions.write) return omaError(400, msg('scale.notWrite'));
    if (this.opts.runtime(officeId)?.parallel === false) return omaError(409, msg('scale.serial'));
    const approved = this.opts.team
      ? !!this.opts.team.roleApproved && (await this.opts.team.roleApproved(info, role.name).catch(() => false))
      : await this.opts.settings.get(info.root).catch(() => false);
    const held = this.opts.roleHeld ? await this.opts.roleHeld(info.root, role.name).catch(() => true) : false;
    // dev3-57: never a dead end. Without the user's OK the web asks "한 명 더 띄울까요?" in place; [띄우기] sends approve, which
    // OKs exactly this role as it is now (not the team) and accepts its file if it changed outside the app. The role file was
    // parsed and checked to get here (a broken one is 404 above); the new pane starts like any other (no bypass, no auto trust)
    if (!approved || held) {
      if (!opts.approve) {
        // qa-40 c1: the question is a normal answer (200), not a 403 the browser logs as an error
        const m = msg(held ? 'scale.roleChanged' : 'scale.notApproved', { role: role.name, agent: `${info.prefix}-${role.name}` });
        return { ask: m.code as RoleScaleAsk['ask'], message: koText(m), messageMsg: m };
      }
      if (!approved && !(this.opts.team?.approveRole && (await this.opts.team.approveRole(info, role.name).catch(() => false)))) return omaError(403, msg('scale.notApproved', { role: role.name, agent: `${info.prefix}-${role.name}` }));
      if (held) await this.opts.acceptRoleFile?.(info.root, role.name);
      this.opts.log?.('harness role OK for one more', { office: officeId, role: role.name, fileAccepted: held });
    }
    if (this.scaling.has(officeId) || this.claimed.has(officeId)) return omaError(409, msg('auto.busy'));
    this.scaling.add(officeId);
    try {
      let live: HerdrPane[];
      try {
        live = await this.liveAgents(info.prefix);
      } catch (e) {
        return omaError(herdrNotRunning(e) ? 503 : 502, msg('role.herdrReadFailed', { error: herdrErrorMsg(e) }));
      }
      const o = this.office(officeId, info.prefix);
      const mine = this.roleAgents(o, info, role, live);
      const base = `${info.prefix}-${role.name}`;
      if (!mine.has(base)) return omaError(409, msg('scale.baseFirst', { agent: base }));
      const d = this.dispatcher(info.prefix);
      const office = new Set(live.flatMap((p) => (p.name && d.owns(p.name) ? [p.name] : [])));
      for (const a of o.agents.values()) if (a.state !== 'failed') office.add(a.agent);
      if (office.size >= this.maxPanes) return omaError(409, msg('scale.officeFull', { max: this.maxPanes }));
      let agent: string | undefined;
      for (let n = 2; n <= ROLE_MAX_PANES && !agent; n++) if (!mine.has(`${base}-${n}`) && !office.has(`${base}-${n}`)) agent = `${base}-${n}`;
      if (!agent || mine.size >= ROLE_MAX_PANES) return omaError(409, msg('scale.roleMax', { role: role.name, max: ROLE_MAX_PANES }));
      o.agents.delete(agent);
      const r = await this.opts.starter!.start({ officeId, root: info.root, prefix: info.prefix, role, agent }).catch((e: Error) => omaError(502, msg('role.herdrCallFailed', { error: herdrErrorMsg(e) })));
      if (isOmaError(r)) return r;
      this.opts.log?.('harness role scaled up', { office: officeId, agent, pane: r.paneId, state: r.state });
      this.adopt(officeId, info.prefix, role, info.root, r);
      this.opts.onScaled?.(officeId, agent, role);
      return r;
    } finally {
      this.scaling.delete(officeId);
    }
  }

  /** 쉬고 있는 추가 pane 하나 닫기 (번호가 큰 것부터). 기본 pane·Task를 맡은 pane·일하는 pane은 닫지 않는다 */
  async scaleDown(officeId: string, name: string, opts: { agent?: string } = {}): Promise<RoleScaleDown | OmaError> {
    if (!this.herdr) return omaError(503, msg('role.noHerdr'));
    const locked = await this.lockedOut(officeId);
    if (locked) return locked;
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    const role = info.roles.find((r) => r.name === name);
    if (!role) return omaError(404, msg('role.missingOrBroken', { name: name.slice(0, 80) }));
    if (role.orchestrator || !role.permissions.write) return omaError(400, msg('scale.notWrite'));
    let live: HerdrPane[];
    try {
      live = await this.liveAgents(info.prefix);
    } catch (e) {
      return omaError(herdrNotRunning(e) ? 503 : 502, msg('role.herdrReadFailed', { error: herdrErrorMsg(e) }));
    }
    const base = `${info.prefix}-${role.name}`;
    const names = info.roles.map((r) => r.name);
    const busy = this.opts.runtime(officeId)?.busyAgents ?? new Set<string>();
    const n = (p: HerdrPane) => Number(/-(\d+)$/.exec(p.name!)?.[1] ?? 0);
    const idle = live
      // dev3-57: [닫기] on one added row closes exactly that one (still never the main one, never a busy one)
      .filter((p) => p.name && p.name !== base && (!opts.agent || p.name === opts.agent) && isRoleAgent(p.name, info.prefix, role.name, names) && (p.status === 'idle' || p.status === 'done') && !busy.has(p.name))
      .sort((a, b) => n(b) - n(a))[0];
    if (!idle?.name || !idle.paneId) return omaError(409, msg('scale.noneIdle'));
    try {
      await this.opts.exec!(['pane', 'close', idle.paneId], 10_000);
    } catch (e) {
      return omaError(502, msg('scale.stopFailed', { agent: idle.name, error: herdrErrorMsg(e) }));
    }
    const o = this.office(officeId, info.prefix);
    o.agents.delete(idle.name);
    o.sentAt.delete(idle.name);
    o.sawWork.delete(idle.name);
    this.opts.log?.('harness role scaled down', { office: officeId, agent: idle.name });
    this.opts.onChange?.(officeId);
    return { stopped: idle.name };
  }

  // ─── dev3-54 (qa-33 N2): panes of a deleted role ─────────────

  /** live panes of this project (`<prefix>-…`) that match no role any more (the role was deleted), with whether they can close now */
  private async orphans(officeId: string): Promise<{ info: AutoStartInfo; list: { role: string; pane: HerdrPane; idle: boolean }[] } | OmaError> {
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    const live = await this.liveAgents(info.prefix);
    const d = this.dispatcher(info.prefix);
    const names = info.roles.map((r) => r.name);
    const busy = this.opts.runtime(officeId)?.busyAgents ?? new Set<string>();
    const list = live.flatMap((p) => {
      if (!p.name || !d.owns(p.name) || names.some((n) => isRoleAgent(p.name!, info.prefix, n, names))) return [];
      const role = p.name.slice(info.prefix.length + 1).replace(/-\d+$/, '');
      return [{ role, pane: p, idle: (p.status === 'idle' || p.status === 'done') && !busy.has(p.name) }];
    });
    return { info, list };
  }

  /** OfficeRoles.retired: deleted roles' panes still running (they count toward the cap until closed) */
  async retired(officeId: string): Promise<{ role: string; pane: { name: string; status: string; paneId?: string } }[]> {
    if (!this.herdr) return [];
    const o = await this.orphans(officeId).catch(() => undefined);
    if (!o || isOmaError(o)) return [];
    return o.list.map((x) => ({ role: x.role, pane: { name: x.pane.name!, status: x.idle ? (x.pane.status ?? 'idle') : 'working', ...(x.pane.paneId ? { paneId: x.pane.paneId } : {}) } }));
  }

  /** the role was deleted in the editor: close its idle panes now, the same way as scaleDown (a busy one stays listed) */
  async retire(officeId: string, roles: readonly string[]): Promise<string[]> {
    if (!this.herdr) return [];
    const o = await this.orphans(officeId).catch(() => undefined);
    if (!o || isOmaError(o)) return [];
    const closed: string[] = [];
    for (const x of o.list) if (roles.includes(x.role) && x.idle && (await this.closePane(officeId, o.info.prefix, x.pane))) closed.push(x.pane.name!);
    if (closed.length) this.opts.log?.('harness closed panes of a deleted role', { office: officeId, agents: closed });
    return closed;
  }

  /** DELETE /autostart/retired/:agent — close one pane of a deleted role, only when it is idle */
  async closeRetired(officeId: string, agent: string): Promise<RoleScaleDown | OmaError> {
    if (!this.herdr) return omaError(503, msg('role.noHerdr'));
    const locked = await this.lockedOut(officeId);
    if (locked) return locked;
    let o: Awaited<ReturnType<AutoStarter['orphans']>>;
    try {
      o = await this.orphans(officeId);
    } catch (e) {
      return omaError(herdrNotRunning(e) ? 503 : 502, msg('role.herdrReadFailed', { error: herdrErrorMsg(e) }));
    }
    if (isOmaError(o)) return o;
    const x = o.list.find((y) => y.pane.name === agent);
    if (!x) return omaError(404, msg('auto.notRetired', { agent: agent.slice(0, 80) }));
    if (!x.idle) return omaError(409, msg('auto.retiredBusy', { agent }));
    if (!(await this.closePane(officeId, o.info.prefix, x.pane))) return omaError(502, msg('scale.stopFailed', { agent, error: '' }));
    return { stopped: agent };
  }

  private async closePane(officeId: string, prefix: string, p: HerdrPane): Promise<boolean> {
    if (!p.paneId || !p.name) return false;
    try {
      await this.opts.exec!(['pane', 'close', p.paneId], 10_000);
    } catch {
      return false;
    }
    const o = this.office(officeId, prefix);
    o.agents.delete(p.name);
    o.sentAt.delete(p.name);
    o.sawWork.delete(p.name);
    this.opts.onChange?.(officeId);
    return true;
  }

  /** "에이전트 준비됨" (codex 등 confirm 대기): 사용자가 그 pane이 준비됐다고 확인 → 핸드셰이크를 보낸다 */
  async ready(officeId: string, body: unknown): Promise<AutoStartStatus | OmaError> {
    if (!this.herdr) return omaError(503, msg('role.noHerdr'));
    const agent = isRecord(body) && typeof body.agent === 'string' ? body.agent : '';
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    if (!this.dispatcher(info.prefix).owns(agent) || !/^[a-z0-9][a-z0-9._-]*$/.test(agent)) return omaError(400, msg('auto.unknownAgent', { agent: agent.slice(0, 80) }));
    const o = this.offices.get(officeId);
    const a = o && o.prefix === info.prefix ? o.agents.get(agent) : undefined;
    const role = a && info.roles.find((r) => r.name === a.role);
    if (!o || !a || !role || a.state !== 'trust-pending' || !a.confirm || this.readying.has(`${officeId} ${agent}`)) return omaError(409, msg('auto.notWaiting', { agent }));
    this.readying.add(`${officeId} ${agent}`);
    try {
      const r = await this.handshake(officeId, o, a, role, info.root, true);
      if (r === 'needs-user') return omaError(409, msg('auto.stillNeedsUser', { agent }));
    } finally {
      this.readying.delete(`${officeId} ${agent}`);
    }
    return this.status(officeId);
  }

  // ─── 실행 ─────────────────────────

  /** 부르는 쪽이 claimed에 오피스를 넣어 둔다 (끝나면 뺀다) */
  private async run(officeId: string, info: AutoStartInfo, items: readonly AutoStartPlanItem[]): Promise<void> {
    const o = this.office(officeId, info.prefix);
    o.running = true;
    const ac = new AbortController();
    this.aborts.set(officeId, ac);
    try {
      for (const it of items) this.set(officeId, o, { role: it.role, agent: it.agent, kind: it.kind, state: 'starting', messageMsg: msg('auto.starting', { agent: it.agent }), message: koText(msg('auto.starting', { agent: it.agent })), at: 0 });
      for (const it of items) {
        const role = info.roles.find((r) => r.name === it.role);
        if (!role) continue;
        const base: AutoStartAgent = { role: role.name, agent: it.agent, kind: role.kind, state: 'starting', at: 0 };
        if (ac.signal.aborted) {
          const why = msg('auto.failed', { agent: it.agent, error: msg('herdr.cancelled') });
          this.set(officeId, o, { ...base, state: 'failed', messageMsg: why, message: koText(why) });
          continue;
        }
        const r = await this.opts.starter!.start({ officeId, root: info.root, prefix: info.prefix, role }, ac.signal).catch((e: Error) => omaError(502, msg('role.herdrCallFailed', { error: herdrErrorMsg(e) })));
        if (isOmaError(r)) {
          const why = msg('auto.failed', { agent: it.agent, error: r.errorMsg ?? r.error });
          this.set(officeId, o, { ...base, state: 'failed', messageMsg: why, message: koText(why) });
          this.opts.log?.('harness autostart failed', { office: officeId, agent: it.agent, error: r.error });
          continue;
        }
        if (r.paneId) base.paneId = r.paneId;
        this.opts.log?.('harness autostart pane', { office: officeId, agent: it.agent, pane: r.paneId, state: r.state });
        if (needsReadyClick(role.kind)) {
          // codex: herdr 상태만 믿지 않는다 — 사용자가 신뢰 화면을 지나 "에이전트 준비됨"을 눌러야 핸드셰이크 (S10-2)
          this.set(officeId, o, confirmWait(base));
        } else if (r.state === 'trust-pending') {
          // 폴더 신뢰 화면: 사용자가 그 pane에서 직접 승인한다 (키를 보내지 않는다). 준비되면 poll이 핸드셰이크
          const why = msg('auto.trustWait', { agent: it.agent });
          this.set(officeId, o, { ...base, state: 'trust-pending', messageMsg: why, message: koText(why) });
        } else await this.handshake(officeId, o, base, role, info.root);
      }
    } finally {
      o.running = false;
      this.aborts.delete(officeId);
      this.claimed.delete(officeId);
      this.ensureTimer();
    }
  }

  /** pane 화면 판정 (못 읽으면 unknown — 긍정 신호가 아니다) */
  private async screen(d: HerdrDispatcher, agent: string): Promise<ScreenVerdict> {
    return d.read(agent, SCREEN_LINES).then(judgeScreen, (): ScreenVerdict => ({ state: 'unknown' }));
  }

  /**
   * 화면을 확인하고 준비됐을 때만 핸드셰이크를 보낸다 (M1). clicked = 사용자가 "에이전트 준비됨"을 눌렀다 (모르는 화면도 보낸다)
   * - needs-user: 로그인·첫 실행·신뢰·권한 화면 → 보내지 않고 trust-pending (poll이 화면을 다시 본다)
   * - waiting: 아직 준비 표시가 없다 → 조금 더 보거나 클릭을 기다린다
   */
  private async handshake(officeId: string, o: OfficeState, base: AutoStartAgent, role: RoleDef, root: string, clicked = false): Promise<'sent' | 'needs-user' | 'waiting' | 'failed'> {
    const d = this.dispatcher(o.prefix);
    const screen = await this.screen(d, base.agent);
    if (screen.state === 'needs-user') {
      const why = msg('auto.needsTerminal', { agent: base.agent, what: msg(NEED_KEY[screen.need]) });
      const { confirm: _c, ...rest } = base;
      o.unknownSince.delete(base.agent);
      // codex는 화면이 풀려도 클릭을 기다린다 (S10-2). claude는 poll이 화면을 다시 보고 준비되면 보낸다
      this.set(officeId, o, { ...rest, ...(needsReadyClick(base.kind) ? { confirm: true } : {}), state: 'trust-pending', need: screen.need, messageMsg: why, message: koText(why) });
      this.opts.log?.('harness handshake held: agent screen needs the user', { office: officeId, agent: base.agent, need: screen.need });
      this.ensureTimer();
      return 'needs-user';
    }
    if (screen.state === 'unknown' && !clicked) {
      const since = o.unknownSince.get(base.agent) ?? this.now();
      o.unknownSince.set(base.agent, since);
      const { need: _n, ...rest } = base;
      if (this.now() - since >= (this.opts.readyWaitMs ?? 20_000)) {
        o.unknownSince.delete(base.agent);
        this.set(officeId, o, confirmWait(rest));
      } else {
        const why = msg('auto.checkingScreen', { agent: base.agent });
        const { confirm: _c, ...plain } = rest;
        this.set(officeId, o, { ...plain, state: 'trust-pending', messageMsg: why, message: koText(why) });
        this.ensureTimer();
      }
      return 'waiting';
    }
    o.unknownSince.delete(base.agent);
    const lang = (await this.opts.summaryLang?.().catch(() => undefined)) ?? 'en';
    const sent = await d.prompt(base.agent, handshakeText({ agent: base.agent, role, root, lang })).catch((e: Error) => ({ ok: false as const, blocked: false, message: e.message }));
    if (!sent.ok) {
      if (sent.blocked) {
        // 아직 승인 화면 → 사용자가 답한 뒤 다시 (confirm이면 다시 클릭을 기다린다)
        const why = msg('auto.trustWait', { agent: base.agent });
        this.set(officeId, o, base.confirm ? confirmWait(base) : { ...base, state: 'trust-pending', messageMsg: why, message: koText(why) });
      } else {
        const why = msg('auto.failed', { agent: base.agent, error: sent.message.slice(0, 200) });
        this.set(officeId, o, { ...base, state: 'failed', messageMsg: why, message: koText(why) });
      }
      this.ensureTimer();
      return sent.blocked ? 'waiting' : 'failed';
    }
    o.sentAt.set(base.agent, this.now());
    o.sawWork.delete(base.agent);
    const why = msg('auto.handshake', { agent: base.agent });
    const { confirm: _confirm, need: _need, ...rest } = base;
    this.set(officeId, o, { ...rest, state: 'handshake', messageMsg: why, message: koText(why) });
    this.opts.log?.('harness handshake sent', { office: officeId, agent: base.agent });
    this.ensureTimer();
    return 'sent';
  }

  private ensureTimer(): void {
    const ms = this.opts.pollMs ?? 2000;
    if (ms <= 0 || this.timer || !this.hasWaiting()) return;
    this.timer = setInterval(() => this.bg.run(this.poll()), ms);
    this.timer.unref();
  }

  private hasWaiting(): boolean {
    for (const o of this.offices.values()) for (const a of o.agents.values()) if (polled(a)) return true;
    return false;
  }

  /** 신뢰 대기 → 준비되면 핸드셰이크, 핸드셰이크 → 받고 쉬면 연결됨 */
  async poll(): Promise<void> {
    for (const [officeId, o] of this.offices) {
      const waiting = [...o.agents.values()].filter(polled);
      if (!waiting.length || o.running) continue;
      let live: HerdrPane[];
      try {
        live = await this.liveAgents(o.prefix);
      } catch {
        continue;
      }
      for (const a of waiting) {
        const p = live.find((x) => x.name === a.agent);
        if (!p) {
          // pane을 닫았다 (신뢰 대기·핸드셰이크 중): 목록이 늦게 따라올 수 있으니 settleMs만큼 기다린 뒤 잊는다 →
          // 막대가 "담당 없음"과 "팀 에이전트 시작…"으로 돌아간다 (영원히 "신뢰 화면을 승인하세요"에 머물지 않게, qa-10 P2-7)
          const since = o.goneAt.get(a.agent) ?? this.now();
          o.goneAt.set(a.agent, since);
          if (this.now() - since >= (this.opts.settleMs ?? 10_000)) {
            o.agents.delete(a.agent);
            o.sentAt.delete(a.agent);
            o.sawWork.delete(a.agent);
            o.goneAt.delete(a.agent);
            o.unknownSince.delete(a.agent);
            this.opts.log?.('harness autostart agent gone', { office: officeId, agent: a.agent, state: a.state });
            this.opts.onChange?.(officeId);
          }
          continue;
        }
        o.goneAt.delete(a.agent);
        const ready = p.status === 'idle' || p.status === 'done';
        if (a.state === 'trust-pending') {
          if (!ready) continue;
          const info = await this.opts.info(officeId).catch(() => undefined);
          const role = info && !isOmaError(info) ? info.roles.find((r) => r.name === a.role) : undefined;
          if (role && info && !isOmaError(info)) await this.handshake(officeId, o, { ...a, ...(p.paneId ? { paneId: p.paneId } : {}) }, role, info.root);
          continue;
        }
        if (p.status === 'working' || p.status === 'blocked') {
          o.sawWork.add(a.agent);
          continue;
        }
        const sentAt = o.sentAt.get(a.agent) ?? 0;
        if (ready && (o.sawWork.has(a.agent) || this.now() - sentAt >= (this.opts.settleMs ?? 10_000))) {
          const ok = msg('auto.connected', { agent: a.agent });
          this.set(officeId, o, { ...a, state: 'connected', messageMsg: ok, message: koText(ok) });
          this.opts.log?.('harness agent connected', { office: officeId, agent: a.agent });
        }
      }
    }
    if (!this.hasWaiting()) this.stop();
  }
}

/** poll이 지켜보는 담당 (confirm 대기는 사용자 클릭만 기다린다) */
const polled = (a: AutoStartAgent): boolean => (a.state === 'trust-pending' && !a.confirm) || a.state === 'handshake';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 자동 시작 상태 → Task 알림. 신뢰 대기는 사람이 할 일이라 agent-blocked */
function noteOf(a: AutoStartAgent): AutoStartNote {
  const reason = a.messageMsg ?? msg('auto.starting', { agent: a.agent });
  return { attention: a.state === 'trust-pending' ? 'agent-blocked' : 'no-agent-for-role', reason };
}
