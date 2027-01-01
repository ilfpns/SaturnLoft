import { createHash } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { msg, ranTests, type Gate, type MergeCard, type MergeDoneData, type Msg, type NewRoleCard, type AgentCreatedData, type MasterHead, type InboxItem, type OfficeInbox, type PaneStartResult, type PermissionWait, type ProgressEvent, type ProposalCard, type QuestionData, type RoleDef, type Task, type HarnessGoal } from '@oma/shared';
import { catalogRoles, isRoleAgent, masterQuestionText, roleFromProposal, type ChatProposal, parseMasterAnswer, proposalGoalText, proposalRel, routeQuestion, validateChatProposal, chatTurnNote, PROPOSAL_FILE_MAX } from '@oma/harness-core';
import {
  INTEGRATION_BRANCH,
  failureInfo,
  judgeScreen,
  ledgerText,
  openItems,
  ProgressStore,
  ProgressTracker,
  parsePermissionPrompt,
  parseChoiceQuestion,
  readRegularText,
  touchesProtected,
  untrustedBlock,
  type GitPort,
  type GuardPolicy,
  type HarnessRuntime,
  type HerdrExec,
} from '@oma/harness-runtime';
import { isOmaError, omaError, type OmaError } from '../oma/service.ts';
import { buildInbox, masterHead } from './inbox.ts';
import { roleSummary } from '../oma/teamTrust.ts';

/**
 * NS1a (plan-16 §0.5 · D108 · D117 · D118, brief-34 M1–M3·§3-4) — Master 대화의 서버 쪽:
 * - 대화 턴 → 제안 파일 → "이걸 목표로 만들까요?" 카드 (수락 → 목표, origin chat)
 * - 진행 줄: 대화에서 만든 목표의 Task·게이트 상태를 서버 이벤트로 (`.oma/chat/progress.jsonl`, ws `progress`)
 * - main 합치기 카드 데이터 + "다시 고쳐 달라고 하기", 합친 뒤 결과 요약
 * - 최소 경로 B: Claude pane의 권한 질문을 읽어 "이번 한 번 허용"·"안 돼요" 키 하나
 * 대화 전송(lead pane에 글 보내기·답 모으기)은 dev3-46 대화 서비스 — 여기는 그 턴에 붙는 일만 한다 (chatTurn·afterChatTurn)
 */

export interface MasterOffice {
  root: string;
  prefix: string;
  roles: () => Promise<RoleDef[]>;
  /** 작업자 언어 (새 역할 파일의 lang) */
  lang?: string;
}

/** 새 역할 파일 쓰기·pane 띄우기 (NS1b, RoleService) */
export interface MasterRolePort {
  create(officeId: string, name: string, text: string): Promise<{ file: string } | OmaError>;
  start(officeId: string, name: string): Promise<PaneStartResult | OmaError>;
  /** dev2-44 B4: the user's accept approves these new roles in the D78 team record (only these; only if a record exists) */
  approve?(officeId: string, names: string[]): Promise<void>;
}

export interface MasterFlowOptions {
  office: (officeId: string) => Promise<MasterOffice | OmaError>;
  /** 오피스 런타임 (없으면 띄운다) */
  runtime: (officeId: string) => Promise<HarnessRuntime | OmaError>;
  /** git 읽기 (합치기 카드의 파일 상태) */
  git?: GitPort | undefined;
  /** herdr CLI (권한 질문 읽기·키 보내기) */
  herdr?: HerdrExec | undefined;
  /** dev2-48: while a question is open, re-read its screen this often (ms; 0 = only on task changes) — the card follows the screen */
  permRecheckMs?: number;
  /**
   * dev2-49: type a "Type something" answer into the pane (`pane send-text`). Off by default until verified on a real Claude
   * pane (does the number key focus the text field, or submit?) — the card then points to the terminal
   */
  freeTextAnswers?: boolean;
  /** 대화 턴의 lead 정책 (D104 outputs = 그 턴의 제안 파일 하나) */
  guard?: { write(root: string, agent: string, policy: GuardPolicy): Promise<void> } | undefined;
  broadcast: (officeId: string, event: ProgressEvent) => void;
  /** 새 역할 만들기 (없으면 제안의 새 역할을 받지 않는다) */
  roles?: MasterRolePort | undefined;
  /** 이어받기·넘겨주기 중 (그동안 새 역할 없음) */
  takeoverBusy?: (officeId: string) => boolean;
  /** 함·머리 (S2): 띄우지 않고 지금 도는 런타임만 · 넘겨주기 상태 · 개수가 바뀌면 알림 */
  peekRuntime?: (officeId: string) => HarnessRuntime | undefined;
  takeoverPhase?: (officeId: string) => 'handing-over' | 'moved' | undefined;
  onInbox?: (officeId: string, count: number, head: MasterHead, asking: string[]) => void;
  now?: () => number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

/** 권한 질문 화면을 읽는 줄 수 */
const PERM_LINES = 120;
const HERDR_MS = 10_000;
/** re-checks of a watched pane without a question before it's dropped (× permRecheckMs) */
const WATCH_CHECKS = 10;

interface OfficeState {
  tracker: ProgressTracker;
  store: ProgressStore;
  root: string;
  /** 대화 턴 번호 (lead마다) */
  turns: Map<string, number>;
  /** 작업자 질문 번호 (lead마다) */
  questions: Map<string, number>;
  /** 실패 카드 데이터용 (D113): 마지막으로 본 역할·게이트·목표 */
  ctx: { roles: RoleDef[]; gates: Gate[]; goals: HarnessGoal[] };
}

/** herdr agent name (`<prefix>-<role>`) — no path characters */
const AGENT_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export class MasterFlow {
  private readonly offices = new Map<string, Promise<OfficeState | OmaError>>();
  /** 알림 처리 중인 일 (onTask·onGates·함 갱신은 기다리지 않고 돈다) — idle()이 기다린다 */
  private readonly inflight = new Set<Promise<unknown>>();

  private track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    void p.then(
      () => this.inflight.delete(p),
      () => this.inflight.delete(p),
    );
    return p;
  }

