import { access } from 'node:fs/promises';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { detailPathOf, type HarnessTakeoverStatus, type HarnessTakeoverView, type AcceptanceList, type AgentOffice, type Gate, type HarnessConfig, type HarnessGoal, type HarnessLock, type HarnessRuntimeState, type IntegrationPreview, type OfficeTasks, type RoleDef, type SummaryLang, type Task, type TaskFiles } from '@oma/shared';
import type { Harness, HarnessContext } from '../types.ts';
import { configPath, isOmaError, omaError, type OmaError } from '@oma/harness-core';
import {
  acquireLock,
  answerTakeover,
  clearTakeover,
  instanceOf,
  INSTANCE_ID,
  machineId,
  readTakeover,
  requestTakeover,
  sameMachine,
  takeoverExpired,
  takeoverOpen,
  stealLock,
  TAKEOVER_DRAIN_MS,
  TAKEOVER_LIVENESS_MS,
  TAKEOVER_NOTICE_MS,
  TAKEOVER_TTL_MS,
  heartbeatLock,
  HarnessRuntime,
  isMine,
  HerdrDispatcher,
  HerdrRunner,
  OMA_STATE_MAX,
  RateLimits,
  readLock,
  readRegularText,
  releaseLock,
  TASKS_DIR,
  type AutoStartPort,
  type ConflictHolds,
  type GitPort,
  type HarnessAssignment,
  type HarnessRuntimeOptions,
  type HerdrExec,
  type LockEnv,
} from '@oma/harness-runtime';
import { isRecord } from '../../adapters/summary.ts';
import { redactDeep, redactSecrets } from '../../redact.ts';
import { msg } from '@oma/shared';
import { hostname } from 'node:os';

/** OmaService.runtimeInfo */
export type RuntimeInfoSource = (
  officeId: string,
) => Promise<
  | { root: string; config: HarnessConfig; roles: () => Promise<RoleDef[]>; roleErrors?: () => Promise<string[]>; readConfig?: () => Promise<HarnessConfig | null> }
  | OmaError
>;

export interface HarnessRuntimesOptions {
  info: RuntimeInfoSource;
  /** 지금 있는 오피스들 (주기 점검: config.json이 있으면 런타임을 띄운다) */
  offices: () => AgentOffice[];
  planner: Harness;
  ctx: HarnessContext;
  /** herdr CLI. 없으면 런타임은 대기열만 관리한다 */
  herdr?: HerdrExec | undefined;
  onTask?: (officeId: string, task: Task) => void;
  onState?: (state: HarnessRuntimeState) => void;
  onAssign?: (agentId: string, a: HarnessAssignment | null) => void;
  onGates?: (officeId: string, gates: Gate[]) => void;
  /** git 쓰기 화이트리스트 (worktree·통합 머지·게이트). 없으면 worktree 없이 직렬 */
  git?: GitPort;
  /** 오피스 점검 주기 (0 = 없음) */
  scanMs?: number;
  /** 런타임 옵션 덮어쓰기 (테스트) */
  runtime?: Partial<Pick<HarnessRuntimeOptions, 'now' | 'noResultMs' | 'tickMs' | 'stableMs' | 'watch' | 'clearWaitMs' | 'runTest'>>;
  /** `.oma/lock` (테스트용 pid·호스트) */
  lockEnv?: LockEnv;
  /** 종류별 레이트리밋 (테스트에서 주입). 없으면 만든다 */
  limits?: RateLimits;
  /** 충돌 점검이 정한 배정 보류 (오피스마다) */
  holds?: (officeId: string) => ConflictHolds;
  /** 빠진 역할 자동 시작 (AutoStarter.port, D49) */
  autoStart?: (officeId: string, prefix: string) => AutoStartPort;
  /** 오피스마다 더할 런타임 옵션 (sec-25: 사용자 설정·역할 지문·role-guard·비밀 가리기) */
  extras?: (officeId: string, root: string, prefix: string) => Partial<HarnessRuntimeOptions>;
  /** 사용자 앱 화면 언어 (지시 파일의 요약 언어, dev-70) */
  summaryLang?: () => Promise<SummaryLang>;
  /** `.oma/`가 커밋됐나 (M8: 도는 동안 커밋하면 곧 멈춘다). 없으면 시작할 때만 확인 */
  committed?: (root: string) => Promise<boolean>;
  /** 런타임을 띄웠다 (오피스 첫 활성화 → 충돌 점검) */
  onStarted?: (officeId: string) => void;
  /** 이 서버 화면(WS)이 몇 개 열려 있나 (이어받기: 화면이 있으면 10초 [거절] 기회, 없으면 바로 넘겨준다) */
  screens?: () => number;
  /** 이 오피스를 다른 SaturnLoft에 넘겨줬다 (자동 시작 handshake 중단 등) */
  onHandedOver?: (officeId: string) => void;
  /** 이어받기: 요청자가 요청 파일을 보는 주기 (0 = 타이머 없음, 테스트가 pollTakeover를 부른다). 기본 1초 */
  takeoverPollMs?: number;
  /** 넘겨줄 때 진행 중 배정을 기다리는 최대 시간 (기본 10초) */
  takeoverDrainMs?: number;
  /**
   * 이어받기가 한 번 끝나지 않은 오피스 (sec-29 S29-2 c, 홈 config에 저장): 그 뒤로는 화면에서 [넘겨주기]를 눌러야만 넘겨준다.
   * 없으면 메모리 (테스트)
   */
  takeoverConfirm?: { get(root: string): Promise<boolean>; set(root: string, on: boolean): Promise<void> };
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

type OutgoingPhase = NonNullable<HarnessTakeoverView['outgoing']>['phase'];
interface Outgoing {
  root: string;
  prefix: string;
  nonce?: string;
  phase: OutgoingPhase;
  since: number;
  handAt?: number;
  host?: string;
  canForce?: boolean;
  /** the holder saw the request but waits for a person's [넘겨주기] (S29-2 c) */
  awaitingConfirm?: boolean;
  /** the holder never wrote seenAt (S29-2 a): which lock was unresponsive, and when */
  unresponsive?: { pid: number; instanceId?: string; host: string; at: number };
  doneAt?: number;
  timer?: NodeJS.Timeout;
}
/** [강제로 이어받기]: 응답 없음을 본 뒤 이 시간 안에만 (S29-2 a) */
const FORCE_WINDOW_MS = 120_000;
/** 끝난 요청(이어받음·거절·응답 없음)을 화면에 남겨 두는 시간 */
const OUTGOING_KEEP_MS = 30_000;
const iso = (ms: number) => new Date(ms).toISOString();

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

/**
 * 오피스마다 HarnessRuntime 하나 (`.oma/config.json`이 있는 오피스만, 처음 필요할 때 띄운다).
 * 서버 재시작 뒤에도 주기 점검으로 다시 띄워서 `.oma/tasks/state.json`부터 이어 간다.
 */
export class HarnessRuntimes {
  private readonly map = new Map<string, Promise<HarnessRuntime | OmaError>>();
  /** 시작을 마친 런타임 (WS 스냅샷용, 동기) */
  private ready: HarnessRuntime[] = [];
  /** 다른 서버가 `.oma/lock`을 잡고 있어 띄우지 않은 오피스 (WS·대시보드에 locked로 알린다. 주기 점검이 다시 시도) */
  private readonly locked = new Map<string, HarnessRuntimeState>();
  /** 죽은 pid의 `.oma/lock`을 회수해서 띄운 오피스 → 회수한 잠금 (충돌 점검이 자동 처리 기록으로 남긴다) */
  private readonly reclaimedLocks = new Map<string, { at: number }>();
  private timer: NodeJS.Timeout | undefined;
  private scans = 0;
  /** 이어받기 (dev-73, plan-11 §5.2): 보유자 쪽 받은 요청 · 요청자 쪽 보낸 요청 · 넘겨준 오피스 · 되찾은(미완료) 오피스 */
  private readonly incoming = new Map<string, { nonce: string; host: string; handAt: number; needsConfirm?: boolean; handingOver?: boolean; timer?: NodeJS.Timeout; requester: { instanceId: string; host: string } }>();
  private readonly outgoing = new Map<string, Outgoing>();
  private readonly moved = new Map<string, { at: number; host: string; requester: string; root: string; prefix: string; taken?: boolean; firstBeat?: string }>();
  private readonly incomplete = new Map<string, { at: number }>();
  /** 넘겨주는 중인 오피스 (양쪽 모두 새 배정 없음) */
  private readonly handing = new Set<string>();
  /** takeoverConfirm이 없을 때 (테스트): 확인이 필요한 오피스 root */
  private readonly confirmRoots = new Set<string>();
  private takeoverChain: Promise<void> = Promise.resolve();
  /** D78: when the approved team was reconnected by itself (office → epoch ms) */
  private readonly reconnected = new Map<string, number>();
  readonly limits: RateLimits;
  private readonly offs: (() => void)[] = [];

