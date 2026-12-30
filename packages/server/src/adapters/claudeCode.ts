import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { ADAPTER_DETAIL, type AgentEvent } from '@oma/shared';
import { detectClaudeLimit } from '@oma/harness-runtime';
import type { Adapter } from './types.ts';
import { isRecord, oneLine, plainLine, toolDetail } from './summary.ts';
import { lineTs, num, parseJsonLine } from './transcript.ts';
import { parseFirstLine, readHead, Tailer } from './tailer.ts';
import { DEFAULT_MAX_AGE_MS, emitFresh } from './transcript.ts';
import { ClaudeUsageAccumulator, scanClaudeUsage } from './claudeUsage.ts';
import { WorkAccumulator, type SessionActivity } from '../git/sessionWork.ts';

type Emit = (e: AgentEvent) => void;
type Parsed = Pick<AgentEvent, 'kind' | 'ts'> & Partial<Pick<AgentEvent, 'detail' | 'tokens'>>;

const DETAIL_MAX = 80;
const SUBAGENT_NAME_MAX = 30;

function contentBlocks(message: unknown): unknown[] | string | undefined {
  if (!isRecord(message)) return undefined;
  const c = message.content;
  return typeof c === 'string' || Array.isArray(c) ? c : undefined;
}

function blocksOfType(blocks: unknown[], type: string): Record<string, unknown>[] {
  return blocks.filter((b): b is Record<string, unknown> => isRecord(b) && b.type === type);
}

/** usage → tokens. in = input + cache_read + cache_creation */
export function claudeUsage(message: unknown): { in: number; out: number } | undefined {
  if (!isRecord(message) || !isRecord(message.usage)) return undefined;
  const u = message.usage;
  return {
    in: num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens),
    out: num(u.output_tokens),
  };
}

/**
 * Claude Code 트랜스크립트(jsonl) 한 줄을 이벤트 조각으로 바꾼다.
 * 상태와 관계없는 줄(ai-title, mode, attachment, api-request-blob 등)은 null.
 */
export function parseClaudeLine(obj: unknown, now: number = Date.now()): Parsed | null {
  if (!isRecord(obj)) return null;
  const ts = lineTs(obj, now);
  const content = contentBlocks(obj.message);
  if (content === undefined) return null;

  if (obj.type === 'assistant') {
    if (!Array.isArray(content)) return null;
    // API 오류 줄 (레이트리밋·연결 끊김 등): 본문이 오류 문구다
    if (obj.isApiErrorMessage === true) {
      const text = blocksOfType(content, 'text').map((b) => (typeof b.text === 'string' ? b.text : '')).join(' ');
      return { kind: 'error', ts, detail: plainLine(text || ADAPTER_DETAIL.apiError, DETAIL_MAX) };
    }
    const msg = obj.message as Record<string, unknown>;
    const tokens = claudeUsage(msg);
    const withTokens = (p: Parsed): Parsed => (tokens ? { ...p, tokens } : p);

    const tools = blocksOfType(content, 'tool_use');
    if (tools.length > 0) {
      const t = tools[tools.length - 1]!;
      const name = typeof t.name === 'string' ? t.name : 'tool';
      return withTokens({ kind: 'tool', ts, detail: toolDetail(name, t.input) });
    }
    const texts = blocksOfType(content, 'text');
    if (texts.length > 0) {
      if (msg.stop_reason === 'end_turn') {
        const text = texts.map((b) => (typeof b.text === 'string' ? b.text : '')).join(' ');
        return withTokens({ kind: 'done', ts, detail: plainLine(text, DETAIL_MAX) });
      }
      return withTokens({ kind: 'writing', ts });
    }
    if (blocksOfType(content, 'thinking').length > 0) return withTokens({ kind: 'thinking', ts });
    return null;
  }

  if (obj.type === 'user') {
    // Esc로 중단: 턴이 끝났다 (다음 사용자 입력까지 쉰다)
    if (INTERRUPTED_RE.test(typeof content === 'string' ? content : blocksOfType(content, 'text').map((b) => (typeof b.text === 'string' ? b.text : '')).join(' ')))
      return { kind: 'idle', ts, detail: ADAPTER_DETAIL.interrupted };
    if (typeof content === 'string') return { kind: 'thinking', ts, detail: ADAPTER_DETAIL.handling };
    const results = blocksOfType(content, 'tool_result');
    if (results.length > 0) {
      if (results.some((r) => r.is_error === true)) return { kind: 'error', ts, detail: ADAPTER_DETAIL.toolError };
      return { kind: 'thinking', ts };
    }
    if (blocksOfType(content, 'text').length > 0) return { kind: 'thinking', ts, detail: ADAPTER_DETAIL.handling };
    return null;
  }
  return null;
}