  /** 처리 중인 알림이 모두 끝날 때까지 (테스트·종료) */
  async idle(): Promise<void> {
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  /** 수락 중인 카드 (sec-31 S31-4) */
  private readonly accepting = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly opts: MasterFlowOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** dev2-48: watched panes per office → checks left without a question (re-read every permRecheckMs) */
  private readonly watching = new Map<string, Map<string, number>>();
  private permTimer: NodeJS.Timeout | undefined;

  stop(): void {
    if (this.permTimer) clearInterval(this.permTimer);
    this.permTimer = undefined;
  }

  private state(officeId: string): Promise<OfficeState | OmaError> {
    let p = this.offices.get(officeId);
    if (!p) {
      p = (async () => {
        const o = await this.opts.office(officeId);
        if (isOmaError(o)) return o;
        const tracker = new ProgressTracker(this.now);
        const store = new ProgressStore(o.root, this.now);
        tracker.load(await store.load());
        const st: OfficeState = { tracker, store, root: o.root, turns: new Map(), questions: new Map(), ctx: { roles: [], gates: [], goals: [] } };
        tracker.failureOf = (t) => failureInfo(t, { officeId, roles: st.ctx.roles, gates: st.ctx.gates, goal: st.ctx.goals.find((g) => g.goalId === t.planGoalId) });
        return st;
      })();
      this.offices.set(officeId, p);
      void p.then((s) => {
        if (isOmaError(s) && this.offices.get(officeId) === p) this.offices.delete(officeId);
      });
    }
    return p;
  }

  private async emit(officeId: string, s: OfficeState, events: readonly ProgressEvent[]): Promise<void> {
    for (const e of events) {
      await s.store.put(e, () => s.tracker.events()).catch((err: unknown) => this.opts.log?.('master progress save failed', { office: officeId, err: String(err) }));
      this.opts.broadcast(officeId, e);
    }
    if (events.length) void this.track(this.refreshInbox(officeId));
  }

  /** GET …/master/feed — 지금 줄들 (시각 순) */
  async feed(officeId: string): Promise<{ events: ProgressEvent[] } | OmaError> {
    const s = await this.state(officeId);
    if (isOmaError(s)) return s;
    return { events: s.tracker.events() };
  }

  // ─── 대화 턴 → 제안 카드 (D117) ────────────────────────────

  /**
   * 대화 턴 준비 (dev3-46 대화 서비스가 lead에게 보내기 직전에 부른다): 턴 번호, lead 글 끝에 붙일 안내, lead 정책(outputs = 이 턴 제안 파일 하나)
   */
  async chatTurn(officeId: string, lead: string): Promise<{ n: number; note: string; proposalPath: string } | OmaError> {
    const s = await this.state(officeId);
    if (isOmaError(s)) return s;
    const o = await this.opts.office(officeId);
    if (isOmaError(o)) return o;
    // sec-30 S30-4: lead becomes part of file names (proposal, guard policy) — a plain herdr agent name only
    if (!lead.startsWith(`${o.prefix}-`) || !AGENT_RE.test(lead)) return omaError(400, msg('master.badLead'));
    const seen = await readdir(join(s.root, '.oma', 'tasks')).catch(() => [] as string[]);
    const re = new RegExp(`^${lead.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}--chat-(\\d+)-proposal\\.json$`);
    const onDisk = Math.max(0, ...seen.map((f) => Number(re.exec(f)?.[1] ?? 0)));
    const n = Math.max(onDisk, s.turns.get(lead) ?? 0) + 1;
    s.turns.set(lead, n);
    const proposalPath = join(s.root, proposalRel(lead, n));
    if (this.opts.guard) {
      const roles = await o.roles();
      const role = roles.find((r) => isRoleAgent(lead, o.prefix, r.name, roles.map((x) => x.name)));
      // sec-30 S30-3: a chat turn never edits the repo (read-only + this turn's proposal file), and it must not replace the policy
      // of a task the lead is running right now (that task's owns/outputs stay; the proposal then can't be written this turn)
      const rt = await this.opts.runtime(officeId);
      const busy = !isOmaError(rt) && rt.tasks().some((t) => t.status === 'running' && t.assigneeName === lead);
      if (!busy) await this.opts.guard.write(s.root, lead, { role: role?.name ?? 'master', readOnly: true, workdir: s.root, root: s.root, paths: [], owns: [], taskId: `chat-${n}`, outputs: [proposalPath] });
    }
    return { n, note: chatTurnNote(lead, n, s.root), proposalPath };
  }

  /**
   * 대화 턴이 끝남 (lead 답을 모은 뒤): 제안 파일이 있으면 검사해 카드, 틀렸으면 "제안을 만들지 못했어요(<이유>)", 없으면(그냥 대화) 아무것도 없음
   */
  async afterChatTurn(officeId: string, lead: string, n: number): Promise<ProgressEvent | undefined | OmaError> {
    const s = await this.state(officeId);
    if (isOmaError(s)) return s;
    const o = await this.opts.office(officeId);
    if (isOmaError(o)) return o;
    if (!Number.isInteger(n) || n < 1 || !lead.startsWith(`${o.prefix}-`) || !AGENT_RE.test(lead)) return omaError(400, msg('master.badTurn'));
    let text: string;
    try {
      text = await readRegularText(join(s.root, proposalRel(lead, n)), PROPOSAL_FILE_MAX);
    } catch {
      return undefined; // 그냥 대화
    }
    const roles = (await o.roles()).map((r) => r.name);
    const catalog = catalogRoles(o.lang ?? 'en');
    const check = validateChatProposal(text, roles, this.opts.roles ? catalog : undefined);
    const id = `proposal:${lead}:${n}`;
    const e = check.ok
      ? s.tracker.put(id, { kind: 'chat.proposal', agent: lead, data: this.card(`${lead}:${n}`, check.value, o, catalog) as unknown as Record<string, unknown> })
      : s.tracker.put(id, { kind: 'chat.proposal.invalid', agent: lead, data: { reason: check.reason } });
    if (e) await this.emit(officeId, s, [e]);
    return e ?? s.tracker.get(id);
  }

  /** 검사된 제안 → 카드 (새 역할 블록 포함) */
  private card(proposalId: string, v: ChatProposal, o: MasterOffice, catalog: readonly RoleDef[], over: Partial<ProposalCard> = {}): ProposalCard {
    const { newRoles, deferredRoles, ...rest } = v;
    const blocks: NewRoleCard[] = newRoles.map((r) => {
      const base = catalog.find((c) => c.name === r.base)!;
      return { name: r.name, agent: `${o.prefix}-${r.name}`, base: r.base, description: r.description, paths: r.paths.length ? r.paths : [...base.permissions.paths], kind: r.kind, write: base.permissions.write, git: base.permissions.git };
    });
    return { proposalId, ...rest, ...(deferredRoles.length ? { deferredRoles } : {}), ...(blocks.length ? { newRoles: blocks } : {}), state: 'open', ...over };
  }

  /**
   * dev2-46 "한 명 더": another pane of a role started (`<prefix>-<role>-N`) — the same "agent added" line and green "new" border
   * as a role made from a proposal, until that agent's first task ends
   */
  async noteAgentAdded(officeId: string, agent: string, role: RoleDef): Promise<void> {
    const s = await this.state(officeId);
    if (isOmaError(s)) return;
    const data: AgentCreatedData = { agent, role: role.name, base: role.name, kind: role.kind === 'codex' ? 'codex' : 'claude', colorSeed: this.colorSeed(agent), new: true };
    const e = s.tracker.put(`agent:${agent}`, { kind: 'agent.created', agent, role: role.name, link: { kind: 'agent', id: agent }, data: data as unknown as Record<string, unknown> });
    if (e) await this.emit(officeId, s, [e]);
  }

  /** 새 행성 색 씨앗 (0–359) */
  private colorSeed(agent: string): number {
    let h = 2166136261;
    for (const ch of agent) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    return h % 360;
  }

  /**
   * [목표 만들기] — 사용자가 고친 목표·기준·새 역할 (다시 검사) → (새 역할 파일 + pane) → 계획 (origin chat).
   * 새 역할 거절: 2개 넘음·이미 있는 이름·예산 다 됐는데 쓰기 역할·이어받기 중
   */
  async accept(officeId: string, proposalId: string, body: unknown): Promise<ProgressEvent | OmaError> {
    // sec-31 S31-4: 카드마다 한 번에 하나 — 동시에 두 번 누르면 계획이 두 번 생기지 않게
    const key = `${officeId}\u0000${proposalId}`;
    if (this.accepting.has(key)) return omaError(409, msg('master.proposalBusy'));
    this.accepting.add(key);
    try {
      return await this.acceptNow(officeId, proposalId, body);
    } finally {
      this.accepting.delete(key);
    }
  }

  private async acceptNow(officeId: string, proposalId: string, body: unknown): Promise<ProgressEvent | OmaError> {
    const s = await this.state(officeId);
    if (isOmaError(s)) return s;
    const o = await this.opts.office(officeId);
    if (isOmaError(o)) return o;
    const id = `proposal:${proposalId}`;
    const cur = s.tracker.get(id);
    if (!cur || cur.kind !== 'chat.proposal') return omaError(404, msg('master.noProposal'));
    const card = cur.data as unknown as ProposalCard;
    if (card.state !== 'open' && card.state !== 'partial') return omaError(409, msg('master.proposalDecided'));
    // sec-31 S31-3: 이 카드가 이미 만든 역할은 "이미 있음"으로 보지 않고 이어서 (파일은 다시 쓰지 않는다)
    const createdRoles = new Set(card.createdRoles ?? []);
    const b = (typeof body === 'object' && body !== null ? body : {}) as { goal?: unknown; criteria?: unknown; newRoles?: unknown };
    // "고칠 곳 바꾸기": 새 역할 편집(name·description·base·paths·runner)도 처음부터 다시 검사한다. [지금 팀에게 맡기기] = newRoles: []
    const cardRoles = (card.newRoles ?? []).map((r) => ({ name: r.name, base: r.base, description: r.description, paths: r.paths, runner: r.kind }));
    const edited = {
      goal: b.goal ?? card.goal,
      criteria: b.criteria ?? card.criteria,
      roles: card.roles,
      ...(card.tierHint ? { tierHint: card.tierHint } : {}),
      ...((b.newRoles ?? cardRoles) instanceof Array && ((b.newRoles ?? cardRoles) as unknown[]).length ? { newRoles: b.newRoles ?? cardRoles } : {}),
    };
    const officeRoles = await o.roles();
    const catalog = catalogRoles(o.lang ?? 'en');
    const check = validateChatProposal(
      JSON.stringify(edited),
      officeRoles.map((r) => r.name).filter((n) => !createdRoles.has(n)),
      this.opts.roles ? catalog : undefined,
    );
    if (!check.ok) return omaError(400, msg('master.proposalInvalid', { reason: check.reason }));
    if (check.value.deferredRoles.length) return omaError(409, msg('master.rolesUnavailable'));
    const rt = await this.opts.runtime(officeId);
    if (isOmaError(rt)) return rt;
    const newRoles = check.value.newRoles;
    const toCreate = newRoles.filter((r) => !createdRoles.has(r.name));
    if (toCreate.length) {
      if (this.opts.takeoverBusy?.(officeId)) return omaError(409, msg('master.takeoverBusy'));
      const writes = toCreate.filter((r) => catalog.find((c) => c.name === r.base)?.permissions.write);
      if (writes.length && rt.runtimeState().budget?.state === 'stop') return omaError(409, msg('master.budgetStop', { roles: writes.map((r) => r.name).join(', ') }));
    }
    // 새 역할: 파일 (앱이 씀 → 역할 지문 기록) → pane (보호 설정, 일반 권한 모드, 폴더 신뢰 질문은 사용자가) → 줄
    const roleEvents: ProgressEvent[] = [];
    const partial = async (): Promise<void> => {
      const e = s.tracker.put(id, { kind: 'chat.proposal', data: { ...card, state: 'partial', createdRoles: [...createdRoles] } as unknown as Record<string, unknown> });
      if (e) roleEvents.push(e);
      await this.emit(officeId, s, roleEvents.splice(0));
    };
    for (const nr of newRoles) {
      const agent = `${o.prefix}-${nr.name}`;
      if (!createdRoles.has(nr.name)) {
        const { text } = roleFromProposal(nr, catalog, o.lang ?? 'en');
        const made = await this.opts.roles!.create(officeId, nr.name, text);
        if (isOmaError(made)) {
          if (createdRoles.size) await partial();
          return made;
        }
        createdRoles.add(nr.name);
        // the accept is the user's approval of this role (D78) — before its pane starts, so Tasks / restart don't ask again
        await this.opts.roles!.approve?.(officeId, [nr.name]).catch((e: unknown) => this.opts.log?.('master role approve failed', { office: officeId, role: nr.name, error: String(e) }));
        const data: AgentCreatedData = { agent, role: nr.name, base: nr.base, kind: nr.kind, colorSeed: this.colorSeed(agent), new: true };
        const ev = s.tracker.put(`agent:${agent}`, { kind: 'agent.created', agent, role: nr.name, link: { kind: 'agent', id: agent }, data: data as unknown as Record<string, unknown> });
        if (ev) roleEvents.push(ev);
        await partial();
      } else if (['ready', 'trust-pending'].includes(String(s.tracker.get(`pane:${agent}`)?.data?.state))) continue; // 이미 떠 있음 → pane은 다시 띄우지 않는다
      const started = await this.opts.roles!.start(officeId, nr.name);
      const pe = isOmaError(started)
        ? s.tracker.put(`pane:${agent}`, { kind: 'pane.started', agent, role: nr.name, link: { kind: 'agent', id: agent }, data: { state: 'failed', reason: started.errorMsg ?? started.error } })
        : s.tracker.put(`pane:${agent}`, { kind: 'pane.started', agent, role: nr.name, link: { kind: 'agent', id: agent }, data: { state: started.state, paneId: started.paneId } });
      if (pe) roleEvents.push(pe);
      this.opts.log?.('master role created', { office: officeId, role: nr.name, base: nr.base, pane: isOmaError(started) ? 'failed' : started.state });
    }
    await this.emit(officeId, s, roleEvents);
    // 리더 계획이 없으면 (Task를 바로 넣음) 새 쓰기 역할 하나에 맡긴다 — 대기열에 넣기 전에 정해서 다른 담당에게 먼저 가지 않는다.
    // 리더 계획이면 무시 (planner가 오피스 역할에서 고른다 — 새 역할 파일은 이미 있다)
    const writer = newRoles.filter((r) => catalog.find((c) => c.name === r.base)?.permissions.write);
    const tasks = await rt.plan(proposalGoalText(check.value), { origin: 'chat', ...(writer.length === 1 ? { role: writer[0]!.name } : {}) });
    const goalId = tasks.find((t) => t.planGoalId)?.planGoalId;
    const taskIds = tasks.map((t) => t.id);
    const created = s.tracker.goalCreated(goalId, goalId ? [] : taskIds, { goal: check.value.goal, ...(check.value.tierHint ? { tier: check.value.tierHint } : {}), proposalId });
    const accepted = this.card(proposalId, check.value, o, catalog, { state: 'accepted', ...(goalId ? { goalId } : {}), taskIds, ...(createdRoles.size ? { createdRoles: [...createdRoles] } : {}) });
    const done = s.tracker.put(id, { kind: 'chat.proposal', data: accepted as unknown as Record<string, unknown> });
    await this.emit(officeId, s, [...(done ? [done] : []), ...created]);
    // 이미 만들어진 Task들 (리더 계획이 없으면 바로 대기열) → 줄
    await this.syncTasks(officeId, s, rt);
    this.opts.log?.('master proposal accepted', { office: officeId, proposal: proposalId, goal: goalId, tasks: taskIds.length });
    return s.tracker.get(id)!;
  }

  /** [대화만] — 아무것도 만들지 않는다 */
  async dismiss(officeId: string, proposalId: string): Promise<ProgressEvent | OmaError> {
    const s = await this.state(officeId);
    if (isOmaError(s)) return s;
    const id = `proposal:${proposalId}`;
    const cur = s.tracker.get(id);
    if (!cur || cur.kind !== 'chat.proposal') return omaError(404, msg('master.noProposal'));
    const card = cur.data as unknown as ProposalCard;
    if (this.accepting.has(`${officeId}\u0000${proposalId}`)) return omaError(409, msg('master.proposalBusy'));
    if (card.state !== 'open' && card.state !== 'partial') return omaError(409, msg('master.proposalDecided'));
    const e = s.tracker.put(id, { kind: 'chat.proposal', data: { ...card, state: 'dismissed' } });
    if (e) await this.emit(officeId, s, [e]);
    return s.tracker.get(id)!;
  }

  // ─── 진행 줄 (D118) ─────────────────────────────────────

  private async syncTasks(officeId: string, s: OfficeState, rt: HarnessRuntime): Promise<void> {
    const tasks = rt.tasks();
    const out: ProgressEvent[] = [];
    for (const t of tasks) out.push(...s.tracker.onTask(t));
    out.push(...s.tracker.onGoals(rt.goals(), tasks, rt.gates()));
    await this.emit(officeId, s, out);
  }

  /** 런타임 Task 알림 (app의 onTask) */
  onTask(officeId: string, task: Task, rt: HarnessRuntime | undefined): Promise<void> {
    return this.track(this.onTaskNow(officeId, task, rt));
  }

  /** 실패 카드 데이터용 문맥 갱신 (역할은 파일에서 다시 읽는다) */
  private async refreshCtx(officeId: string, s: OfficeState, rt: HarnessRuntime): Promise<void> {
    const o = await this.opts.office(officeId);
    s.ctx = { roles: isOmaError(o) ? s.ctx.roles : await o.roles().catch(() => s.ctx.roles), gates: rt.gates(), goals: rt.goals() };
  }

  private async onTaskNow(officeId: string, task: Task, rt: HarnessRuntime | undefined): Promise<void> {
    const s = await this.state(officeId);
    if (isOmaError(s) || !rt) return;
    if (task.status === 'failed') await this.refreshCtx(officeId, s, rt);
    const out = [...s.tracker.onTask(task), ...s.tracker.onGoals(rt.goals(), rt.tasks(), rt.gates())];
    await this.emit(officeId, s, out);
    await this.noteTeamApproval(officeId, s, rt);
    // qa-38 B4: the goal's last work task finished → its merge card may show now (the gate itself may not change again)
    if ((task.status === 'done' || task.status === 'skipped') && s.tracker.isTracked(task) && rt.gates().some((g) => g.kind === 'merge-main' && g.status === 'pending')) await this.onGatesNow(officeId, rt.gates(), rt);
    // D111: 끝난 작업의 needs-decision → Master 먼저 (기준·권한·비용·보호 파일은 사용자)
    if ((task.status === 'done' || task.status === 'failed') && task.summary && !task.kind && !task.reviewOf) await this.noteQuestions(officeId, s, task, rt);
    await this.pumpQuestions(officeId, s, rt);
    // 담당이 승인·질문 화면에서 멈춤 → 권한 질문 줄 (경로 B)
    // dev2-48: any task of this office's harness, whatever the goal source (chat, API, Tasks goal box)
    if (task.assigneeName) {
      if (task.status === 'running' && (task.attention === 'approval-waiting' || task.attention === 'agent-blocked')) await this.notePermission(officeId, s, task.assigneeName, task);
      else await this.clearPermission(officeId, s, task.assigneeName);
    }
    void this.track(this.refreshInbox(officeId));
  }

  /**
   * dev2-56 (qa-38 B1): a team made outside the app and never OK'd — one card in the chat ("이 팀에 일을 맡길까요?", each role and
   * what it may do) while any task waits on it; [맡기기] is the inbox's approve-team call. After the OK the line says so
   */
  private async noteTeamApproval(officeId: string, s: OfficeState, rt: HarnessRuntime): Promise<void> {
    const waiting = rt.tasks().filter((t) => t.attention === 'team-approval' && t.status === 'queued');
    const prev = s.tracker.get('team:approval');
    if (!waiting.length && prev?.data?.state !== 'waiting') return;
    const prefix = rt.runtimeState().prefix;
    if (!waiting.length) {
      const e = s.tracker.put('team:approval', { kind: 'team.approval', data: { ...prev?.data, state: 'approved', prefix } });
      if (e) await this.emit(officeId, s, [e]);
      return;
    }
    // the role files as they are now (the card lists what each may do) — read here, not from the failure-card context
    const o = await this.opts.office(officeId);
    const defs = isOmaError(o) ? [] : await o.roles().catch(() => [] as RoleDef[]);
    const roles = [...defs].sort((a, b) => Number(!!b.orchestrator) - Number(!!a.orchestrator) || a.name.localeCompare(b.name)).map(roleSummary);
    const e = s.tracker.put('team:approval', { kind: 'team.approval', data: { state: 'waiting', prefix, roles, taskIds: waiting.map((t) => t.id) } });
    if (e) await this.emit(officeId, s, [e]);
  }

  /** 런타임 게이트 알림 (app의 onGates) */
  onGates(officeId: string, gates: Gate[], rt: HarnessRuntime | undefined): Promise<void> {
    return this.track(this.onGatesNow(officeId, gates, rt));
  }

  private async onGatesNow(officeId: string, gates: Gate[], rt: HarnessRuntime | undefined): Promise<void> {
    const s = await this.state(officeId);
    if (isOmaError(s) || !rt) return;
    s.ctx = { ...s.ctx, gates: [...gates], goals: rt.goals() };
    const tasks = rt.tasks();
    // 합치기 전에 남겨 둔 파일 목록 (줄이 merge.done으로 바뀌면 데이터가 새로 쓰인다)
    const saved = new Map(gates.map((g) => [g.id, s.tracker.get(`merge:${g.id}`)?.data?.files as MergeDoneData['files'] | undefined]));
    const events = s.tracker.onGates(gates, tasks);
    const out: ProgressEvent[] = [];
    for (const e of events) {
      const gate = gates.find((g) => g.id === e.data?.gateId);
      if (!gate) continue;
      if (e.kind === 'merge.waiting') {
        // 합치기 전에 파일 상태를 남겨 둔다 (합친 뒤에는 diff가 비어 결과 요약에 쓸 수 없다)
        // (again whenever another task joins the gate: the tracker writes a new line then — qa-30 A1)
        const files = await this.fileStatus(s.root, gate).catch(() => []);
        out.push(s.tracker.put(e.id, { kind: e.kind, data: { ...e.data, files } }) ?? e);
      } else if (e.kind === 'merge.done') {
        const waited = saved.get(gate.id) ?? [];
        const ids = (e.data?.taskIds as string[] | undefined) ?? [];
        const summaries = ids.flatMap((id) => {
          const t = tasks.find((x) => x.id === id);
          return t?.summary ? [{ taskId: id, title: t.title, text: t.summary.slice(0, 2000) }] : [];
        });
        const data: MergeDoneData = { gateId: gate.id, files: waited.length ? waited : await this.fileStatus(s.root, gate).catch(() => []), summaries };
        out.push(s.tracker.put(e.id, { kind: 'merge.done', data: data as unknown as Record<string, unknown> }) ?? e);
      } else out.push(e);
    }
    out.push(...s.tracker.onGoals(rt.goals(), tasks, gates));
    await this.emit(officeId, s, out);
    void this.track(this.refreshInbox(officeId));
  }

  /** 합치기 대상 파일 상태 (`to...from`, 이름 바꾸기 없이) */
  private async fileStatus(root: string, gate: Gate): Promise<MergeDoneData['files']> {
    if (!this.opts.git || !gate.detail) {
      return (gate.detail?.files ?? []).map((f) => ({ path: f.path, status: 'M' as const }));
    }
    const out = await this.opts.git.git(['diff', '--no-ext-diff', '--no-textconv', '--name-status', '--no-renames', '-z', `${gate.detail.to}...${gate.detail.from}`], { cwd: root, timeoutMs: 30_000 });
    const parts = out.split('\0');
    const files: MergeDoneData['files'] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const st = parts[i]!.charAt(0);
      const path = parts[i + 1]!;
      if (!path) continue;
      files.push({ path, status: st === 'A' ? 'A' : st === 'D' ? 'D' : 'M' });
    }
    return files.slice(0, 500);
  }