  constructor(private readonly opts: HarnessRuntimesOptions) {
    this.limits = opts.limits ?? new RateLimits(opts.runtime?.now);
    // 트랜스크립트 어댑터가 붙인 meta.rateLimit → 종류 쿨다운 (계정 한도라 모든 오피스에 적용)
    this.offs.push(
      opts.ctx.bus.on('event', (e) => {
        const kind = e.source === 'claude-code' ? 'claude' : e.source === 'codex' ? 'codex' : undefined;
        const rl = e.meta?.rateLimit;
        if (!kind || !isRecord(rl) || typeof rl.until !== 'number' || typeof rl.reason !== 'string') return;
        if (this.limits.mark(kind, { until: rl.until, reason: rl.reason })) opts.log?.('harness rate limit detected', { kind, until: rl.until, reason: rl.reason, agent: e.agentId });
      }),
      this.limits.onChange(() => {
        for (const r of this.ready) {
          this.opts.onState?.(r.runtimeState());
          void r.tick();
        }
      }),
    );
  }

  start(): void {
    const ms = this.opts.scanMs ?? 5000;
    if (ms <= 0 || this.timer) return;
    void this.scan();
    this.timer = setInterval(() => void this.scan(), ms);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const i of this.incoming.values()) if (i.timer) clearTimeout(i.timer);
    for (const o of this.outgoing.values()) if (o.timer) clearInterval(o.timer);
    for (const off of this.offs.splice(0)) off();
    const all = await Promise.all(this.map.values());
    this.map.clear();
    this.ready = [];
    await Promise.all(all.map((r) => (isOmaError(r) ? undefined : r.stop().then(() => releaseLock(r.root, this.opts.lockEnv).catch(() => false)))));
  }

  /** config.json이 있는 오피스의 런타임을 띄운다. 띄운 런타임은 잠금 주기 신호를 갱신한다 (M3) */
  async scan(): Promise<void> {
    await this.heartbeat();
    if (this.scans++ % 3 === 0) await this.checkCommitted();
    await this.checkTakeovers();
    await this.watchMoved();
    for (const id of this.outgoing.keys()) await this.pollTakeover(id);
    for (const o of this.opts.offices()) {
      if (!o.path || this.map.has(o.id)) continue;
      if (await exists(configPath(o.path))) await this.get(o.id);
    }
  }

