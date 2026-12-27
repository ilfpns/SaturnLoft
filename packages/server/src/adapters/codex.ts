import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { dayKey, emptyDay, trimDaily, type AgentEvent, type AgentKind, type AgentUsage, type DailyUsage } from '@oma/shared';
import { detectCodexLimit } from '../harness/runtime/rateLimit.ts';
import type { Adapter } from './types.ts';
import { isRecord, plainLine } from './summary.ts';
import { DEFAULT_MAX_AGE_MS, emitFresh, lineTs, num, parseJsonLine } from './transcript.ts';
import { parseFirstLine, readHead, Tailer } from './tailer.ts';
import { scanJsonl } from './claudeUsage.ts';

type Emit = (e: AgentEvent) => void;
/** token_count 줄은 kind 없이 tokens만 가진다. */
type Parsed = Pick<AgentEvent, 'ts'> & Partial<Pick<AgentEvent, 'kind' | 'detail' | 'tokens'>>;

const EVENT_KINDS: Record<string, AgentKind> = {
  task_started: 'thinking',
  task_complete: 'done',
  turn_aborted: 'idle',
};

const DETAIL_MAX = 80;

const TOOL_CALLS = new Set(['function_call', 'custom_tool_call', 'local_shell_call']);

/** token_count payload에서 이번 호출의 토큰. 형식이 달라도 죽지 않게. */
export function codexTokens(payload: Record<string, unknown>): { in: number; out: number } | undefined {
  const info = isRecord(payload.info) ? payload.info : undefined;
  // total_token_usage는 누적값이라 쓰지 않는다 (버스가 누적한다).
  const candidates = [info?.last_token_usage, payload.last_token_usage, payload];
  for (const c of candidates) {
    if (!isRecord(c)) continue;
    if (typeof c.input_tokens !== 'number' && typeof c.output_tokens !== 'number') continue;
    return { in: num(c.input_tokens), out: num(c.output_tokens) };
  }
  return undefined;
}

/** Codex 세션(rollout jsonl) 한 줄을 이벤트 조각으로 바꾼다. 상태와 관계없는 줄은 null. */
export function parseCodexLine(obj: unknown, now: number = Date.now()): Parsed | null {
  if (!isRecord(obj) || !isRecord(obj.payload)) return null;
  const p = obj.payload;
  const ts = lineTs(obj, now);

  if (obj.type === 'event_msg') {
    if (p.type === 'token_count') {
      const tokens = codexTokens(p);
      // 한도 정보만 있는 줄도 내보낸다 (레이트리밋 감지)
      return tokens ? { ts, tokens } : isRecord(p.rate_limits) ? { ts } : null;
    }
    if (p.type === 'error' && typeof p.message === 'string') return { kind: 'error', ts, detail: plainLine(p.message, DETAIL_MAX) };
    const kind = typeof p.type === 'string' ? EVENT_KINDS[p.type] : undefined;
    if (!kind) return null;
    if (p.type === 'task_complete' && typeof p.last_agent_message === 'string' && p.last_agent_message.trim()) {
      return { kind, ts, detail: plainLine(p.last_agent_message, DETAIL_MAX) };
    }
    return { kind, ts };
  }

  if (obj.type === 'response_item') {
    if (p.type === 'reasoning') return { kind: 'thinking', ts };
    if (typeof p.type === 'string' && TOOL_CALLS.has(p.type)) {
      return { kind: 'tool', ts, detail: typeof p.name === 'string' && p.name ? p.name : p.type };
    }
    if (p.type === 'message') {
      if (p.role === 'assistant') return { kind: 'writing', ts };
      if (p.role === 'user') return { kind: 'thinking', ts };
    }
  }
  return null;
}

type CodexTotals = { input: number; cacheRead: number; cacheWrite5m: number; output: number };
const CODEX_FIELDS: (keyof CodexTotals)[] = ['input', 'cacheRead', 'cacheWrite5m', 'output'];

/**
 * Codex 세션 누적 사용량. token_count의 total_token_usage는 이미 누적값이라 더하지 않고 **대체**한다.
 * OpenAI 기준 input_tokens에는 캐시 읽기가 포함돼 있어 input = input_tokens - cached_input_tokens로 나눈다.
 * 날짜 버킷은 앞서 본 최댓값과의 차이(증가분)를 그 token_count 시각의 날짜에 더한다 — 같은 줄을 다시 넣어도 그대로.
 */
export class CodexUsageState {
  private total: CodexTotals | undefined;
  /** 필드별로 지금까지 본 누적 최댓값 (날짜 버킷 증가분 계산용) */
  private readonly peak: CodexTotals = { input: 0, cacheRead: 0, cacheWrite5m: 0, output: 0 };
  private readonly daily = new Map<string, DailyUsage>();
  private lastTs: number | undefined;
  private contextTokens: number | undefined;
  private contextWindow: number | undefined;
  private model: string | undefined;
  private readonly turns = new Set<string>();
  private firstTs: number | undefined;