  // ─── 작업자 질문 (D111): Master가 먼저, 아니면 사용자 ───────────────

  /** lead herdr 이름 (오피스의 Claude orchestrator) */
  private async leadOf(o: MasterOffice): Promise<string | undefined> {
    const lead = (await o.roles()).find((r) => r.orchestrator && r.kind === 'claude');
    return lead ? `${o.prefix}-${lead.name}` : undefined;
  }

  private qRel(lead: string, n: number, answer = false): string {
    return `.oma/tasks/${lead}--q-${n}${answer ? '-answer' : ''}.md`;
  }

  /** 결과 요약의 needs-decision 줄마다 질문 하나 (같은 Task·같은 줄은 한 번) */
  private async noteQuestions(officeId: string, s: OfficeState, task: Task, rt: HarnessRuntime): Promise<void> {
    const items = openItems(task.summary ?? '').filter((i) => i.field === 'needs-decision');
    const out: ProgressEvent[] = [];
    items.slice(0, 5).forEach((item, i) => {
      const id = `question:${task.id}:${task.attempts ?? 0}:${i}`;
      if (s.tracker.get(id)) return;
      const text = ledgerText(item.text, 400);
      const route = routeQuestion(text);
      const data: QuestionData = { qid: `${task.id}:${task.attempts ?? 0}:${i}`, taskId: task.id, taskTitle: task.title, text, to: route.to, ...(route.to === 'user' ? { topic: route.topic } : {}), state: route.to === 'user' ? 'open' : 'queued' };
      const e = s.tracker.put(id, { kind: 'question.asked', taskId: task.id, goalId: task.planGoalId, agent: task.assigneeName, role: task.role, link: { kind: 'task', id: task.id }, data: data as unknown as Record<string, unknown> });
      if (e) out.push(e);
    });
    await this.emit(officeId, s, out);
    if (out.length) this.opts.log?.('master questions noted', { office: officeId, task: task.id, n: out.length });
    void rt;
  }