  /** 띄워 둔 런타임 (없으면 만든다). 초기화 전 오피스면 409 */
  get(officeId: string): Promise<HarnessRuntime | OmaError> {
    if (this.handing.has(officeId)) return Promise.resolve(omaError(409, msg('takeover.handingOver')));
    const have = this.map.get(officeId);
    if (have) return have;
    const p = this.create(officeId);
    this.map.set(officeId, p);
    // 실패(초기화 전 등)는 기억하지 않는다 → 초기화 후 다시 시도
    void p.then((r) => {
      if (isOmaError(r) && this.map.get(officeId) === p) this.map.delete(officeId);
    });
    return p;
  }

  private async create(officeId: string): Promise<HarnessRuntime | OmaError> {
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    // 넘겨준 직후 (dev-73): 요청자가 잠금을 잡을 때까지(최대 60초) 다시 잡지 않는다
    const moved = this.moved.get(officeId);
    if (moved && !moved.taken && this.now() - moved.at < TAKEOVER_TTL_MS) return omaError(409, msg('takeover.moved', { host: moved.host }));
    // 오피스 하네스는 한 서버만 (D21): 다른 SaturnLoft 서버가 살아서 잡고 있으면 띄우지 않는다 (worktree·머지가 겹치지 않게)
    const lock = await acquireLock(info.root, this.opts.lockEnv).catch((e: Error) => ({ ok: false as const, error: e.message }));
    if (!lock.ok) {
      const why = 'heldBy' in lock ? msg('lock.heldBy', { pid: lock.heldBy.pid, host: lock.heldBy.host }) : msg('lock.failed', { error: lock.error });
      if ('heldBy' in lock) this.markLocked(officeId, info.config.prefix, lock.heldBy);
      return omaError(409, why);
    }
    if (moved) {
      // 넘겨줬는데 요청자가 60초 안에 잠금을 잡지 않았다 → 되찾는다 (plan-13 S25-13: 위조된 요청일 수 있다)
      this.moved.delete(officeId);
      if (!moved.taken) {
        this.incomplete.set(officeId, { at: this.now() });
        await this.setConfirm(info.root);
        this.opts.log?.('harness takeover was not completed by the other side — took the office back', { office: officeId, requester: moved.host });
      }
    }
    if (this.locked.delete(officeId)) this.opts.log?.('harness lock acquired', { office: officeId });
    if (lock.reclaimed) this.reclaimedLocks.set(officeId, { at: this.opts.runtime?.now?.() ?? Date.now() });
    const prefix = info.config.prefix;
    const rt = new HarnessRuntime({
      officeId,
      root: info.root,
      prefix,
      roles: info.roles,
      ...(info.roleErrors ? { roleErrors: info.roleErrors } : {}),
      ...(info.readConfig ? { config: info.readConfig } : {}),
      limits: this.limits,
      // herdr 러너 = pane 디스패처 + 빠진 역할 자동 시작·핸드셰이크 (D49). headless·mcp는 아직 없음 (R2·H9)
      dispatcher: undefined,
      runners: this.opts.herdr
        ? { herdr: new HerdrRunner({ dispatcher: new HerdrDispatcher({ prefix, exec: this.opts.herdr }), ...(this.opts.autoStart ? { autoStart: this.opts.autoStart(officeId, prefix) } : {}) }) }
        : {},
      planner: this.opts.planner,
      ctx: this.opts.ctx,
      // S29-3: re-read `.oma/lock` right before merging into the integration branch
      stillMine: async () => {
        const l = await readLock(info.root, this.opts.lockEnv).catch(() => null);
        return !!l && (await isMine(l, this.opts.lockEnv));
      },
      onTask: (t) => this.opts.onTask?.(officeId, redactDeep(t)),
      onState: (s) => this.opts.onState?.(this.decorate(s)),
      ...(this.opts.onAssign ? { onAssign: this.opts.onAssign } : {}),
      ...(this.opts.git ? { git: this.opts.git } : {}),
      onGates: (g) => this.opts.onGates?.(officeId, g),
      ...(this.opts.holds ? { holds: () => this.opts.holds!(officeId) } : {}),
      ...(this.opts.summaryLang ? { summaryLang: this.opts.summaryLang } : {}),
      ...(this.opts.log ? { log: this.opts.log } : {}),
      ...this.opts.extras?.(officeId, info.root, prefix),
      ...this.opts.runtime,
    });
    await rt.start();
    this.ready.push(rt);
    // 이어받기를 요청했던 오피스: 끝 (요청 파일 지움)
    const out = this.outgoing.get(officeId);
    if (out && (out.phase === 'waiting' || out.phase === 'handing-over')) await this.finishOutgoing(officeId, out, 'done');
    this.opts.onState?.(this.decorate(rt.runtimeState()));
    for (const t of rt.tasks()) this.opts.onTask?.(officeId, redactDeep(t));
    void rt.tick();
    this.opts.onStarted?.(officeId);
    return rt;
  }

  /**
   * 띄운 런타임마다 `.oma/lock` heartbeatAt 갱신. 잠금이 더는 내 것이 아니면(다른 서버가 멈춘 잠금으로 보고 회수) 이 런타임을 내린다 —
   * 두 서버가 같은 저장소를 동시에 돌리지 않게
   */
  heartbeat(): Promise<void> {
    // S29-1: same queue as hand-over — a heartbeat never runs between releaseLock and the ack (it would rewrite the released lock)
    this.takeoverChain = this.takeoverChain.then(() => this.heartbeatNow()).catch((err: unknown) => this.opts.log?.('harness heartbeat failed', { err: String(err) }));
    return this.takeoverChain;
  }