const INTERRUPTED_RE = /^\s*\[Request interrupted by user/;
const BG_STARTED_RE = /^Command running in background with ID: ([\w-]+)/m;
const NOTIFICATION_RE = /<task-notification>([\s\S]*?)<\/task-notification>/g;

function textOf(content: unknown[] | string): string {
  if (typeof content === 'string') return content;
  return content
    .flatMap((b) => {
      if (!isRecord(b)) return [];
      if (typeof b.text === 'string') return [b.text];
      if (b.type === 'tool_result') return [typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? textOf(b.content) : ''];
      return [];
    })
    .join('\n');
}

/**
 * 끝나지 않은 백그라운드 작업 (Claude Code `run_in_background`)을 따라간다:
 * 시작 = tool_result의 `toolUseResult.backgroundTaskId` (또는 "running in background with ID: <id>"),
 * 끝 = `<task-notification>`의 `<task-id>`와 running이 아닌 `<status>`. 바뀌었으면 true
 */
export function trackBackground(obj: Record<string, unknown>, pending: Set<string>): boolean {
  if (obj.type !== 'user') return false;
  const content = contentBlocks(obj.message);
  if (content === undefined) return false;
  const before = pending.size;
  let changed = false;
  if (Array.isArray(content) && blocksOfType(content, 'tool_result').length > 0) {
    const r = obj.toolUseResult;
    // toolUseResult가 있으면 그것만 믿는다 (본문 문구는 cat 출력 등에도 나올 수 있다)
    const id = isRecord(r) ? (typeof r.backgroundTaskId === 'string' && r.backgroundTaskId ? r.backgroundTaskId : undefined) : BG_STARTED_RE.exec(textOf(content))?.[1];
    if (id) pending.add(id);
  }
  const text = textOf(content);
  if (text.includes('<task-notification>')) {
    for (const m of text.matchAll(NOTIFICATION_RE)) {
      const id = /<task-id>([^<]+)<\/task-id>/.exec(m[1]!)?.[1]?.trim();
      const status = /<status>([^<]+)<\/status>/.exec(m[1]!)?.[1]?.trim();
      if (id && status !== 'running' && pending.delete(id)) changed = true;
    }
  }
  return changed || pending.size !== before;
}

/** 사용자 메시지 첫 텍스트 (서브에이전트 이름용) */
function userText(obj: unknown): string | undefined {
  if (!isRecord(obj) || obj.type !== 'user') return undefined;
  const content = contentBlocks(obj.message);
  if (typeof content === 'string') return content;
  const text = content && blocksOfType(content, 'text')[0]?.text;
  return typeof text === 'string' ? text : undefined;
}

/**
 * 사람·오케스트레이터가 보낸 프롬프트 (충돌 점검: 우리가 보내지 않은 지시). 도구 결과·메타·명령 줄(`<command-name>` 등)은 뺀다
 */
export function promptText(obj: Record<string, unknown>): string | undefined {
  if (obj.type !== 'user' || obj.isMeta === true || obj.isSidechain === true) return undefined;
  const text = userText(obj)?.trim();
  if (!text || text.startsWith('<')) return undefined;
  return text.slice(0, 200);
}

/** 파일 앞부분에서 처음 나오는 "cwd" 값 */
export function firstCwd(head: string): string | undefined {
  const m = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(head);
  if (!m) return undefined;
  try {
    const v: unknown = JSON.parse(`"${m[1]}"`);
    return typeof v === 'string' && v ? v : undefined;
  } catch {
    return undefined;
  }
}

const MAIN_RE = /^[^/]+\/([^/]+)\.jsonl$/;
const SUB_RE = /^[^/]+\/([^/]+)\/subagents\/agent-([^/]+)\.jsonl$/;

/** root 기준 상대 경로 → 세션 정보. 대상이 아니면 null. */
export function classifyClaudePath(rel: string): { sessionId: string; subagentId?: string } | null {
  const sub = SUB_RE.exec(rel);
  if (sub) return { sessionId: sub[1]!, subagentId: sub[2]! };
  const main = MAIN_RE.exec(rel);
  if (main) return { sessionId: main[1]! };
  return null;
}

interface FileInfo {
  agentId: string;
  parent?: string;
  title?: string;
  cwd?: string;
  subagentName?: string;
  /** 세션 누적 사용량 (처음 볼 때 파일 전체를 스캔, 이후 증분) */
  acc: ClaudeUsageAccumulator;
  /** 세션이 건드린 파일·git 동작 (사용량과 같은 스캔에서) */
  work: WorkAccumulator;
  /** 마지막으로 알린 work.rev */
  workRev: number;
  /** 마지막으로 낸 이벤트 시각 (세션 종료 offline의 시각으로) */
  lastTs?: number;
  /** 끝나지 않은 백그라운드 작업 id (meta.background) */
  background: Set<string>;
  /** 마지막 줄의 permissionMode (default, plan, acceptEdits, auto, bypassPermissions …) */
  permissionMode?: string;
  /** dev3-47: the git branch the session is on (transcript `gitBranch`, last value) — shown in the agent panel */
  gitBranch?: string;
  /** 마지막 사용자 프롬프트 (충돌 점검) */
  lastPrompt?: { text: string; ts: number };
}

/**
 * Claude Code가 세션을 끝낼 때(/exit, /clear, 종료) 트랜스크립트 끝에 남기는 줄.
 * 이 뒤에 새 메시지 줄이 붙으면 (--resume) 다시 살아난 것.
 */
export function isSessionEndLine(obj: Record<string, unknown>): boolean {
  return obj.type === 'cost-state';
}

export interface ClaudeCodeOptions {
  /** 기본 ~/.claude/projects */
  root?: string;
  now?: () => number;
  maxAgeMs?: number;
  initialBytes?: number;
  usePolling?: boolean;
  /** 세션 활동(편집한 파일, git commit 등)이 바뀌면 (세션 ↔ 개발물 연결용) */
  onWork?: (agentId: string, activity: SessionActivity, cwd: string | undefined) => void;
}

/** ~/.claude/projects 의 트랜스크립트를 tail 해서 세션마다 에이전트 하나로 보여준다. */
export class ClaudeCodeAdapter implements Adapter {
  readonly id = 'claude-code';
  private readonly root: string;
  private readonly now: () => number;
  private readonly files = new Map<string, FileInfo>();
  private readonly maxAgeMs: number;
  private tailer: Tailer | undefined;
  /** herdr 등이 살아 있다고 알려 준 세션 파일 — 30분 규칙과 무관하게 따라간다 */
  private readonly forced = new Set<string>();
  /** 시작 재생이 오래돼서 버려진 파일 */
  private readonly dropped = new Set<string>();
  /** start 전에 들어온 ensureSession 요청 */
  private readonly pendingSessions = new Set<string>();
  /** herdr 등이 끝났다고 알려 준 세션 (agentId). 재생(replay)으로는 살리지 않고, 새로 붙은 줄로만 살린다 */
  private readonly ended = new Set<string>();

  constructor(private readonly opts: ClaudeCodeOptions = {}) {
    this.root = opts.root ?? join(homedir(), '.claude', 'projects');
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
      depth: 3,
      match: (rel) => classifyClaudePath(rel) !== null,
      // 세션 폴더 안에서는 subagents만 본다 (tool-results 등 제외)
      skipDir: (rel) => rel.split('/').length === 3 && !rel.endsWith('/subagents'),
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
    this.ended.clear();
    await t?.stop();
  }

  /** 이 세션이 끝났다(herdr pane에서 나감·세션 교체)고 알려 준다: 이후 이 파일의 재생 묶음은 무시한다 */
  endSession(sessionId: string): void {
    if (!/^[\w-]+$/.test(sessionId)) return;
    this.ended.add(`cc:${sessionId}`);
  }

  /**
   * 이 세션이 살아 있다(herdr pane 등)고 알려 준다: 트랜스크립트가 30분보다 오래됐어도 읽어서
   * 이름·meta·사용량을 채운다. 파일은 ~/.claude/projects/<프로젝트>/<sessionId>.jsonl.
   */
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
      for (const d of await readdir(this.root, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const f = join(this.root, d.name, `${sessionId}.jsonl`);
        if (existsSync(f)) return f;
      }
    } catch {
      // 루트가 없으면 찾을 것도 없다
    }
    return undefined;
  }

  private async info(file: string): Promise<FileInfo | undefined> {
    const known = this.files.get(file);
    if (known) return known;
    const rel = relative(this.root, file).split(sep).join('/');
    const where = classifyClaudePath(rel);
    if (!where) return undefined;
    const main = `cc:${where.sessionId}`;
    const fresh = () => ({ acc: new ClaudeUsageAccumulator(), work: new WorkAccumulator(), workRev: 0, background: new Set<string>() });
    const info: FileInfo = where.subagentId ? { agentId: `${main}:${where.subagentId}`, parent: main, ...fresh() } : { agentId: main, ...fresh() };
    // 세션을 시작한 폴더 = 파일 앞쪽의 첫 cwd (끝 64KB만 재생하므로 앞을 따로 본다)
    const startCwd = firstCwd(await readHead(file));
    if (startCwd) info.cwd = startCwd;
    // 세션 전체 사용량: 파일 전체를 한 번 스트리밍으로 읽는다 (상태 재생은 tailer가 끝 64KB로)
    const skipSidechain = !where.subagentId;
    await scanClaudeUsage(file, info.acc, { skipSidechain, onLine: (obj) => info.work.add(obj, { skipSidechain }) });
    if (where.subagentId) {
      // 이름은 첫 user 메시지. 끝 64KB만 읽으므로 파일 앞을 따로 본다.
      const text = userText(parseFirstLine(await readHead(file)));
      if (text) info.subagentName = plainLine(text, SUBAGENT_NAME_MAX);
    }
    this.files.set(file, info);
    return info;
  }

  private async handle(file: string, lines: string[], replay: boolean, emit: Emit): Promise<void> {
    const out: AgentEvent[] = [];
    const info = await this.info(file);
    if (!info) return;
    // 이 묶음이 세션 종료 줄로 끝나는가 (그 뒤에 메시지 줄이 오면 다시 false)
    let endedHere = false;
    for (const line of lines) {
      const obj = parseJsonLine(line);
      if (!obj) continue;
      if (!info.parent && isSessionEndLine(obj)) {
        endedHere = true;
        continue;
      }
      if (obj.type === 'ai-title' && typeof obj.aiTitle === 'string' && obj.aiTitle) info.title = obj.aiTitle;
      // 세션을 시작한 폴더를 유지한다 (줄의 cwd는 에이전트가 셸에서 cd할 때마다 바뀜 → 오피스가 흔들리지 않게)
      if (!info.cwd && typeof obj.cwd === 'string' && obj.cwd) info.cwd = obj.cwd;
      if (!info.parent && obj.isSidechain === true) continue; // 메인 파일에 섞인 옛 형식 서브에이전트 줄
      if (info.parent && typeof obj.agentId === 'string' && obj.agentId && !info.agentId.endsWith(`:${obj.agentId}`)) {
        info.agentId = `${info.parent}:${obj.agentId}`;
      }

      info.acc.add(obj, { skipSidechain: !info.parent }); // 스캔과 겹친 줄은 누적기가 걸러 낸다
      info.work.add(obj, { skipSidechain: !info.parent });
      trackBackground(obj, info.background);
      if (typeof obj.permissionMode === 'string' && obj.permissionMode) info.permissionMode = obj.permissionMode;
      if (typeof obj.gitBranch === 'string' && obj.gitBranch && obj.gitBranch.length <= 200) info.gitBranch = obj.gitBranch;
      const prompt = info.parent ? undefined : promptText(obj);
      if (prompt) info.lastPrompt = { text: prompt, ts: lineTs(obj, this.now()) };
      const parsed = parseClaudeLine(obj, this.now());
      if (!parsed) continue;
      endedHere = false;
      delete parsed.tokens; // 토큰은 usage 스냅샷으로 (Bus가 tokens를 다시 계산)

      const e: AgentEvent = { agentId: info.agentId, source: 'claude-code', ...parsed };
      if (info.acc.hasData()) e.usage = info.acc.snapshot(this.now());
      const name = info.parent ? info.subagentName : (info.title ?? (info.cwd ? basename(info.cwd) : undefined));
      if (name) e.name = name;
      const meta: Record<string, unknown> = { transcript: file };
      if (info.cwd) meta.cwd = info.cwd;
      if (info.parent) meta.parent = info.parent;
      // 하네스: idle이어도 백그라운드 작업을 기다리는 중이면 턴이 끝난 게 아니다 (항상 실어서 비면 지운다)
      meta.background = [...info.background];
      if (info.permissionMode) meta.permissionMode = info.permissionMode;
      if (info.gitBranch) meta.gitBranch = info.gitBranch;
      if (info.lastPrompt) meta.lastPrompt = info.lastPrompt;
      const limit = detectClaudeLimit(obj, parsed.ts);
      if (limit) meta.rateLimit = limit;
      e.meta = meta;
      out.push(e);
    }
    if (replay && this.ended.has(info.agentId)) {
      // 끝난 세션의 재생: 살리지 않는다 (새로 붙은 줄이 오면 그때 다시 산다)
      return;
    }
    if (!replay && out.length > 0) this.ended.delete(info.agentId);
    const last = out.reduce((m, e) => Math.max(m, e.ts), info.lastTs ?? 0);
    if (endedHere && last > 0) {
      // 세션 종료: 재생이면 마지막 활동 직후 시각으로 (오래 전에 끝난 세션이 방금 나간 것처럼 보이지 않게), 실시간이면 지금
      const ts = replay ? last + 1 : Math.max(this.now(), last + 1);
      const tail = out[out.length - 1];
      out.push({ agentId: info.agentId, source: 'claude-code', kind: 'offline', ts, detail: ADAPTER_DETAIL.sessionEnded, ...(tail?.name ? { name: tail.name } : {}), ...(tail?.meta ? { meta: tail.meta } : {}) });
    }
    if (out.length > 0) info.lastTs = Math.max(info.lastTs ?? 0, ...out.map((e) => e.ts));
    const fresh = emitFresh(out, replay && !this.forced.has(file), this.now() - this.maxAgeMs, emit);
    if (!fresh) this.dropped.add(file);
    else if (this.opts.onWork && info.work.hasData() && info.work.rev !== info.workRev) {
      info.workRev = info.work.rev;
      this.opts.onWork(info.agentId, info.work.snapshot(), info.cwd);
    }
  }
}