  /**
   * Master에게 갈 질문을 보내고 (lead가 입력을 기다릴 때만, 한 번에 하나), 답 파일을 모은다.
   * lead가 없거나 답이 `ASK USER`면 사용자에게. 답은 진행 줄 + 목표 원장 Decisions에 남는다
   */
  private async pumpQuestions(officeId: string, s: OfficeState, rt: HarnessRuntime): Promise<void> {
    const o = await this.opts.office(officeId);
    if (isOmaError(o)) return;
    const open = s.tracker.events().filter((e) => e.kind === 'question.asked' && (e.data as unknown as QuestionData).to === 'master');
    if (!open.length) return;
    const lead = await this.leadOf(o);
    const out: ProgressEvent[] = [];
    const toUser = (e: ProgressEvent, topic: QuestionData['topic']) => {
      const d = e.data as unknown as QuestionData;
      const n = s.tracker.put(e.id, { kind: 'question.asked', data: { ...d, to: 'user', topic, state: 'open' } as unknown as Record<string, unknown> });
      if (n) out.push(n);
    };
    // 1) 이미 물어본 것: 답 파일
    for (const e of open) {
      const d = e.data as unknown as QuestionData & { file?: string; n?: number };
      if (d.state !== 'asked' || !d.n || !lead) continue;
      const text = await readRegularText(join(s.root, this.qRel(lead, d.n, true)), 16 * 1024).catch(() => undefined);
      const a = text === undefined ? undefined : parseMasterAnswer(text);
      if (!a) continue;
      if ('askUser' in a) toUser(e, 'master-deferred');
      else {
        const done = s.tracker.put(e.id, { kind: 'question.answered', data: { ...d, state: 'answered', answer: a.answer, by: 'master' } as unknown as Record<string, unknown> });
        if (done) out.push(done);
        const t = rt.tasks().find((x) => x.id === d.taskId);
        if (t?.planGoalId) await rt.recordDecision(t.planGoalId, `${d.taskId} asked: ${d.text} → Master: ${a.answer} (by: master)`);
      }
    }
    // 2) 아직 안 보낸 것: lead 없음 → 사용자, lead가 입력을 기다리면 하나 보낸다
    const queued = open.filter((e) => (e.data as unknown as QuestionData).state === 'queued' && !out.some((x) => x.id === e.id));
    const asking = open.some((e) => (e.data as unknown as QuestionData).state === 'asked' && !out.some((x) => x.id === e.id));
    if (queued.length && (!lead || !this.opts.herdr)) for (const e of queued) toUser(e, 'master-unavailable');
    // lead가 Task를 하는 중이면 그 Task의 정책·입력을 건드리지 않는다 (다음 알림에서 다시)
    else if (queued.length && !asking && !rt.tasks().some((t) => t.status === 'running' && t.assigneeName === lead)) {
      const screen = await this.opts.herdr!(['agent', 'read', lead!, '--source', 'recent-unwrapped', '--lines', '80'], HERDR_MS).catch(() => undefined);
      if (screen === undefined) for (const e of queued) toUser(e, 'master-unavailable');
      else if (judgeScreen(screen).state === 'ready') {
        const e = queued[0]!;
        const d = e.data as unknown as QuestionData;
        const seen = await readdir(join(s.root, '.oma', 'tasks')).catch(() => [] as string[]);
        const re = new RegExp(`^${lead!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}--q-(\\d+)\\.md$`);
        const n = Math.max(0, s.questions.get(lead!) ?? 0, ...seen.map((f) => Number(re.exec(f)?.[1] ?? 0))) + 1;
        s.questions.set(lead!, n);
        const answerAbs = join(s.root, this.qRel(lead!, n, true));
        try {
          if (this.opts.guard) {
            const roles = await o.roles();
            const role = roles.find((r) => isRoleAgent(lead!, o.prefix, r.name, roles.map((x) => x.name)));
            // sec-30 S30-3 rule: answering never edits the repo — read-only + this question's answer file only
            await this.opts.guard.write(s.root, lead!, { role: role?.name ?? 'master', readOnly: true, workdir: s.root, root: s.root, paths: [], owns: [], taskId: `q-${n}`, outputs: [answerAbs] });
          }
          await writeFile(join(s.root, this.qRel(lead!, n)), masterQuestionText({ taskId: d.taskId, taskTitle: d.taskTitle, text: d.text, answerPath: answerAbs, fence: untrustedBlock }), { flag: 'wx', mode: 0o600 });
          await this.opts.herdr!(['agent', 'prompt', lead!, `Read and do ${this.qRel(lead!, n)}`], HERDR_MS);
          const sent = s.tracker.put(e.id, { kind: 'question.asked', data: { ...d, state: 'asked', n } as unknown as Record<string, unknown> });
          if (sent) out.push(sent);
        } catch (err) {
          this.opts.log?.('master question send failed', { office: officeId, err: String(err) });
          toUser(e, 'master-unavailable');
        }
      }
    }
    await this.emit(officeId, s, out);
  }