  private async heartbeatNow(): Promise<void> {
    for (const r of [...this.ready]) {
      if (!this.ready.includes(r)) continue; // handed over / stopped while we were looping
      const beat = await heartbeatLock(r.root, this.opts.lockEnv, this.handing.has(r.officeId) ? 'handing-over' : 'running').catch(() => 'ok' as const);
      if (beat === 'ok') continue;
      this.opts.log?.('harness lock lost to another server — stopping this runtime', { office: r.officeId });
      this.ready = this.ready.filter((x) => x !== r);
      this.map.delete(r.officeId);
      await r.stop().catch(() => undefined);
      const held = await readLock(r.root, this.opts.lockEnv).catch(() => null);
      if (held) this.markLocked(r.officeId, r.runtimeState().prefix, held);
    }
  }

  /**
   * 도는 런타임의 `.oma/`가 커밋됐다 (M8): 저장소가 보낸 지시를 자동으로 보내지 않게 바로 내린다 (잠금도 놓는다).
   * 다음 점검은 runtimeInfo의 oma.committed(409)로 다시 띄우지 않는다
   */
  async checkCommitted(): Promise<void> {
    if (!this.opts.committed) return;
    for (const r of [...this.ready]) {
      if (!(await this.opts.committed(r.root).catch(() => false))) continue;
      this.opts.log?.('harness .oma is committed — stopping this runtime', { office: r.officeId });
      this.ready = this.ready.filter((x) => x !== r);
      this.map.delete(r.officeId);
      await r.stop().catch(() => undefined);
      await releaseLock(r.root, this.opts.lockEnv).catch(() => false);
      this.opts.onState?.({ officeId: r.officeId, state: 'stopped', prefix: r.runtimeState().prefix, planner: this.opts.planner.id });
    }
  }

  /**
   * 다른 SaturnLoft 서버가 이 오피스의 잠금을 (살아서) 잡고 있으면 그 잠금 (M4: 잡지 않은 쪽은 pane을 띄우거나 `.oma/`를 바꾸지 않는다).
   * 잠금이 없거나·내 것이거나·멈췄으면 undefined
   */
  async heldElsewhere(officeId: string): Promise<HarnessLock | undefined> {
    let root = this.opts.offices().find((o) => o.id === officeId)?.path;
    if (!root) {
      const info = await this.opts.info(officeId).catch(() => undefined);
      root = info && !isOmaError(info) ? info.root : undefined;
    }
    if (!root) return undefined;
    const lock = await readLock(root, this.opts.lockEnv).catch(() => null);
    if (!lock || lock.stale || (await isMine(lock, this.opts.lockEnv))) return undefined;
    const { stale: _s, ...held } = lock;
    return held;
  }

  // ─── 이어받기 (dev-73, plan-11 §5.2 D77 · plan-13 §5.2) ─────────────

  private now(): number {
    return this.opts.runtime?.now?.() ?? Date.now();
  }

  /** Master 머리용: 넘겨주는 중 · 다른 SaturnLoft로 옮겨짐 (D115) */
  takeoverPhase(officeId: string): 'handing-over' | 'moved' | undefined {
    if (this.moved.has(officeId)) return 'moved';
    return this.takeoverBusy(officeId) ? 'handing-over' : undefined;
  }

  /** 이어받기·넘겨주기가 진행 중 (NS1b: 그동안 새 역할을 만들지 않는다) */
  takeoverBusy(officeId: string): boolean {
    if (this.handing.has(officeId) || this.incoming.get(officeId)?.handingOver) return true;
    const o = this.outgoing.get(officeId);
    return !!o && (o.phase === 'waiting' || o.phase === 'handing-over');
  }

  /** 화면에 보일 이어받기 상태 (없으면 undefined) */
  private view(officeId: string): HarnessTakeoverView | undefined {
    const v: HarnessTakeoverView = {};
    const i = this.incoming.get(officeId);
    if (i) v.incoming = { host: i.host, handAt: Number.isFinite(i.handAt) ? i.handAt : 0, ...(i.needsConfirm ? { needsConfirm: true } : {}), ...(i.handingOver ? { handingOver: true } : {}) };
    const o = this.outgoing.get(officeId);
    if (o && !(o.doneAt !== undefined && this.now() - o.doneAt > OUTGOING_KEEP_MS)) {
      v.outgoing = { phase: o.phase, since: o.since, ...(o.handAt ? { handAt: o.handAt } : {}), ...(o.host ? { host: o.host } : {}), ...(o.canForce ? { canForce: true } : {}), ...(o.awaitingConfirm ? { awaitingConfirm: true } : {}) };
    }
    const m = this.moved.get(officeId);
    if (m) v.moved = { at: m.at, host: m.host };
    const x = this.incomplete.get(officeId);
    if (x) v.incomplete = { ...x };
    return Object.keys(v).length ? v : undefined;
  }

  /** D78: the approved team was reconnected without asking — the web shows "reconnected [Stop]" once */
  noteReconnected(officeId: string): void {
    this.reconnected.set(officeId, this.now());
    this.emit(officeId);
  }

  private decorate(s: HarnessRuntimeState): HarnessRuntimeState {
    const at = this.reconnected.get(s.officeId);
    if (at !== undefined) s = { ...s, reconnectedAt: at };
    const v = this.view(s.officeId);
    if (v) return { ...s, takeover: v };
    const { takeover: _t, ...rest } = s;
    return rest;
  }

  private emit(officeId: string): void {
    const s = this.peek(officeId);
    if (s) this.opts.onState?.(s);
  }

  private me() {
    return { instanceId: instanceOf(this.opts.lockEnv) ?? INSTANCE_ID, pid: this.opts.lockEnv?.pid ?? process.pid, host: this.opts.lockEnv?.host ?? hostname() };
  }

