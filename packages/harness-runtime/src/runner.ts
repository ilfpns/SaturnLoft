import { msg, type Msg, type RoleDef, type RunnerId, type RunnerPref, type Task, type TaskAttention } from '@oma/shared';
import type { HerdrPane, HerdrStatus } from '@oma/harness-core';
import type { HerdrDispatcher, PromptResult } from './dispatcher.ts';
import { promptText } from './instruction.ts';
import { judgeScreen, SCREEN_LINES } from './screen.ts';
import type { ChatPane, ChatPaneIO } from './chat.ts';

/**
 * 러너 (plan-5 §6.2, D50·D51): Task를 실제로 실행시키는 방식.
 * - 런타임은 지시 파일(`<agent>-<N>.md`)을 쓰고 러너에게 실행을 맡긴다. 결과는 모든 러너가 같은
 *   `.oma/tasks/<agent>-<N>-result.md` (+ `-detail.md`) 2층 경로로 남기고, 런타임의 TaskFileWatcher가 하나로 읽는다.
 * - herdr: pane에 push (D15) + 빠진 역할 자동 시작·핸드셰이크 (D49)
 * - headless / mcp: 아직 없음 (R2 / H9) → "아직 쓸 수 없음"만 알린다
 */

/** 자동 시작 상태를 Task에 보여 줄 알림 */
export interface AutoStartNote {
  attention: TaskAttention;
  reason: Msg;
}

/**
 * 빠진 역할 자동 시작 (서버 AutoStarter → HerdrRunner, D49). 동기 — 실제 시작은 서버가 비동기로 한다.
 * - missing: 이 역할 담당이 herdr에 하나도 없음 → (켜져 있으면) 띄우기 시작. 지금 Task에 붙일 알림 (없으면 undefined)
 * - pending: 자동으로 띄웠지만 아직 연결 확인 전인 담당 → 배정하지 않는다
 */
export interface AutoStartPort {
  missing(role: RoleDef): AutoStartNote | undefined;
  pending(name: string): AutoStartNote | undefined;
}

/** 한 Task 실행 요청 (지시 파일은 런타임이 이미 썼다) */
export interface RunStart {
  task: Task;
  role: RoleDef;
  /** 에이전트 이름 `<prefix>-<role>[-n]` */
  agent: string;
  /** 작업 폴더 (worktree 또는 저장소 최상위) */
  workdir: string;
  /** 저장소 기준 상대 경로 */
  instructionPath: string;
  resultPath: string;
}

/** 실행 중인 한 Task를 가리킨다 */
export interface RunRef {
  taskId: string;
  agent: string;
}

/** 러너가 보는 실행 상태 (herdr pane 상태와 같은 말) */
export type RunStatus = HerdrStatus | 'gone';

export type RunnerAvailability = { ok: true } | { ok: false; reason: Msg };

export interface Runner {
  readonly id: RunnerId;
  /** 이 역할을 지금 이 러너로 실행할 수 있나 (auto 선택에 쓴다) */
  availability(role: RoleDef): RunnerAvailability;
  /** 실행 시작 (= dispatch). 실패하면 blocked 여부와 메시지 */
  start(run: RunStart): Promise<PromptResult>;
  /** 실행 상태. 모르면 undefined */
  status(ref: RunRef): Promise<RunStatus | undefined>;
  /** 취소. 러너가 지원하지 않으면 false (herdr: 사용자가 pane에서 멈춘다) */
  cancel(ref: RunRef): Promise<boolean>;
}

/** 아직 없는 러너 (headless는 R2, mcp는 H9) — 항상 "아직 쓸 수 없음" */
export class UnavailableRunner implements Runner {
  constructor(readonly id: Exclude<RunnerId, 'herdr'>) {}

  availability(): RunnerAvailability {
    return { ok: false, reason: msg('task.runnerUnavailable', { runner: this.id }) };
  }

  async start(): Promise<PromptResult> {
    return { ok: false, blocked: false, message: `${this.id} runner is not available yet` };
  }

  async status(): Promise<undefined> {
    return undefined;
  }

  async cancel(): Promise<boolean> {
    return false;
  }
}

export interface HerdrRunnerOptions {
  dispatcher: HerdrDispatcher;
  /** 빠진 역할 자동 시작 (D49, 서버 AutoStarter). 없으면 "역할 담당 없음"만 */
  autoStart?: AutoStartPort;
}

/**
 * herdr 러너: 지금까지의 herdr 경로 그대로.
 * 배정은 런타임이 pane 목록(list)으로 하고, 시작은 `herdr agent prompt`로 지시 파일 경로를 보낸다.
 * 자동 시작·핸드셰이크(D49)는 missing/pending으로 런타임 배정에 끼어든다.
 */
export class HerdrRunner implements Runner {
  readonly id = 'herdr' as const;
  readonly dispatcher: HerdrDispatcher;
  private readonly auto: AutoStartPort | undefined;

  constructor(opts: HerdrRunnerOptions) {
    this.dispatcher = opts.dispatcher;
    this.auto = opts.autoStart;
  }

  availability(): RunnerAvailability {
    return { ok: true };
  }

  get autoStarts(): boolean {
    return !!this.auto;
  }

  owns(name: string): boolean {
    return this.dispatcher.owns(name);
  }

  /** 이 오피스의 pane들 */
  list(): Promise<HerdrPane[]> {
    return this.dispatcher.list();
  }

  start(run: RunStart): Promise<PromptResult> {
    return this.prompt(run.agent, promptText(run.instructionPath));
  }

  async status(ref: RunRef): Promise<RunStatus | undefined> {
    const p = await this.dispatcher.get(ref.agent).catch(() => undefined);
    return p ? p.status : 'gone';
  }