  /** POST …/master/questions/:qid/answer { text } — 사용자가 답함 (사용자에게 온 질문만) */
  async answerQuestion(officeId: string, qid: string, body: unknown): Promise<ProgressEvent | OmaError> {
    const s = await this.state(officeId);
    if (isOmaError(s)) return s;
    const e = s.tracker.get(`question:${qid}`);
    if (!e || (e.kind !== 'question.asked' && e.kind !== 'question.answered')) return omaError(404, msg('master.noQuestion'));
    const d = e.data as unknown as QuestionData;
    if (e.kind === 'question.answered') return omaError(409, msg('master.questionAnswered'));
    if (d.to !== 'user') return omaError(409, msg('master.questionMaster'));
    const raw = typeof body === 'object' && body !== null ? (body as { text?: unknown }).text : undefined;
    const text = typeof raw === 'string' ? ledgerText(raw, 1000) : '';
    if (!text) return omaError(400, msg('master.answerRequired'));
    const done = s.tracker.put(e.id, { kind: 'question.answered', data: { ...d, state: 'answered', answer: text, by: 'user' } as unknown as Record<string, unknown> });
    if (done) await this.emit(officeId, s, [done]);
    const rt = await this.opts.runtime(officeId);
    if (!isOmaError(rt)) {
      const t = rt.tasks().find((x) => x.id === d.taskId);
      if (t?.planGoalId) await rt.recordDecision(t.planGoalId, `${d.taskId} asked: ${d.text} → user: ${text} (by: user)`);
    }
    return s.tracker.get(e.id)!;
  }