  /** 보유자: 띄운 오피스마다 요청 파일을 본다 (scan마다 + [거절] 기다림이 끝날 때). 한 번에 하나씩 */
  checkTakeovers(): Promise<void> {
    this.takeoverChain = this.takeoverChain.then(() => this.checkTakeoversNow()).catch((err: unknown) => this.opts.log?.('harness takeover check failed', { err: String(err) }));
    return this.takeoverChain;
  }

  private async checkTakeoversNow(): Promise<void> {
    const mine = this.me().instanceId;
    for (const r of [...this.ready]) {
      if (this.handing.has(r.officeId)) continue;
      const now = this.now();
      const req = await readTakeover(r.root);
      const inc = this.incoming.get(r.officeId);
      if (!req || !takeoverOpen(req, now) || req.requester.instanceId === mine) {
        if (inc) {
          if (inc.timer) clearTimeout(inc.timer);
          this.incoming.delete(r.officeId);
          this.emit(r.officeId);
        }
        continue;
      }
      let cur = inc;
      if (!cur || cur.nonce !== req.nonce) {
        if (cur?.timer) clearTimeout(cur.timer);
        // S29-2 c: once a takeover didn't complete here, only a person on an open screen hands over ([넘겨주기]); never by itself
        const needsConfirm = await this.needsConfirm(r.root);
        // 화면이 열려 있으면 10초 [거절] 기회. 화면이 없으면 바로
        const wait = (this.opts.screens?.() ?? 0) > 0 ? TAKEOVER_NOTICE_MS : 0;
        cur = { nonce: req.nonce, host: req.requester.host, handAt: needsConfirm ? Number.POSITIVE_INFINITY : now + wait, requester: { instanceId: req.requester.instanceId, host: req.requester.host } };
        if (needsConfirm) cur.needsConfirm = true;
        else if (wait > 0 && (this.opts.scanMs ?? 5000) > 0) {
          cur.timer = setTimeout(() => void this.checkTakeovers(), wait + 50);
          cur.timer.unref();
        }
        this.incoming.set(r.officeId, cur);
        // seenAt = proof that a live SaturnLoft holds this (S29-2 a), also when it waits for [넘겨주기]
        await answerTakeover(r.root, req.nonce, { seenAt: iso(now), ...(needsConfirm ? {} : { handAt: iso(cur.handAt) }) }).catch(() => false);
        this.opts.log?.('harness takeover requested', { office: r.officeId, requester: req.requester.host, ...(needsConfirm ? { needsConfirm } : { handAt: cur.handAt }) });
        this.emit(r.officeId);
      }
      if (!cur.needsConfirm && now >= cur.handAt) await this.handOver(r, req.nonce, req.requester);
    }
  }

  /** 넘겨주기 (plan-11 §5.2 3): handing-over → 배정 멈춤·기다림·저장 → 런타임 정지 → 잠금 삭제 → ack */
  private async handOver(r: HarnessRuntime, nonce: string, to: { instanceId: string; host: string }): Promise<void> {
    const id = r.officeId;
    const prefix = r.runtimeState().prefix;
    this.handing.add(id);
    const inc = this.incoming.get(id);
    if (inc) inc.handingOver = true;
    this.emit(id);
    try {
      await heartbeatLock(r.root, this.opts.lockEnv, 'handing-over').catch(() => 'ok');
      await r.handOver(this.opts.takeoverDrainMs ?? TAKEOVER_DRAIN_MS);
      this.ready = this.ready.filter((x) => x !== r);
      this.map.delete(id);
      this.opts.onHandedOver?.(id);
      await releaseLock(r.root, this.opts.lockEnv).catch(() => false);
      await answerTakeover(r.root, nonce, { ack: nonce, ackAt: iso(this.now()) }).catch(() => false);
      this.moved.set(id, { at: this.now(), host: to.host, requester: to.instanceId, root: r.root, prefix });
      this.incomplete.delete(id);
      this.locked.set(id, { officeId: id, state: 'locked', prefix, planner: this.opts.planner.id });
      this.opts.log?.('harness handed over to another server', { office: id, to: to.host });
    } finally {
      if (inc?.timer) clearTimeout(inc.timer);
      this.incoming.delete(id);
      this.handing.delete(id);
    }
    this.emit(id);
  }

  /** 넘겨준 오피스: 요청자가 잠금을 잡았나 (잡으면 locked로, 60초 안에 못 잡으면 다음 scan이 되찾는다 — create) */
  private async watchMoved(): Promise<void> {
    for (const [id, m] of [...this.moved]) {
      const lock = await readLock(m.root, this.opts.lockEnv).catch(() => null);
      if (lock && !lock.stale && lock.instanceId === m.requester) {
        // S29-2 b: a running SaturnLoft beats every 5 s — "taken" only once its heartbeatAt has moved (a written-once lock never does)
        if (m.firstBeat === undefined) m.firstBeat = lock.heartbeatAt ?? '';
        else if ((lock.heartbeatAt ?? '') !== m.firstBeat) m.taken = true;
        const { stale: _s, ...held } = lock;
        this.markLocked(id, m.prefix, held);
      }
    }
  }

