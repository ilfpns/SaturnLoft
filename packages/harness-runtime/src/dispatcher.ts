import { execFile } from 'node:child_process';
import { isRecord, parseHerdrList, type HerdrPane, type HerdrStatus } from '@oma/harness-core';

/** herdr CLI 한 번 실행 → stdout. 실패하면 HerdrCallError. signal로 취소하면 HerdrCallError('aborted') */
export type HerdrExec = (args: string[], timeoutMs: number, signal?: AbortSignal) => Promise<string>;

export class HerdrCallError extends Error {
  constructor(
    message: string,
    /** herdr가 돌려준 오류 코드 (agent_blocked, agent_not_found …) 또는 'timeout' / 'exec' */
    readonly code: string,
  ) {
    super(message);
  }
}

/** 접두사 밖의 이름을 건드리려 함 (프로그래밍 오류 — 절대 herdr를 부르지 않는다) */
export class ForeignAgentError extends Error {
  constructor(name: string, prefix: string) {
    super(`herdr agent '${name}' is outside this office prefix '${prefix}-*'`);
  }
}

/** herdr 오류 JSON(stdout/stderr) → 코드 */
export function herdrErrorCode(text: string): string | undefined {
  for (const chunk of [text, ...text.split('\n')]) {
    try {
      const j = JSON.parse(chunk) as unknown;
      if (isRecord(j) && isRecord(j.error) && typeof j.error.code === 'string') return j.error.code;
    } catch {
      // JSON 아님
    }
  }
  const m = /\b(agent_[a-z_]+|timeout|not_found)\b/.exec(text);
  return m?.[1];
}

export function execHerdr(bin: string): HerdrExec {
  return (args, timeoutMs, signal) =>
    new Promise((resolve, reject) => {
      execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, ...(signal ? { signal } : {}) }, (err, stdout, stderr) => {
        if (!err) return resolve(String(stdout ?? ''));
        const out = `${String(stdout ?? '')}\n${String(stderr ?? '')}`.trim();
        if (err.name === 'AbortError') return reject(new HerdrCallError('cancelled', 'aborted'));
        const killed = (err as { killed?: boolean }).killed;
        reject(new HerdrCallError(out || err.message, killed ? 'timeout' : (herdrErrorCode(out) ?? 'exec')));
      });
    });
}

export interface HerdrDispatcherOptions {
  /** 오피스 접두사 (`.oma/config.json`). `<prefix>-*`만 다룬다 */
  prefix: string;
  exec: HerdrExec;
  /** 짧은 호출 (list/get/prompt/read) 제한 시간 */
  timeoutMs?: number;
}

export type PromptResult = { ok: true } | { ok: false; blocked: boolean; message: string };

/**
 * herdr `agent list/get/prompt/wait/read`를 부른다.
 * 하드 규칙: 이름이 `<prefix>-`로 시작하지 않으면 herdr를 부르지 않고 ForeignAgentError.
 */
export class HerdrDispatcher {
  readonly prefix: string;
  private readonly exec: HerdrExec;
  private readonly timeoutMs: number;

  constructor(opts: HerdrDispatcherOptions) {
    this.prefix = opts.prefix;
    this.exec = opts.exec;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
  }

  owns(name: string): boolean {
    return name.startsWith(`${this.prefix}-`) && name.length > this.prefix.length + 1;
  }

  private check(name: string): void {
    if (!this.owns(name)) throw new ForeignAgentError(name, this.prefix);
  }

  /** 이 오피스 접두사의 에이전트들 */
  async list(): Promise<HerdrPane[]> {
    const out = await this.exec(['agent', 'list'], this.timeoutMs);
    return (parseHerdrList(JSON.parse(out)) ?? []).filter((p) => p.name !== undefined && this.owns(p.name));
  }

  /** 없으면 undefined */
  async get(name: string): Promise<HerdrPane | undefined> {
    this.check(name);
    let out: string;
    try {
      out = await this.exec(['agent', 'get', name], this.timeoutMs);
    } catch (e) {
      if (e instanceof HerdrCallError && /not_found|unknown|no agent/i.test(`${e.code} ${e.message}`)) return undefined;
      throw e;
    }
    const j = JSON.parse(out) as unknown;
    const agent = isRecord(j) && isRecord(j.result) ? j.result.agent : undefined;
    return parseHerdrList({ result: { agents: agent ? [agent] : [] } })?.[0];
  }

  /** 지시 전송. blocked면 herdr가 거절한다 (→ 사람에게 알림) */
  async prompt(name: string, text: string): Promise<PromptResult> {
    this.check(name);
    try {
      await this.exec(['agent', 'prompt', name, text], this.timeoutMs);
      return { ok: true };
    } catch (e) {
      const code = e instanceof HerdrCallError ? e.code : 'exec';
      return { ok: false, blocked: code === 'agent_blocked', message: (e as Error).message };
    }
  }

  /** 상태 중 하나가 될 때까지 기다린다. 시간이 지나면 HerdrCallError('timeout') */
  async wait(name: string, until: readonly HerdrStatus[], timeoutMs: number): Promise<void> {
    this.check(name);
    const args = ['agent', 'wait', name];
    for (const s of until) args.push('--until', s);
    args.push('--timeout', String(timeoutMs));
    await this.exec(args, timeoutMs + 5_000);
  }

  /** 터미널 출력 마지막 lines줄 (줄바꿈 풀린 원문) */
  async read(name: string, lines: number): Promise<string> {
    this.check(name);
    return this.exec(['agent', 'read', name, '--source', 'recent-unwrapped', '--lines', String(lines)], this.timeoutMs);
  }
}