  // ─── "지금 확인할 것" 함 + Master 머리 (plan-16 §5.1 D109, D115) ──────────────

  /** GET …/inbox — 하네스가 없으면 빈 함 + no-harness 머리 (설정 시작) */
  async inbox(officeId: string, opts: { start?: boolean } = { start: true }): Promise<OfficeInbox | OmaError> {
    const o = await this.opts.office(officeId);
    if (isOmaError(o)) {
      if (o.status === 409 && (o.errorMsg?.code === 'harness.none' || o.errorMsg?.code === 'oma.notInit')) return { officeId, items: [], count: 0, head: { chip: 'idle', phase: 'no-harness', next: 'setup' } };
      return o;
    }
    const s = await this.state(officeId);
    if (isOmaError(s)) return s;
    const takeover = this.opts.takeoverPhase?.(officeId);
    const rt = opts.start === false ? this.opts.peekRuntime?.(officeId) : await this.opts.runtime(officeId);
    if (!rt || isOmaError(rt)) {
      const locked = !!rt && isOmaError(rt) && rt.status === 409;
      return { officeId, items: [], count: 0, head: masterHead({ hasHarness: true, runtime: locked ? { officeId, state: 'locked', prefix: o.prefix, planner: '' } : undefined, tasks: [], goals: [], items: [], leadLive: undefined, takeover }) };
    }
    const tasks = rt.tasks();
    const goals = rt.goals();
    const runtime = rt.runtimeState();
    const items = buildInbox({ officeId, tasks, goals, gates: rt.gates(), runtime, feed: s.tracker.events(), now: this.now(), roles: await o.roles().catch(() => []) });
    const head = masterHead({ hasHarness: true, runtime, tasks, goals, items, leadLive: await this.leadLive(o), takeover });
    return { officeId, items, count: items.length, head };
  }

  /** lead pane이 herdr에 있나 (herdr 없으면 모름) */
  private async leadLive(o: MasterOffice): Promise<boolean | undefined> {
    const lead = await this.leadOf(o);
    if (!lead) return false;
    if (!this.opts.herdr) return undefined;
    try {
      const out = JSON.parse(await this.opts.herdr(['agent', 'list'], HERDR_MS)) as { result?: { agents?: { name?: string }[] } };
      return (out.result?.agents ?? []).some((a) => a.name === lead);
    } catch {
      return undefined;
    }
  }

  /** 레일·대시보드·폰 배지: 오피스마다 개수 (런타임을 새로 띄우지 않는다) */
  async inboxCounts(officeIds: readonly string[]): Promise<{ total: number; offices: Record<string, number>; asking?: Record<string, string[]> }> {
    const offices: Record<string, number> = {};
    const asking: Record<string, string[]> = {};
    for (const id of officeIds) {
      const r = await this.inbox(id, { start: false }).catch(() => undefined);
      offices[id] = r && !isOmaError(r) ? r.count : 0;
      const names = r && !isOmaError(r) ? askingAgents(r.items) : [];
      if (names.length) asking[id] = names;
    }
    return { total: Object.values(offices).reduce((a, b) => a + b, 0), offices, ...(Object.keys(asking).length ? { asking } : {}) };
  }

  private readonly lastInbox = new Map<string, string>();
  /** 개수·머리가 바뀌면 알린다 (진행 줄·Task·게이트가 바뀔 때마다 부른다) */
  private async refreshInbox(officeId: string): Promise<void> {
    if (!this.opts.onInbox) return;
    const r = await this.inbox(officeId, { start: false }).catch(() => undefined);
    if (!r || isOmaError(r)) return;
    const asking = askingAgents(r.items);
    const key = JSON.stringify([r.count, r.head, asking]);
    if (this.lastInbox.get(officeId) === key) return;
    this.lastInbox.set(officeId, key);
    this.opts.onInbox(officeId, r.count, r.head, asking);
  }

  // ─── main 합치기 카드 (D108: 항상 묻는다) ──────────────────

  /** GET …/master/merge-card/:gateId */
  async mergeCard(officeId: string, gateId: string): Promise<MergeCard | OmaError> {
    const s = await this.state(officeId);
    if (isOmaError(s)) return s;
    const rt = await this.opts.runtime(officeId);
    if (isOmaError(rt)) return rt;
    const gate = rt.gates().find((g) => g.id === gateId);
    if (!gate || gate.kind !== 'merge-main') return omaError(404, msg('master.noGate'));
    const tasks = rt.tasks();
    const mine = gate.taskIds.map((id) => tasks.find((t) => t.id === id)).filter((t): t is Task => !!t);
    // qa-30 A1: while it waits, the card reads the diff now (another task may have joined since the line was written);
    // after the merge the diff is empty, so the list saved on the line is used
    const saved = s.tracker.get(`merge:${gate.id}`)?.data?.files as MergeDoneData['files'] | undefined;
    const list = gate.status === 'pending' ? await this.fileStatus(s.root, gate).catch(() => saved ?? []) : (saved ?? []);
    const count = (st: 'A' | 'M' | 'D') => list.filter((f) => f.status === st).length;
    const reviewer = (t: Task) => (t.review?.taskId ? tasks.find((x) => x.id === t.review!.taskId)?.assigneeName : undefined);
    return {
      gateId: gate.id,
      status: gate.status === 'pending' ? 'pending' : gate.status === 'approved' ? 'approved' : 'rejected',
      by: [...new Set(mine.map((t) => t.assigneeName).filter((x): x is string => !!x))],
      reviewedBy: [...new Set(mine.map(reviewer).filter((x): x is string => !!x))],
      files: { total: list.length || (gate.detail?.files.length ?? 0), added: count('A'), changed: count('M'), deleted: count('D'), list },
      // qa-29 N6: only tests that ran a command — with none the card reads "No test command" (mc.mergeNoChecks), not "tests 1/1 passed"
      tests: ranTests(gate.detail?.tests ?? []).map((t) => ({ taskId: t.taskId, ok: t.ok, command: t.command })),
      reviews: (gate.detail?.reviews ?? []).map((r) => ({ taskId: r.taskId, blocking: r.blocking })),
      // main 합치기는 --no-ff 머지 커밋 하나 → 한 번에 되돌릴 수 있다
      revertible: true,
      from: gate.detail?.from ?? INTEGRATION_BRANCH,
      to: gate.detail?.to ?? 'main',
      commits: gate.detail?.commits ?? [],
      taskIds: [...gate.taskIds],
      rev: await this.mergeRev(s.root, gate, list),
    };
  }

  /**
   * qa-30 A1: what [합치기] would merge right now — the gate's tasks, the integration branch head (what `mergeToMain`
   * takes) and the file list the card shows. Any change → a new rev
   */
  private async mergeRev(root: string, gate: Gate, files: MergeDoneData['files']): Promise<string> {
    const head = this.opts.git && gate.detail ? await this.opts.git.git(['rev-parse', '--verify', '--quiet', `${gate.detail.from}^{commit}`], { cwd: root, timeoutMs: 10_000 }).then((x) => x.trim(), () => '') : '';
    const key = JSON.stringify([gate.id, [...gate.taskIds].sort(), head, (gate.detail?.commits ?? []).map((c) => c.short), files.map((f) => `${f.status} ${f.path}`)]);
    return createHash('sha256').update(key).digest('hex').slice(0, 16);
  }