  /** 이 오피스의 잠금·이어받기 상태 (요청자 배너: 상대 host · 마지막 신호 · 단계) */
  async takeoverStatus(officeId: string): Promise<HarnessTakeoverStatus | OmaError> {
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    const mine = !!this.running(officeId);
    const out: HarnessTakeoverStatus = { mine };
    const lock = mine ? null : await readLock(info.root, this.opts.lockEnv).catch(() => null);
    if (lock && lock.pid && !(await isMine(lock, this.opts.lockEnv))) {
      const beat = lock.heartbeatAt ? Date.parse(lock.heartbeatAt) : NaN;
      const me = this.me();
      out.heldBy = {
        host: lock.host,
        pid: lock.pid,
        sameMachine: sameMachine(lock, { host: me.host, hostId: this.opts.lockEnv?.hostId !== undefined ? this.opts.lockEnv.hostId : await machineId() }),
        stale: lock.stale,
        ...(Number.isFinite(beat) ? { lastBeatMs: Math.max(0, this.now() - beat) } : {}),
        ...(lock.instanceId ? {} : { oldVersion: true }),
        ...(lock.port ? { port: lock.port } : {}),
      };
    }
    const v = this.view(officeId);
    if (v) out.takeover = v;
    return out;
  }

  /**
   * [여기서 이어받기] (요청자). 잡은 서버가 없거나 멈췄으면 바로 띄운다 (`force`도 이때만). 살아 있으면 `.oma/lock.takeover`를 쓰고 기다린다
   */
  async requestTakeover(officeId: string, body: unknown): Promise<HarnessTakeoverStatus | OmaError> {
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    if (this.running(officeId)) return omaError(409, msg('takeover.alreadyHere'));
    if (this.handing.has(officeId)) return omaError(409, msg('takeover.handingOver'));
    const force = typeof body === 'object' && body !== null && (body as { force?: unknown }).force === true;
    const now = this.now();
    const lock = await readLock(info.root, this.opts.lockEnv).catch(() => null);
    const prev = this.outgoing.get(officeId);
    if (prev?.timer) clearInterval(prev.timer);
    if (!lock || lock.stale || (await isMine(lock, this.opts.lockEnv))) {
      // 아무도 잡고 있지 않다 (멈춘 잠금 포함): 그냥 띄운다. 넘겨줬던 쪽이 직접 되찾을 때도
      this.moved.delete(officeId);
      this.outgoing.set(officeId, { root: info.root, prefix: info.config.prefix, phase: 'waiting', since: now });
      const r = await this.get(officeId);
      if (isOmaError(r)) {
        this.outgoing.delete(officeId);
        return r;
      }
      return this.takeoverStatus(officeId);
    }
    if (force) {
      // S29-2 a: the holder looks alive (pid) but never answered our request (no seenAt in 15 s) — after the user's confirm, take the lock.
      // Only for the same lock that ignored us, within 2 minutes. A real holder notices at its next heartbeat ('lost') and stops
      const u = prev?.unresponsive;
      const same = !!u && u.pid === lock.pid && u.host === lock.host && (u.instanceId ?? '') === (lock.instanceId ?? '') && now - u.at <= FORCE_WINDOW_MS;
      if (!same) return omaError(409, msg('takeover.notStale'));
      this.opts.log?.('harness lock taken from an unresponsive holder (user confirmed)', { office: officeId, pid: lock.pid, host: lock.host });
      await stealLock(info.root, this.opts.lockEnv);
      this.moved.delete(officeId);
      this.map.delete(officeId);
      this.outgoing.set(officeId, { root: info.root, prefix: info.config.prefix, phase: 'waiting', since: now });
      const r = await this.get(officeId);
      if (isOmaError(r)) {
        this.outgoing.delete(officeId);
        return r;
      }
      return this.takeoverStatus(officeId);
    }
    const res = await requestTakeover(info.root, this.me(), now);
    if (!res.ok) {
      if ('busy' in res) {
        this.outgoing.set(officeId, { root: info.root, prefix: info.config.prefix, phase: 'busy', since: now, host: res.busy.host, doneAt: now });
        this.emit(officeId);
        return omaError(409, msg('takeover.busy', { host: res.busy.host }));
      }
      return omaError(500, msg('takeover.failed', { error: res.error }));
    }
    const o: Outgoing = { root: info.root, prefix: info.config.prefix, nonce: res.request.nonce, phase: 'waiting', since: now, host: lock.host };
    const every = this.opts.takeoverPollMs ?? 1000;
    if (every > 0) {
      o.timer = setInterval(() => void this.pollTakeover(officeId), every);
      o.timer.unref();
    }
    this.outgoing.set(officeId, o);
    this.opts.log?.('harness takeover requested from the holder', { office: officeId, holder: lock.host });
    if (!this.locked.has(officeId)) {
      const { stale: _s, ...held } = lock;
      this.markLocked(officeId, info.config.prefix, held);
    }
    this.emit(officeId);
    return this.takeoverStatus(officeId);
  }

  private async finishOutgoing(officeId: string, o: Outgoing, phase: OutgoingPhase, extra: Partial<Outgoing> = {}): Promise<void> {
    if (o.timer) clearInterval(o.timer);
    delete o.timer;
    Object.assign(o, extra, { phase, doneAt: this.now() });
    if (o.nonce) await clearTakeover(o.root, o.nonce).catch(() => false);
    this.opts.log?.('harness takeover request ended', { office: officeId, phase });
  }