  async cancel(): Promise<boolean> {
    return false;
  }

  /**
   * 텍스트 보내기 (지시·/clear 등). 화면이 로그인·첫 실행·신뢰·권한 질문이면 보내지 않는다 (qa-23 M1: herdr가 그 화면도 idle로 본다).
   * 화면을 못 읽으면 herdr 상태만 믿는다 (보내기도 같은 herdr 호출이라 함께 실패한다)
   */
  async prompt(name: string, text: string): Promise<PromptResult> {
    return this.exclusive(name, async () => {
      const screen = await this.dispatcher.read(name, SCREEN_LINES).then(judgeScreen, () => undefined);
      if (screen?.state === 'needs-user') return { ok: false, blocked: true, message: `${name} is waiting for you in its terminal (${screen.need}: ${screen.match})` };
      return this.dispatcher.prompt(name, text);
    });
  }

  /** pane별 직렬 잠금: 하네스 지시와 Master 대화가 같은 pane에 겹쳐 치지 않게 (plan-11 §5.6, D99) */
  private readonly lanes = new Map<string, Promise<unknown>>();

  exclusive<T>(name: string, fn: (io: ChatPaneIO) => Promise<T>): Promise<T> {
    // 접두사 밖 이름은 dispatcher 호출이 ForeignAgentError로 막는다
    const io: ChatPaneIO = {
      status: async () => (await this.dispatcher.get(name))?.status ?? 'gone',
      read: (lines) => this.dispatcher.read(name, lines),
      prompt: (text) => this.dispatcher.prompt(name, text),
    };
    const prev = this.lanes.get(name) ?? Promise.resolve();
    const run = prev.then(
      () => fn(io),
      () => fn(io),
    );
    const tail = run.catch(() => undefined);
    this.lanes.set(name, tail);
    void tail.then(() => {
      if (this.lanes.get(name) === tail) this.lanes.delete(name);
    });
    return run;
  }

  /** Master 대화가 쓰는 pane 조작 (같은 직렬 잠금) */
  chatPane(): ChatPane {
    return {
      exclusive: (name, fn) => this.exclusive(name, fn),
      status: async (name) => (await this.dispatcher.get(name))?.status ?? 'gone',
      read: (name, lines) => this.dispatcher.read(name, lines),
      // dev-86: where the lead's own transcript is (agent kind, session id, cwd)
      info: async (name) => {
        const p = await this.dispatcher.get(name);
        return p ? { agent: p.agent, ...(p.sessionId ? { sessionId: p.sessionId } : {}), ...(p.cwd ? { cwd: p.cwd } : {}) } : undefined;
      },
    };
  }

  wait(name: string, until: readonly HerdrStatus[], timeoutMs: number): Promise<void> {
    return this.dispatcher.wait(name, until, timeoutMs);
  }

  read(name: string, lines: number): Promise<string> {
    return this.dispatcher.read(name, lines);
  }

  /** D49: 역할 담당이 하나도 없음 → (켜져 있으면) 자동 시작. Task에 붙일 알림 */
  missing(role: RoleDef): AutoStartNote | undefined {
    return this.auto?.missing(role);
  }

  /** D49: 자동으로 띄웠지만 아직 핸드셰이크 전 → 배정하지 않는다 */
  pending(name: string): AutoStartNote | undefined {
    return this.auto?.pending(name);
  }
}

/** 오피스의 러너들 (없는 것은 undefined) */
export interface Runners {
  herdr?: HerdrRunner;
  headless?: Runner;
  mcp?: Runner;
}

export interface RunnerChoiceInput {
  /** 역할 파일 `runner:` (없으면 오피스 기본값) */
  role?: RunnerPref;
  /** 오피스 기본값 (없으면 auto) */
  office?: RunnerPref;
  /** 그 역할로 연결된 MCP 세션이 있나 */
  mcp: boolean;
  /** herdr가 있나 */
  herdr: boolean;
  /** headless를 실행할 수 있나 */
  headless: boolean;
}

export type RunnerChoice =
  | { ok: true; runner: RunnerId; pref: RunnerPref; why: 'explicit' | 'auto-mcp' | 'auto-herdr' | 'auto-headless' }
  /** 고른(또는 auto가 마지막으로 닿은) 러너를 지금 쓸 수 없음 */
  | { ok: false; runner: RunnerId; pref: RunnerPref };

/**
 * 러너 선택 (D51): 역할 `runner:` → 오피스 기본값 → auto.
 * auto 우선순위 = 그 역할로 연결된 MCP 세션 → herdr → headless. 아무것도 없으면 headless(쓸 수 없음)로 끝난다.
 */
export function chooseRunner(i: RunnerChoiceInput): RunnerChoice {
  const pref: RunnerPref = i.role ?? i.office ?? 'auto';
  if (pref !== 'auto') return i[pref] ? { ok: true, runner: pref, pref, why: 'explicit' } : { ok: false, runner: pref, pref };
  if (i.mcp) return { ok: true, runner: 'mcp', pref, why: 'auto-mcp' };
  if (i.herdr) return { ok: true, runner: 'herdr', pref, why: 'auto-herdr' };
  if (i.headless) return { ok: true, runner: 'headless', pref, why: 'auto-headless' };
  return { ok: false, runner: 'headless', pref };
}

/** 오피스 러너들로 이 역할의 러너를 고른다 */
export function pickRunner(runners: Runners, role: RoleDef, office?: RunnerPref): RunnerChoice {
  const ok = (r: Runner | undefined) => !!r && r.availability(role).ok;
  return chooseRunner({ ...(role.runner ? { role: role.runner } : {}), ...(office ? { office } : {}), mcp: ok(runners.mcp), herdr: ok(runners.herdr), headless: ok(runners.headless) });
}