  /**
   * POST …/master/merge-card/:gateId/approve { rev } — the chat card's [합치기], bound to what the card showed:
   * if another task joined (or the branch moved) since, 409 master.mergeChanged and nothing is merged
   */
  async approveMerge(officeId: string, gateId: string, body: unknown): Promise<Gate | OmaError> {
    const rev = typeof body === 'object' && body !== null && typeof (body as { rev?: unknown }).rev === 'string' ? (body as { rev: string }).rev : '';
    const card = await this.mergeCard(officeId, gateId);
    if (isOmaError(card)) return card;
    if (card.status !== 'pending') return omaError(409, msg(card.status === 'approved' ? 'gate.alreadyApproved' : 'gate.alreadyRejected'));
    if (!rev || rev !== card.rev) return omaError(409, msg('master.mergeChanged'));
    const rt = await this.opts.runtime(officeId);
    if (isOmaError(rt)) return rt;
    const r = await rt.approveGate(gateId, {});
    return 'error' in r ? { status: r.status, error: r.error, ...(r.errorMsg ? { errorMsg: r.errorMsg } : {}) } : r;
  }

  /** "다시 고쳐 달라고 하기" — 같은 Task에 새 지시 (사용자의 고칠 점) */
  async rework(officeId: string, body: unknown): Promise<Task | OmaError> {
    const b = (typeof body === 'object' && body !== null ? body : {}) as { taskId?: unknown; text?: unknown };
    if (typeof b.taskId !== 'string') return omaError(400, msg('master.badTask'));
    const rt = await this.opts.runtime(officeId);
    if (isOmaError(rt)) return rt;
    const r = await rt.rework(b.taskId, b.text);
    return 'error' in r ? omaError(r.status, msg('raw', { s: r.error })) : r;
  }

  // ─── 최소 경로 B: 권한 질문 (plan-16 Q4) ─────────────────────

  /** the role of a pane this office's harness owns (`<prefix>-<role>` / `-N`), else undefined — never answer for other panes */
  private async ownerRole(o: MasterOffice, agent: string): Promise<RoleDef | undefined> {
    if (!agent.startsWith(`${o.prefix}-`) || !AGENT_RE.test(agent)) return undefined;
    const roles = await o.roles();
    return roles.find((r) => isRoleAgent(agent, o.prefix, r.name, roles.map((x) => x.name)));
  }

  /**
   * The question on an owned pane's screen: a permission prompt (path B) or a numbered choice (dev2-48). Hidden options
   * ("don't ask again", "switch to auto mode", "always …") never leave here. Unparseable → undefined (the terminal fallback)
   */
  private async waitFor(officeId: string, agent: string): Promise<(PermissionWait & { paneId?: string }) | undefined | OmaError> {
    const o = await this.opts.office(officeId);
    if (isOmaError(o)) return o;
    if (!this.opts.herdr) return undefined;
    const role = await this.ownerRole(o, agent);
    if (!role) return undefined; // sec-30 S30-2 → dev2-48: a pane the harness doesn't own isn't read or answered
    const screen = await this.opts.herdr(['agent', 'read', agent, '--source', 'recent-unwrapped', '--lines', String(PERM_LINES)], HERDR_MS).catch(() => '');
    const visible = (opts: readonly { n: number; label: string; hidden?: true; text?: true }[]) => opts.filter((x) => !x.hidden).map((x) => ({ n: x.n, label: x.label, ...(x.text ? { text: true as const } : {}) }));
    const p = parsePermissionPrompt(screen);
    if (p) {
      let refusal: Msg | undefined;
      if (role.kind === 'codex') refusal = msg('perm.codex');
      else if (!p.onceOption) refusal = msg('perm.noOnce');
      else if (p.tool === 'Bash' && !role.permissions.write) refusal = msg('perm.readOnlyBash', { role: role.name });
      else if (touchesProtected(p.full, o.root)) refusal = msg('perm.protected');
      return {
        agent,
        role: role.name,
        kind: 'permission',
        tool: p.tool,
        question: p.question,
        options: visible(p.options),
        ...(p.notes ? { notes: p.notes } : {}),
        command: p.command,
        ...(p.description ? { description: p.description } : {}),
        writes: p.writes,
        oneTimeAllowed: !refusal,
        ...(refusal ? { refusal } : {}),
        fingerprint: p.fingerprint,
      };
    }
    const c = parseChoiceQuestion(screen);
    if (!c) return undefined;
    const options = visible(c.options);
    if (!options.length) return undefined;
    // the typed answer goes into the pane with `pane send-text` — needs its pane id
    let paneId: string | undefined;
    if (this.opts.freeTextAnswers && options.some((x) => x.text)) paneId = await this.paneOf(agent);
    return {
      agent,
      role: role.name,
      kind: 'choice',
      tool: 'Question',
      question: c.question,
      ...(c.header ? { header: c.header } : {}),
      options,
      command: '',
      writes: false,
      oneTimeAllowed: false,
      ...(role.kind === 'codex' ? { refusal: msg('perm.codex') } : {}),
      ...(paneId && role.kind !== 'codex' ? { freeText: true, paneId } : {}),
      fingerprint: c.fingerprint,
    };
  }

  private async paneOf(agent: string): Promise<string | undefined> {
    try {
      const out = JSON.parse(await this.opts.herdr!(['agent', 'list'], HERDR_MS)) as { result?: { agents?: { name?: string; pane_id?: string }[] } };
      const id = out.result?.agents?.find((a) => a.name === agent)?.pane_id;
      return typeof id === 'string' && /^[\w:.-]{1,64}$/.test(id) ? id : undefined;
    } catch {
      return undefined;
    }
  }

  /** the wait as it goes to the web (no pane id) */
  private static wire(w: PermissionWait & { paneId?: string }): PermissionWait {
    const { paneId: _p, ...rest } = w;
    return rest;
  }

  private async notePermission(officeId: string, s: OfficeState, agent: string, task: Task): Promise<void> {
    const w = await this.waitFor(officeId, agent);
    if (!w || isOmaError(w)) return;
    // dev2-49: the Master chat shows only its own (chat-goal) tasks' questions; the inbox and the panels show them all
    const inChat = s.tracker.isTracked(task);
    const e = s.tracker.put(`perm:${agent}`, { kind: 'pane.waitingPermission', agent, role: w.role, taskId: task.id, goalId: task.planGoalId, link: { kind: 'agent', id: agent }, data: { ...MasterFlow.wire(w), inChat, state: 'waiting' } });
    if (e) await this.emit(officeId, s, [e]);
    this.watch(officeId, agent);
  }

  private async clearPermission(officeId: string, s: OfficeState, agent: string, state: 'allowed' | 'denied' | 'answered' | 'gone' = 'gone'): Promise<void> {
    const cur = s.tracker.get(`perm:${agent}`);
    if (!cur || cur.data?.state !== 'waiting') return;
    const e = s.tracker.put(cur.id, { kind: 'pane.waitingPermission', data: { ...cur.data, state } });
    if (e) await this.emit(officeId, s, [e]);
  }

  /** keep re-reading this pane for a while: the card follows the screen, and a follow-up question after an answer shows up */
  private watch(officeId: string, agent: string): void {
    const ms = this.opts.permRecheckMs ?? 3000;
    if (ms <= 0) return;
    const m = this.watching.get(officeId) ?? new Map<string, number>();
    m.set(agent, WATCH_CHECKS);
    this.watching.set(officeId, m);
    if (this.permTimer) return;
    this.permTimer = setInterval(() => void this.track(this.recheck()), ms);
    this.permTimer.unref();
  }

