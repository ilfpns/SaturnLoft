import { AUTO_START_MAX_PANES, koText, resultFormatText, msg, type AutoStartAgent, type AutoStartPlace, type AutoStartPlan, type AutoStartPlanItem, type AutoStartStatus, type Msg, type PaneStartResult, type RoleDef } from '@oma/shared';
import { isRoleAgent, OMA_DIR, type HerdrPane } from '@oma/harness-core';
import { HerdrDispatcher, TASKS_DIR, type AutoStartNote, type AutoStartPort, type HerdrExec } from '@oma/harness-runtime';
import { agentStartArgv, commandMsg, showCommand, type PaneStarter } from './paneStart.ts';
import { isOmaError, omaError, type OmaError } from './service.ts';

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
}

export interface AutoStartSettings {
  get(root: string): Promise<boolean>;
  set(root: string, on: boolean): Promise<void>;
}

export interface AutoStarterOptions {
  /** herdr CLI (없으면 자동 시작 불가 → 웹은 복사할 명령 안내) */
  exec: HerdrExec | undefined;
  starter: PaneStarter | undefined;
  info: (officeId: string) => Promise<AutoStartInfo | OmaError>;
  settings: AutoStartSettings;
  runtime: (officeId: string) => AutoStartRuntimeView | undefined;
  /** 상태가 바뀜 (→ 런타임 tick: Task 알림 갱신, 연결되면 배정) */
  onChange?: (officeId: string) => void;
  maxPanes?: number;
  /** 신뢰 대기·핸드셰이크 점검 주기 (0 = 타이머 없음, 테스트는 poll()을 직접) */
  pollMs?: number;
  /** 메시지를 보낸 뒤 working을 못 봤어도 이만큼 지나 idle이면 받은 것으로 본다 */
  settleMs?: number;
  /** 자동(동의함) 모드에서 같은 오피스를 다시 시도하는 최소 간격 */
  retryMs?: number;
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
  running: boolean;
  lastKick: number;
}

const ONE_LINE = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