  add(obj: Record<string, unknown>): void {
    const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
    if (Number.isFinite(ts) && (this.firstTs === undefined || ts < this.firstTs)) this.firstTs = ts;
    if (Number.isFinite(ts)) this.lastTs = ts;
    if (!isRecord(obj.payload)) return;
    const p = obj.payload;
    if (obj.type === 'turn_context' && typeof p.model === 'string' && p.model) this.model = p.model;
    if (obj.type === 'event_msg' && p.type === 'task_started') this.turns.add(typeof p.turn_id === 'string' ? p.turn_id : String(obj.timestamp));
    if (obj.type === 'event_msg' && p.type === 'token_count' && isRecord(p.info)) {
      const info = p.info;
      if (isRecord(info.total_token_usage)) {
        const t = info.total_token_usage;
        const cached = num(t.cached_input_tokens);
        this.total = {
          input: Math.max(0, num(t.input_tokens) - cached),
          cacheRead: cached,
          cacheWrite5m: num(t.cache_write_input_tokens),
          output: num(t.output_tokens),
        };
        this.bucket(this.total, Number.isFinite(ts) ? ts : this.lastTs);
      }
      if (isRecord(info.last_token_usage)) this.contextTokens = num(info.last_token_usage.input_tokens);
      if (typeof info.model_context_window === 'number') this.contextWindow = info.model_context_window;
    }
  }

  private bucket(t: CodexTotals, at: number | undefined): void {
    const day = at !== undefined ? dayKey(at) : undefined;
    let b = day ? this.daily.get(day) : undefined;
    if (day && !b) this.daily.set(day, (b = emptyDay()));
    for (const f of CODEX_FIELDS) {
      const delta = t[f] - this.peak[f];
      if (delta <= 0) continue;
      this.peak[f] = t[f];
      if (b) b[f] += delta;
    }
  }

  hasData(): boolean {
    return this.total !== undefined || this.turns.size > 0;
  }

  /** now = 날짜 버킷을 최근 14일로 자르는 기준 */
  snapshot(now: number = Date.now()): AgentUsage {
    const t = this.total ?? { input: 0, cacheRead: 0, cacheWrite5m: 0, output: 0 };
    const s: AgentUsage = { ...t, cacheWrite1h: 0, turns: this.turns.size };
    const daily = trimDaily(Object.fromEntries(this.daily), now);
    if (daily) s.daily = daily;
    if (this.model) s.model = this.model;
    if (this.contextTokens !== undefined) s.contextTokens = this.contextTokens;
    if (this.contextWindow !== undefined) s.contextWindow = this.contextWindow;
    if (this.firstTs !== undefined) s.firstTs = this.firstTs;
    return s;
  }
}

const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

interface FileInfo {
  sessionId: string;
  usage: CodexUsageState;
  cwd?: string;
  lastKind?: AgentKind;
  /** turn_context.sandbox_policy.type (read-only, workspace-write, danger-full-access) */
  sandbox?: string;
  /** turn_context.approval_policy */
  approval?: string;
}

export interface CodexOptions {
  /** 기본 ~/.codex/sessions */
  root?: string;
  now?: () => number;
  maxAgeMs?: number;
  initialBytes?: number;
  usePolling?: boolean;
}

/** ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl 을 tail 해서 세션마다 에이전트 하나로 보여준다. */
export class CodexAdapter implements Adapter {
  readonly id = 'codex';
  private readonly root: string;
  private readonly now: () => number;
  private readonly files = new Map<string, FileInfo>();
  private readonly maxAgeMs: number;
  private tailer: Tailer | undefined;
  /** herdr 등이 살아 있다고 알려 준 세션 파일 — 30분 규칙과 무관하게 따라간다 */
  private readonly forced = new Set<string>();
  private readonly dropped = new Set<string>();
  private readonly pendingSessions = new Set<string>();

  constructor(private readonly opts: CodexOptions = {}) {
    this.root = opts.root ?? join(homedir(), '.codex', 'sessions');
    this.now = opts.now ?? Date.now;
    this.maxAgeMs = opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  }

  async detect(): Promise<boolean> {
    return existsSync(this.root);
  }

  async start(emit: Emit): Promise<void> {
    if (this.tailer) return;
    this.tailer = new Tailer({
      root: this.root,
      depth: 4,
      match: (rel) => rel.endsWith('.jsonl'),
      onLines: (file, lines, replay) => this.handle(file, lines, replay, emit),
      now: this.now,
      ...(this.opts.maxAgeMs !== undefined ? { maxAgeMs: this.opts.maxAgeMs } : {}),
      ...(this.opts.initialBytes !== undefined ? { initialBytes: this.opts.initialBytes } : {}),
      ...(this.opts.usePolling !== undefined ? { usePolling: this.opts.usePolling } : {}),
    });
    await this.tailer.start();
    const pending = [...this.pendingSessions];
    this.pendingSessions.clear();
    await Promise.all(pending.map((id) => this.ensureSession(id)));
  }