  /** the screen moved on (answered in the terminal, a new question) → the card closes, follows, or comes back (dev2-48) */
  private async recheck(): Promise<void> {
    for (const [officeId, agents] of this.watching) {
      const s = await this.state(officeId);
      if (isOmaError(s)) continue;
      for (const [agent, left] of [...agents]) {
        const w = await this.waitFor(officeId, agent);
        if (isOmaError(w)) continue;
        const cur = s.tracker.get(`perm:${agent}`);
        const waiting = cur?.data?.state === 'waiting';
        if (!w) {
          if (waiting) await this.clearPermission(officeId, s, agent);
          if (left <= 1) agents.delete(agent);
          else agents.set(agent, left - 1);
          continue;
        }
        agents.set(agent, WATCH_CHECKS);
        if (waiting && w.fingerprint === (cur!.data as unknown as PermissionWait).fingerprint) continue;
        const inChat = cur?.data?.inChat !== false;
        const e = s.tracker.put(`perm:${agent}`, { kind: 'pane.waitingPermission', agent, role: w.role, link: { kind: 'agent', id: agent }, data: { ...MasterFlow.wire(w), inChat, state: 'waiting' } });
        if (e) await this.emit(officeId, s, [e]);
      }
      if (!agents.size) this.watching.delete(officeId);
    }
    if (!this.watching.size) this.stop();
  }

  /** GET …/master/permissions — 이 오피스의 담당 중 질문에서 멈춘 것 (하네스가 가진 pane만) */
  async permissions(officeId: string): Promise<{ waits: PermissionWait[] } | OmaError> {
    const o = await this.opts.office(officeId);
    if (isOmaError(o)) return o;
    if (!this.opts.herdr) return { waits: [] };
    let agents: { name?: string; agent_status?: string }[] = [];
    try {
      const out = JSON.parse(await this.opts.herdr(['agent', 'list'], HERDR_MS)) as { result?: { agents?: { name?: string; agent_status?: string }[] } };
      agents = out.result?.agents ?? [];
    } catch {
      return { waits: [] };
    }
    const waits: PermissionWait[] = [];
    for (const a of agents) {
      if (!a.name?.startsWith(`${o.prefix}-`) || a.agent_status !== 'blocked') continue;
      const w = await this.waitFor(officeId, a.name);
      if (w && !isOmaError(w)) waits.push(MasterFlow.wire(w));
    }
    return { waits };
  }

  /**
   * POST …/master/permissions/:agent { action, fingerprint, option?, text? } — only a pane this office's harness owns; the screen
   * is read again and must show the same question (fingerprint), then:
   * - allow = `1` (option 1 is exactly "Yes" — never "always" / "auto mode"), deny = `esc`
   * - choose = that option's number (a visible option of a choice question); a "Type something" option also types `text`
   *   (`pane send-text`, one line) and Enter
   */
  async answer(officeId: string, agent: string, body: unknown): Promise<PermissionWait & { answered: 'allowed' | 'denied' | 'answered'; heldTaskId?: string } | OmaError> {
    const b = (typeof body === 'object' && body !== null ? body : {}) as { action?: unknown; fingerprint?: unknown; option?: unknown; text?: unknown };
    if (b.action !== 'allow' && b.action !== 'deny' && b.action !== 'choose') return omaError(400, msg('perm.badAction'));
    // dev2-51: the typed text is checked before anything is read, so an input error never depends on what the screen shows now
    // eslint-disable-next-line no-control-regex
    const text = typeof b.text === 'string' ? b.text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim() : undefined;
    if (text !== undefined) {
      if (!text || text.length > 500) return omaError(400, msg('perm.needText'));
      // sec-36 S36-3: if the text ever landed in Claude's main prompt, a leading ! runs a shell command and / a slash command
      if (/^[!/#&]/.test(text)) return omaError(400, msg('perm.textPrefix'));
    }
    const o = await this.opts.office(officeId);
    if (isOmaError(o)) return o;
    if (!agent.startsWith(`${o.prefix}-`) || !AGENT_RE.test(agent)) return omaError(400, msg('master.badAgent'));
    if (!(await this.ownerRole(o, agent))) return omaError(403, msg('perm.notOwned'));
    if (!this.opts.herdr) return omaError(503, msg('role.noHerdr'));
    const w = await this.waitFor(officeId, agent);
    if (isOmaError(w)) return w;
    if (!w) return omaError(409, msg('perm.gone'));
    if (w.fingerprint !== b.fingerprint) return omaError(409, msg('perm.changed'));
    let keys: string[][];
    let typed: { paneId: string; text: string } | undefined;
    if (b.action === 'choose') {
      if (w.kind !== 'choice') return omaError(400, msg('perm.notChoice'));
      if (w.refusal) return omaError(403, w.refusal);
      const opt = w.options?.find((x) => x.n === b.option);
      if (!opt) return omaError(400, msg('perm.badOption'));
      keys = [['agent', 'send-keys', agent, String(opt.n)]];
      if (opt.text) {
        if (!w.freeText || !w.paneId) return omaError(409, msg('perm.noText'));
        if (!text) return omaError(400, msg('perm.needText'));
        typed = { paneId: w.paneId, text };
      }
    } else {
      // qa-35 C5: say what to do instead (the UI never sends allow on a choice)
      if (w.kind === 'choice' && b.action === 'allow') return omaError(400, msg('perm.choiceNeedsOption'));
      if (b.action === 'allow' && !w.oneTimeAllowed) return omaError(403, w.refusal ?? msg('perm.noOnce'));
      keys = [['agent', 'send-keys', agent, b.action === 'allow' ? '1' : 'esc']];
    }
    for (const k of keys) await this.opts.herdr(k, HERDR_MS);
    if (typed) {
      // sec-36 S36-3: the number key must have opened the answer field — if the screen is back at the main prompt (or the menu is
      // gone some other way we can't tell apart from it), don't type: the text would become a new prompt
      const after = await this.opts.herdr(['agent', 'read', agent, '--source', 'recent-unwrapped', '--lines', String(PERM_LINES)], HERDR_MS).catch(() => '');
      if (judgeScreen(after).state === 'ready') {
        this.opts.log?.('master typed answer not sent: no answer field after the number key', { office: officeId, agent });
        return omaError(409, msg('perm.textNotOpen'));
      }
      await this.opts.herdr(['pane', 'send-text', typed.paneId, typed.text], HERDR_MS);
      await this.opts.herdr(['agent', 'send-keys', agent, 'enter'], HERDR_MS);
    }
    const answered = b.action === 'allow' ? ('allowed' as const) : b.action === 'deny' ? ('denied' as const) : ('answered' as const);
    // dev2-51 (qa-35 N1, user decision): a "no" to a permission holds that pane's task as "내가 거절함" — no silent retry, not a
    // failure toward replan; the user picks "try another way" or "drop the task"
    let heldTaskId: string | undefined;
    if (b.action === 'deny' && w.kind !== 'choice') {
      const rt = await this.opts.runtime(officeId);
      const task = isOmaError(rt) ? undefined : rt.tasks().find((t) => t.status === 'running' && t.assigneeName === agent);
      if (task && !isOmaError(rt)) {
        const held = await rt.userDenied(task.id, w.command);
        if (!('error' in held)) heldTaskId = task.id;
      }
    }
    this.opts.log?.('master permission answered', { office: officeId, agent, tool: w.tool, kind: w.kind, answered, ...(b.action === 'choose' ? { option: b.option } : {}) });
    const s = await this.state(officeId);
    if (!isOmaError(s)) await this.clearPermission(officeId, s, agent, answered);
    this.watch(officeId, agent); // a follow-up question on the same pane shows up without a task change
    return { ...MasterFlow.wire(w), answered, ...(heldTaskId ? { heldTaskId } : {}) };
  }
}

/** herdr agents whose permission question is an inbox item (the web counts them once — qa-28 M2) */
function askingAgents(items: readonly InboxItem[]): string[] {
  return items.flatMap((x) => (x.kind === 'permission' && x.link?.kind === 'agent' ? [x.link.id] : []));
}