/** 역할 파일로 만든 첫 메시지 (영어, 한 줄 — 비밀 없음: 이름·경로·권한만) */
export function handshakeText({ agent, role, root }: { agent: string; role: RoleDef; root: string }): string {
  const roleFile = `${root}/${OMA_DIR}/roles/${role.name}.md`;
  const task = `${TASKS_DIR}/${agent}--<N>`;
  const perms = [`write ${role.permissions.write ? 'yes' : 'no'}`, `git ${role.permissions.git}`];
  if (role.permissions.write && role.permissions.paths.length) perms.push(`paths ${role.permissions.paths.join(', ')}`);
  return ONE_LINE(
    [
      `[SaturnLoft harness] Hello ${agent}: you are the "${role.name}" role${role.orchestrator ? ' (lead)' : ''} of this repository (${root}).`,
      `Your role file is ${roleFile} — read it now and follow it. Permissions from it: ${perms.join('; ')}.`,
      `You are connected to SaturnLoft's harness. It will send you one line like "Read and do ${task}.md"; do exactly that task.`,
      resultFormatText(`${task}-result.md`, role.name),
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
  private readonly maxPanes: number;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: AutoStarterOptions) {
    this.maxPanes = opts.maxPanes ?? AUTO_START_MAX_PANES;
    this.now = opts.now ?? Date.now;
  }

  private get herdr(): boolean {
    return !!this.opts.exec && !!this.opts.starter;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private office(officeId: string, prefix: string): OfficeState {
    let o = this.offices.get(officeId);
    if (!o || o.prefix !== prefix) {
      o = { prefix, agents: new Map(), sentAt: new Map(), sawWork: new Set(), goneAt: new Map(), running: false, lastKick: 0 };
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
    if (this.herdr) void this.kick(officeId);
    return undefined;
  }

  /** 동의한 오피스면 빠진 역할을 띄운다 (너무 자주는 아니게) */
  private async kick(officeId: string): Promise<void> {
    const info = await this.opts.info(officeId).catch(() => undefined);
    if (!info || isOmaError(info)) return;
    const o = this.office(officeId, info.prefix);
    if (this.claimed.has(officeId) || this.now() - o.lastKick < (this.opts.retryMs ?? 30_000)) return;
    o.lastKick = this.now();
    if (!(await this.opts.settings.get(info.root).catch(() => false))) return;
    if (this.claimed.has(officeId)) return;
    this.claimed.add(officeId);
    const plan = await this.planFor(officeId, info).catch((e: Error) => {
      this.opts.log?.('harness autostart plan failed', { office: officeId, err: e.message });
      return undefined;
    });
    if (!plan || !plan.items.length || plan.blockers.length) {
      if (plan?.blockers.length) this.opts.log?.('harness autostart blocked', { office: officeId, blockers: plan.blockers });
      this.claimed.delete(officeId);
      return;
    }
    this.opts.log?.('harness autostart (consented)', { office: officeId, agents: plan.items.map((i) => i.agent) });
    await this.run(officeId, info, plan.items);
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
      enabled: await this.opts.settings.get(info.root).catch(() => false),
      maxPanes: this.maxPanes,
      needed: [],
      agents: o && o.prefix === info.prefix ? [...o.agents.values()].map((a) => ({ ...a })) : [],
    };
    const queued = new Set(this.opts.runtime(officeId)?.needed ?? []);
    if (this.herdr && queued.size) {
      try {
        out.needed = this.missingRoles(info, await this.liveAgents(info.prefix))
          .filter((r) => queued.has(r.name))
          .map((r) => r.name);
      } catch (e) {
        this.opts.log?.('harness autostart status: herdr list failed', { office: officeId, err: (e as Error).message });
      }
    }
    return out;
  }

  async plan(officeId: string): Promise<AutoStartPlan | OmaError> {
    if (!this.herdr) return omaError(503, msg('role.noHerdr'));
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    try {
      return await this.planFor(officeId, info);
    } catch (e) {
      return omaError(502, msg('role.herdrReadFailed', { error: (e as Error).message }));
    }
  }

  /** 띄울 역할(lead 먼저, 최대 maxPanes)과 자리·명령. 실행하지 않는다 */
  private async planFor(officeId: string, info: AutoStartInfo): Promise<AutoStartPlan> {
    const starter = this.opts.starter!;
    const view = this.opts.runtime(officeId);
    const missing = this.missingRoles(info, await this.liveAgents(info.prefix));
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
    if (view?.budgetStop) blockersMsg.push(msg('auto.budgetStop'));
    const seen = new Set<string>();
    for (const role of now) {
      for (const b of await starter.blockers({ officeId, root: info.root, prefix: info.prefix, role })) {
        const k = JSON.stringify(b);
        if (!seen.has(k)) blockersMsg.push(b);
        seen.add(k);
      }
    }
    return {
      tab: { label: info.prefix, exists: !!tab?.panes.length },
      cwd: info.root,
      items,
      deferred: [...startable.slice(this.maxPanes), ...limited].map((r) => r.name),
      maxPanes: this.maxPanes,
      blockers: blockersMsg.map(koText),
      blockersMsg,
    };
  }

  /** 확인 창에서 동의 → 띄우기 시작 (백그라운드, 웹은 status를 다시 읽는다). always면 이 오피스는 다음부터 묻지 않는다 */
  async start(officeId: string, body: unknown): Promise<AutoStartStatus | OmaError> {
    if (!this.herdr) return omaError(503, msg('role.noHerdr'));
    if (this.claimed.has(officeId)) return omaError(409, msg('auto.busy'));
    this.claimed.add(officeId); // 응답 전에 잡아 둔다 (두 번 눌러도 한 번만)
    let launched = false;
    try {
      const info = await this.opts.info(officeId);
      if (isOmaError(info)) return info;
      const o = this.office(officeId, info.prefix);
      let plan: AutoStartPlan;
      try {
        plan = await this.planFor(officeId, info);
      } catch (e) {
        return omaError(502, msg('role.herdrReadFailed', { error: (e as Error).message }));
      }
      if (plan.blockersMsg?.length) return omaError(409, msg('pane.resolveFirst', { list: plan.blockersMsg.slice(1).reduce<Msg>((a, b) => msg('join.slash', { a, b }), plan.blockersMsg[0]!) }));
      if (!plan.items.length) return omaError(409, msg('auto.nothing'));
      if (isRecord(body) && body.always === true) await this.opts.settings.set(info.root, true);
      for (const it of plan.items) o.agents.delete(it.agent);
      launched = true;
      void this.run(officeId, info, plan.items);
      return this.status(officeId);
    } finally {
      if (!launched) this.claimed.delete(officeId);
    }
  }

  async setEnabled(officeId: string, body: unknown): Promise<AutoStartStatus | OmaError> {
    if (!isRecord(body) || typeof body.enabled !== 'boolean') return omaError(400, msg('val.bool', { field: 'enabled' }));
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    await this.opts.settings.set(info.root, body.enabled);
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
    } else void this.handshake(officeId, o, base, role, root);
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
      await this.handshake(officeId, o, a, role, info.root);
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
    try {
      for (const it of items) this.set(officeId, o, { role: it.role, agent: it.agent, kind: it.kind, state: 'starting', messageMsg: msg('auto.starting', { agent: it.agent }), message: koText(msg('auto.starting', { agent: it.agent })), at: 0 });
      for (const it of items) {
        const role = info.roles.find((r) => r.name === it.role);
        if (!role) continue;
        const r = await this.opts.starter!.start({ officeId, root: info.root, prefix: info.prefix, role }).catch((e: Error) => omaError(502, msg('role.herdrCallFailed', { error: e.message })));
        const base: AutoStartAgent = { role: role.name, agent: it.agent, kind: role.kind, state: 'starting', at: 0 };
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
      this.claimed.delete(officeId);
      this.ensureTimer();
    }
  }

  private async handshake(officeId: string, o: OfficeState, base: AutoStartAgent, role: RoleDef, root: string): Promise<void> {
    const d = this.dispatcher(o.prefix);
    const sent = await d.prompt(base.agent, handshakeText({ agent: base.agent, role, root })).catch((e: Error) => ({ ok: false as const, blocked: false, message: e.message }));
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
      return;
    }
    o.sentAt.set(base.agent, this.now());
    o.sawWork.delete(base.agent);
    const why = msg('auto.handshake', { agent: base.agent });
    const { confirm: _confirm, ...rest } = base;
    this.set(officeId, o, { ...rest, state: 'handshake', messageMsg: why, message: koText(why) });
    this.opts.log?.('harness handshake sent', { office: officeId, agent: base.agent });
    this.ensureTimer();
  }

  private ensureTimer(): void {
    const ms = this.opts.pollMs ?? 2000;
    if (ms <= 0 || this.timer || !this.hasWaiting()) return;
    this.timer = setInterval(() => void this.poll(), ms);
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