  /** 요청자: 요청 파일을 본다 (거절 · 넘겨주는 중 · ack → 잠금 잡고 띄움 · 60초 응답 없음) */
  async pollTakeover(officeId: string): Promise<void> {
    const o = this.outgoing.get(officeId);
    if (!o || !o.nonce || (o.phase !== 'waiting' && o.phase !== 'handing-over')) return;
    const before = `${o.phase}|${o.handAt ?? ''}|${o.awaitingConfirm ?? ''}`;
    const req = await readTakeover(o.root);
    const lock = await readLock(o.root, this.opts.lockEnv).catch(() => null);
    if (req && req.nonce === o.nonce) {
      if (req.rejected) {
        await this.finishOutgoing(officeId, o, 'rejected');
        return this.emit(officeId);
      }
      if (req.ack === o.nonce) return this.takeNow(officeId, o);
      if (req.handAt) o.handAt = Date.parse(req.handAt);
      // the holder saw it but hands over only after a person presses [넘겨주기] there (S29-2 c)
      if (req.seenAt && !req.handAt) o.awaitingConfirm = true;
      if (lock?.state === 'handing-over') o.phase = 'handing-over';
      // S29-2 a: liveness proof — a running SaturnLoft writes seenAt within one scan. None in 15 s → not a running holder
      if (!req.seenAt && lock && this.now() - o.since >= TAKEOVER_LIVENESS_MS) {
        await this.finishOutgoing(officeId, o, 'no-answer', {
          canForce: true,
          unresponsive: { pid: lock.pid, host: lock.host, ...(lock.instanceId ? { instanceId: lock.instanceId } : {}), at: this.now() },
        });
        return this.emit(officeId);
      }
      if (takeoverExpired(req, this.now())) {
        await this.finishOutgoing(officeId, o, 'no-answer', { canForce: !!lock?.stale });
        return this.emit(officeId);
      }
    } else if (!lock || lock.stale) {
      // 요청 파일이 사라졌는데 잠금도 비었다 → 그냥 잡는다
      return this.takeNow(officeId, o);
    } else {
      await this.finishOutgoing(officeId, o, 'failed');
      return this.emit(officeId);
    }
    if (`${o.phase}|${o.handAt ?? ''}|${o.awaitingConfirm ?? ''}` !== before) this.emit(officeId);
  }

  private async takeNow(officeId: string, o: Outgoing): Promise<void> {
    this.map.delete(officeId);
    const r = await this.get(officeId);
    // 성공하면 create()가 done으로 마친다
    if (isOmaError(r) && this.outgoing.get(officeId) === o && o.phase !== 'done') await this.finishOutgoing(officeId, o, 'failed');
    this.emit(officeId);
  }

  /** [그대로 두기] (요청 중): 요청을 거둔다 */
  async cancelTakeover(officeId: string): Promise<HarnessTakeoverStatus | OmaError> {
    const o = this.outgoing.get(officeId);
    if (o) {
      if (o.timer) clearInterval(o.timer);
      if (o.nonce && (o.phase === 'waiting' || o.phase === 'handing-over')) await clearTakeover(o.root, o.nonce).catch(() => false);
      this.outgoing.delete(officeId);
    }
    this.incomplete.delete(officeId);
    this.emit(officeId);
    return this.takeoverStatus(officeId);
  }

  /** [넘겨주기] (보유자, S29-2 c): 확인이 필요한 오피스에서 사람이 넘겨주기를 눌렀다 — 화면에서 누른 것이라 바로 넘겨준다 */
  async acceptTakeover(officeId: string): Promise<HarnessTakeoverStatus | OmaError> {
    const inc = this.incoming.get(officeId);
    const r = this.running(officeId);
    if (!inc || !r || inc.handingOver) return omaError(409, msg('takeover.noRequest'));
    const req = await readTakeover(r.root);
    if (!req || req.nonce !== inc.nonce || !takeoverOpen(req, this.now())) return omaError(409, msg('takeover.noRequest'));
    this.opts.log?.('harness takeover accepted on screen', { office: officeId, requester: inc.host });
    this.takeoverChain = this.takeoverChain.then(() => this.handOver(r, inc.nonce, inc.requester)).catch((err: unknown) => this.opts.log?.('harness hand-over failed', { err: String(err) }));
    await this.takeoverChain;
    return this.takeoverStatus(officeId);
  }

  private async needsConfirm(root: string): Promise<boolean> {
    if (this.opts.takeoverConfirm) return this.opts.takeoverConfirm.get(root).catch(() => true);
    return this.confirmRoots.has(root);
  }

  private async setConfirm(root: string): Promise<void> {
    if (this.opts.takeoverConfirm) await this.opts.takeoverConfirm.set(root, true).catch(() => undefined);
    else this.confirmRoots.add(root);
  }

  /** [거절] (보유자): 받은 요청을 거절한다 */
  async rejectTakeover(officeId: string): Promise<HarnessTakeoverStatus | OmaError> {
    const inc = this.incoming.get(officeId);
    const r = this.running(officeId);
    if (!inc || !r || inc.handingOver) return omaError(409, msg('takeover.noRequest'));
    if (inc.timer) clearTimeout(inc.timer);
    this.incoming.delete(officeId);
    await answerTakeover(r.root, inc.nonce, { rejected: true }).catch(() => false);
    this.opts.log?.('harness takeover rejected', { office: officeId, requester: inc.host });
    this.emit(officeId);
    return this.takeoverStatus(officeId);
  }

  /** 띄워 둔 런타임 (동기, 없으면 undefined) */
  running(officeId: string): HarnessRuntime | undefined {
    return this.ready.find((r) => r.officeId === officeId);
  }

  /** 시작할 때 죽은 pid의 잠금을 회수했나 */
  reclaimedLock(officeId: string): { at: number } | undefined {
    return this.reclaimedLocks.get(officeId);
  }

  /** 런타임을 내렸다가 다시 띄운다 (접두사 변경 등 config를 새로 읽어야 할 때). 잠금은 그대로 유지 */
  async restart(officeId: string): Promise<HarnessRuntime | OmaError> {
    const have = this.map.get(officeId);
    if (have) {
      this.map.delete(officeId);
      const r = await have;
      if (!isOmaError(r)) {
        this.ready = this.ready.filter((x) => x !== r);
        await r.stop();
      }
    }
    return this.get(officeId);
  }