  async stop(): Promise<void> {
    const t = this.tailer;
    this.tailer = undefined;
    this.files.clear();
    this.forced.clear();
    this.dropped.clear();
    await t?.stop();
  }

  /** 이 세션이 살아 있다고 알려 준다: rollout 파일이 오래됐어도 읽는다 (sessions/YYYY/MM/DD/rollout-…-<id>.jsonl). */
  async ensureSession(sessionId: string): Promise<boolean> {
    if (!/^[\w-]+$/.test(sessionId)) return false;
    if (!this.tailer) {
      this.pendingSessions.add(sessionId);
      return false;
    }
    const file = await this.findSessionFile(sessionId);
    if (!file || this.forced.has(file)) return !!file;
    this.forced.add(file);
    const wasDropped = this.dropped.delete(file);
    await this.tailer.follow(file, { reset: wasDropped });
    return true;
  }

  private async findSessionFile(sessionId: string): Promise<string | undefined> {
    try {
      const all = await readdir(this.root, { recursive: true });
      // 같은 id가 여러 파일이면(재개) 가장 최근 경로
      const hit = all.filter((f) => f.endsWith(`${sessionId}.jsonl`)).sort().at(-1);
      return hit ? join(this.root, hit) : undefined;
    } catch {
      return undefined;
    }
  }

  private async info(file: string): Promise<FileInfo> {
    const known = this.files.get(file);
    if (known) return known;
    const info: FileInfo = { sessionId: UUID_RE.exec(file)?.[1] ?? basename(file, '.jsonl'), usage: new CodexUsageState() };
    // session_meta는 첫 줄에 있는데 끝 64KB만 읽으므로 앞을 따로 본다.
    const head = parseFirstLine(await readHead(file));
    this.applyMeta(info, head);
    // 날짜별 사용량은 token_count 사이 증가분이라 파일 전체를 한 번 훑는다 (상태 재생은 tailer가 끝 64KB로).
    // 끝부분 재생과 겹친 줄은 증가분이 0이라 두 번 세지 않는다.
    await scanJsonl(file, (obj) => info.usage.add(obj), (line) => line.includes('"token_count"') || line.includes('"task_started"') || line.includes('"turn_context"') || line.includes('"session_meta"'));
    this.files.set(file, info);
    return info;
  }

  private applyMeta(info: FileInfo, obj: unknown): void {
    if (!isRecord(obj) || !isRecord(obj.payload)) return;
    const p = obj.payload;
    if (obj.type === 'session_meta' && typeof p.id === 'string' && p.id) info.sessionId = p.id;
    // 세션 시작 폴더(session_meta)를 우선하고, 없을 때만 turn_context의 cwd
    if (typeof p.cwd === 'string' && p.cwd && (obj.type === 'session_meta' || (obj.type === 'turn_context' && !info.cwd))) {
      info.cwd = p.cwd;
    }
    // 하네스 충돌 점검: Codex는 훅이 없어 sandbox가 역할 경계를 대신한다
    if (obj.type === 'turn_context') {
      if (isRecord(p.sandbox_policy) && typeof p.sandbox_policy.type === 'string') info.sandbox = p.sandbox_policy.type;
      if (typeof p.approval_policy === 'string') info.approval = p.approval_policy;
    }
  }

  private async handle(file: string, lines: string[], replay: boolean, emit: Emit): Promise<void> {
    const out: AgentEvent[] = [];
    const info = await this.info(file);
    for (const line of lines) {
      const obj = parseJsonLine(line);
      if (!obj) continue;
      this.applyMeta(info, obj);
      info.usage.add(obj);
      const parsed = parseCodexLine(obj, this.now());
      if (!parsed) continue;
      // tokens만 있는 줄은 상태를 그대로 두고 토큰만 더한다.
      const kind = parsed.kind ?? info.lastKind ?? 'thinking';
      info.lastKind = kind;
      const e: AgentEvent = { agentId: `codex:${info.sessionId}`, source: 'codex', ...parsed, kind };
      delete e.tokens; // 누적 usage 스냅샷으로 대체 (Bus가 tokens를 다시 계산)
      if (info.usage.hasData()) e.usage = info.usage.snapshot(this.now());
      if (info.cwd) {
        e.name = basename(info.cwd);
        e.meta = { cwd: info.cwd, transcript: file };
      } else {
        e.meta = { transcript: file };
      }
      if (info.sandbox) e.meta.sandbox = info.sandbox;
      if (info.approval) e.meta.approval = info.approval;
      const limit = detectCodexLimit(obj, parsed.ts ?? this.now());
      if (limit) e.meta.rateLimit = limit;
      out.push(e);
    }
    const fresh = emitFresh(out, replay && !this.forced.has(file), this.now() - this.maxAgeMs, emit);
    if (!fresh) this.dropped.add(file);
  }
}