  /** 잠금을 못 잡은 오피스: 상태 locked로 알린다 (잡은 서버가 바뀌었을 때만 다시) */
  private markLocked(officeId: string, prefix: string, heldBy: HarnessLock): void {
    const prev = this.locked.get(officeId)?.lockedBy;
    if (prev && prev.pid === heldBy.pid && prev.host === heldBy.host) return;
    const s: HarnessRuntimeState = { officeId, state: 'locked', prefix, planner: this.opts.planner.id, lockedBy: heldBy };
    this.locked.set(officeId, s);
    this.opts.log?.('harness office locked by another server', { office: officeId, pid: heldBy.pid, host: heldBy.host });
    this.opts.onState?.(this.decorate({ ...s }));
  }

  /** 이미 띄운 런타임의 상태 (예산·리밋, 동기). 잠겨 있으면 locked 상태 */
  peek(officeId: string): HarnessRuntimeState | undefined {
    const s = this.ready.find((r) => r.officeId === officeId)?.runtimeState() ?? this.locked.get(officeId);
    return s && this.decorate({ ...s });
  }

  /** WS 스냅샷용 (동기: 이미 띄운 것 + 잠겨서 못 띄운 것) */
  snapshot(): { tasks: Task[]; runtimes: HarnessRuntimeState[] } {
    return {
      tasks: this.ready.flatMap((r) => r.tasks()).map((t) => redactDeep(t)),
      runtimes: [...this.ready.map((r) => this.decorate(r.runtimeState())), ...[...this.locked.values()].map((s) => this.decorate({ ...s }))],
    };
  }

  async tasks(officeId: string): Promise<OfficeTasks | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const snap = r.snapshot();
    return redactDeep({ ...snap, runtime: this.decorate(snap.runtime) });
  }

  async plan(officeId: string, goal: string, opts?: { origin?: 'chat' }): Promise<{ planner: string; tasks: Task[] } | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    try {
      return { planner: this.opts.planner.id, tasks: redactDeep(await r.plan(goal, opts)) };
    } catch (err) {
      this.opts.log?.('harness.plan failed', { err: String(err), harness: this.opts.planner.id });
      return omaError(500, msg('harness.planFailed'));
    }
  }

  async patch(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const t = await r.patch(taskId, body);
    return isOmaError(t) ? t : redactDeep(t);
  }

  async approveGoal(officeId: string, goalId: string): Promise<HarnessGoal | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    return r.approveGoal(goalId);
  }

  async setCriterion(officeId: string, goalId: string, criterionId: string, passes: unknown): Promise<AcceptanceList | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    return r.setCriterion(goalId, criterionId, passes);
  }

  async contractDecision(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const t = await r.contractDecision(taskId, body);
    return isOmaError(t) ? t : redactDeep(t);
  }

  async protectedDecision(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const t = await r.protectedDecision(taskId, body);
    return isOmaError(t) ? t : redactDeep(t);
  }

  async restartBranch(officeId: string, taskId: string): Promise<Task | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const t = await r.restartBranch(taskId);
    return isOmaError(t) ? t : redactDeep(t);
  }

  async protectedDiff(officeId: string, taskId: string): Promise<{ files: string[]; diff: string } | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const d = await r.protectedDiff(taskId);
    return isOmaError(d) ? d : redactDeep(d);
  }

  async gateDiff(officeId: string, gateId: string): Promise<{ files: string[]; diff: string } | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const d = await r.gateDiff(gateId);
    return isOmaError(d) ? d : redactDeep(d);
  }

  async setPaused(officeId: string, paused: boolean): Promise<HarnessRuntimeState | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    return paused ? r.pause() : r.resume();
  }

  async gates(officeId: string): Promise<Gate[] | OmaError> {
    const r = await this.get(officeId);
    return isOmaError(r) ? r : r.gates();
  }

  /** create: push·pr 게이트 만들기 / approve / reject */
  async gateAction(officeId: string, action: 'create' | 'approve' | 'reject', gateId: string | undefined, body: unknown): Promise<Gate | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    if (action === 'create') return r.createGate((body as { kind?: unknown } | undefined)?.kind);
    if (!gateId) return { error: 'unknown gate', status: 404 };
    return action === 'approve' ? r.approveGate(gateId, body) : r.rejectGate(gateId, body);
  }

  async integration(officeId: string): Promise<IntegrationPreview | OmaError> {
    const r = await this.get(officeId);
    return isOmaError(r) ? r : r.integrationPreview();
  }

  async discardIntegration(officeId: string, body: unknown): Promise<IntegrationPreview | OmaError> {
    const r = await this.get(officeId);
    return isOmaError(r) ? r : r.discardIntegration(body);
  }

  /** 지시·결과 파일 (`.oma/tasks/` 안의 것만) */
  async files(officeId: string, taskId: string): Promise<TaskFiles | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const task = r.tasks().find((t) => t.id === taskId);
    if (!task) return { error: 'unknown task', status: 404 };
    const out: TaskFiles = {};
    const read = async (rel: string | undefined) => {
      if (!rel || isAbsolute(rel)) return undefined;
      const n = normalize(rel).split(sep).join('/');
      if (!n.startsWith(`${TASKS_DIR}/`) || n.includes('..')) return undefined;
      try {
        return { path: n, text: redactSecrets(await readRegularText(join(r.root, n), OMA_STATE_MAX)) };
      } catch {
        return undefined;
      }
    };
    const [instruction, result, detail] = await Promise.all([read(task.instructionPath), read(task.resultPath), read(task.resultPath && detailPathOf(task.resultPath))]);
    if (instruction) out.instruction = instruction;
    if (result) out.result = result;
    if (detail) out.detail = detail;
    return out;
  }
}
