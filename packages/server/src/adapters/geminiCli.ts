import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { dayKey, emptyDay, trimDaily, type AgentEvent, type AgentUsage, type DailyUsage } from '@oma/shared';
import type { Adapter } from './types.ts';
import { isRecord, plainLine } from './summary.ts';
import { DEFAULT_MAX_AGE_MS, emitFresh, lineTs, num, parseJsonLine } from './transcript.ts';
import { parseFirstLine, readHead, readSmall, Tailer } from './tailer.ts';
import { scanJsonl } from './claudeUsage.ts';

/**
 * Gemini CLI (beta, read-only). 형식 근거: google-gemini/gemini-cli
 * packages/core/src/services/chatRecordingService.ts · chatRecordingTypes.ts, config/storage.ts · projectRegistry.ts
 *
 * - 세션 파일: ~/.gemini/tmp/<slug>/chats/session-<YYYY-MM-DDTHH-MM>-<id 앞 8자>.jsonl (append-only)
 *   첫 줄 메타 { sessionId, projectHash, startTime, lastUpdated, kind }, 이후 MessageRecord 한 줄씩.
 *   같은 id의 메시지가 다시 붙으면(토큰·도구 상태 갱신) 마지막 줄이 이긴다. `$set` / `$patch` / `$rewindTo` 줄은 무시.
 * - <slug>/.project_root = 프로젝트 경로(평문). 없으면 ~/.gemini/projects.json { projects: { 경로: slug } }.
 *   옛 버전의 slug는 sha256(경로)라 경로를 되찾을 수 없다 → 공용 라운지.
 * - 하위 에이전트 기록(chats/<부모 id>/<id>.jsonl)과 옛 `.json` 통짜 파일은 읽지 않는다.
 */

type Emit = (e: AgentEvent) => void;
type Parsed = Pick<AgentEvent, 'ts' | 'kind'> & Partial<Pick<AgentEvent, 'detail'>>;

const DETAIL_MAX = 80;
/** `.project_root` is one path; `projects.json` maps paths → slugs */
const PROJECT_ROOT_MAX = 4096;
const PROJECTS_JSON_MAX = 1024 * 1024;
/** 끝난 도구 호출 상태 (CoreToolCallStatus) — 전부 끝났으면 모델이 결과를 읽는 중 */
const FINAL_TOOL = new Set(['success', 'error', 'cancelled']);

/** MessageRecord.content(PartListUnion: string | Part | Part[])의 글자만 이어 붙인다. */
export function geminiText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(geminiText).filter(Boolean).join(' ');
  if (isRecord(content) && typeof content.text === 'string' && content.thought !== true) return content.text;
  return '';
}

/** 메시지 줄인가 ($set·$patch 같은 갱신 줄이나 첫 줄 메타가 아닌) */
function isMessage(obj: Record<string, unknown>): boolean {
  return typeof obj.id === 'string' && typeof obj.type === 'string' && !('$patch' in obj) && !('$set' in obj);
}

/** Gemini CLI 세션(jsonl) 한 줄을 이벤트 조각으로. 상태와 관계없는 줄은 null. */
export function parseGeminiLine(obj: unknown, now: number = Date.now()): Parsed | null {
  if (!isRecord(obj) || !isMessage(obj)) return null;
  const ts = lineTs(obj, now);
  switch (obj.type) {
    case 'user':
      return { kind: 'thinking', ts };
    case 'error': {
      const text = plainLine(geminiText(obj.content), DETAIL_MAX);
      return text ? { kind: 'error', ts, detail: text } : { kind: 'error', ts };
    }
    case 'gemini': {
      const calls = Array.isArray(obj.toolCalls) ? obj.toolCalls.filter(isRecord) : [];
      if (calls.length > 0) {
        // 승인 대기는 지금 기록되지 않지만(scheduled → 완료만) 생기면 그대로 보여 준다
        if (calls.some((c) => c.status === 'awaiting_approval')) return { kind: 'waiting-user', ts };
        const open = calls.find((c) => !FINAL_TOOL.has(String(c.status)));
        if (!open) return { kind: 'thinking', ts };
        const name = typeof open.name === 'string' && open.name ? open.name : 'tool';
        return { kind: 'tool', ts, detail: name };
      }
      // 응답은 스트림이 끝난 뒤 한 번에 기록된다 → 도구 호출 없는 글 = 이번 차례 끝
      const text = plainLine(geminiText(obj.content), DETAIL_MAX);
      return text ? { kind: 'done', ts, detail: text } : { kind: 'thinking', ts };
    }
  }
  return null;
}

interface MsgTokens {
  ts: number | undefined;
  input: number;
  cacheRead: number;
  output: number;
}

/**
 * Gemini 세션 누적 사용량. 메시지(id)마다 tokens가 있고 같은 id가 다시 붙으면 대체한다 — 같은 줄을 다시 넣어도 그대로.
 * TokensSummary: input(prompt, 캐시 포함) · cached · output(candidates) · thoughts · tool(도구용 프롬프트).
 * input = input - cached + tool, cacheRead = cached, output = output + thoughts (생각 토큰도 출력으로 과금).
 */
export class GeminiUsageState {
  private readonly msgs = new Map<string, MsgTokens>();
  private readonly turns = new Set<string>();
  private model: string | undefined;
  private contextTokens: number | undefined;
  private firstTs: number | undefined;

  add(obj: Record<string, unknown>): void {
    if (typeof obj.startTime === 'string' && typeof obj.sessionId === 'string') this.seen(Date.parse(obj.startTime));
    if (!isMessage(obj)) return;
    const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
    this.seen(ts);
    const id = obj.id as string;
    if (obj.type === 'user') this.turns.add(id);
    if (obj.type !== 'gemini') return;
    if (typeof obj.model === 'string' && obj.model) this.model = obj.model;
    if (!isRecord(obj.tokens)) return;
    const t = obj.tokens;
    const cached = num(t.cached);
    this.msgs.set(id, {
      ts: Number.isFinite(ts) ? ts : undefined,
      input: Math.max(0, num(t.input) - cached) + num(t.tool),
      cacheRead: cached,
      output: num(t.output) + num(t.thoughts),
    });
    this.contextTokens = num(t.input);
  }

  private seen(ts: number): void {
    if (Number.isFinite(ts) && (this.firstTs === undefined || ts < this.firstTs)) this.firstTs = ts;
  }

  hasData(): boolean {
    return this.msgs.size > 0 || this.turns.size > 0;
  }

  /** now = 날짜 버킷을 최근 14일로 자르는 기준 */
  snapshot(now: number = Date.now()): AgentUsage {
    const s: AgentUsage = { input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0, turns: this.turns.size };
    const daily: Record<string, DailyUsage> = {};
    for (const m of this.msgs.values()) {
      s.input += m.input;
      s.cacheRead += m.cacheRead;
      s.output += m.output;
      if (m.ts === undefined) continue;
      const b = (daily[dayKey(m.ts)] ??= emptyDay());
      b.input += m.input;
      b.cacheRead += m.cacheRead;
      b.output += m.output;
    }
    const d = trimDaily(daily, now);
    if (d) s.daily = d;
    if (this.model) s.model = this.model;
    if (this.contextTokens !== undefined) s.contextTokens = this.contextTokens;
    if (this.firstTs !== undefined) s.firstTs = this.firstTs;
    return s;
  }
}

/** <slug>/chats/session-*.jsonl (하위 에이전트 폴더 chats/<부모>/ 는 제외) */
const SESSION_RE = /^[^/]+\/chats\/session-[^/]+\.jsonl$/;

interface FileInfo {
  sessionId: string;
  usage: GeminiUsageState;
  cwd?: string;
}

export interface GeminiCliOptions {
  /** 기본 ~/.gemini (tmp/ 와 projects.json 이 있는 곳) */
  home?: string;
  now?: () => number;
  maxAgeMs?: number;
  initialBytes?: number;
  usePolling?: boolean;
}

/** ~/.gemini/tmp/<slug>/chats/session-*.jsonl 을 tail 해서 세션마다 에이전트 하나로 보여준다 (읽기 전용). */
export class GeminiCliAdapter implements Adapter {
  readonly id = 'gemini-cli';
  private readonly home: string;
  private readonly root: string;
  private readonly now: () => number;
  private readonly maxAgeMs: number;
  private readonly files = new Map<string, FileInfo>();
  /** slug 폴더 → 프로젝트 경로 (못 찾았으면 null) */
  private readonly roots = new Map<string, string | null>();
  private tailer: Tailer | undefined;

  constructor(private readonly opts: GeminiCliOptions = {}) {
    this.home = opts.home ?? join(homedir(), '.gemini');
    this.root = join(this.home, 'tmp');
    this.now = opts.now ?? Date.now;
    this.maxAgeMs = opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  }

  /** tmp/ 가 아직 없으면 레지스트리가 5초마다 다시 감지한다 */
  async detect(): Promise<boolean> {
    return existsSync(this.root);
  }

  sourceInfo(): Record<string, unknown> {
    return { beta: true };
  }

  async start(emit: Emit): Promise<void> {
    if (this.tailer) return;
    this.tailer = new Tailer({
      root: this.root,
      depth: 3,
      match: (rel) => SESSION_RE.test(rel),
      // <slug>/chats 까지만 들어간다 (memory·checkpoints·하위 에이전트 폴더는 건너뜀)
      skipDir: (rel) => {
        const parts = rel.split('/');
        return parts.length > 2 || (parts.length === 2 && parts[1] !== 'chats');
      },
      onLines: (file, lines, replay) => this.handle(file, lines, replay, emit),
      now: this.now,
      ...(this.opts.maxAgeMs !== undefined ? { maxAgeMs: this.opts.maxAgeMs } : {}),
      ...(this.opts.initialBytes !== undefined ? { initialBytes: this.opts.initialBytes } : {}),
      ...(this.opts.usePolling !== undefined ? { usePolling: this.opts.usePolling } : {}),
    });
    await this.tailer.start();
  }

  async stop(): Promise<void> {
    const t = this.tailer;
    this.tailer = undefined;
    this.files.clear();
    this.roots.clear();
    await t?.stop();
  }

  /** slug 폴더의 프로젝트 경로: .project_root → projects.json 역참조 */
  private async projectRoot(slugDir: string): Promise<string | undefined> {
    if (this.roots.has(slugDir)) return this.roots.get(slugDir) ?? undefined;
    let found: string | undefined;
    // regular files only, size-capped (a FIFO/device here would hang the adapter — sec-10 S10-1)
    found = (await readSmall(join(slugDir, '.project_root'), PROJECT_ROOT_MAX))?.trim() || undefined; // 없음 = 옛 버전 또는 아직 안 씀
    if (!found) {
      try {
        const reg: unknown = JSON.parse((await readSmall(join(this.home, 'projects.json'), PROJECTS_JSON_MAX)) ?? '');
        const slug = basename(slugDir);
        if (isRecord(reg) && isRecord(reg.projects)) found = Object.entries(reg.projects).find(([, v]) => v === slug)?.[0];
      } catch {
        /* 없음 */
      }
    }
    // 못 찾은 건 캐시하지 않는다 (나중에 생길 수 있음)
    if (found) this.roots.set(slugDir, found);
    return found;
  }

  private async info(file: string): Promise<FileInfo> {
    const known = this.files.get(file);
    if (known) {
      known.cwd ??= await this.projectRoot(dirname(dirname(file)));
      return known;
    }
    const info: FileInfo = { sessionId: basename(file, '.jsonl'), usage: new GeminiUsageState() };
    // 메타(sessionId)는 첫 줄인데 끝 64KB만 읽으므로 앞을 따로 본다.
    const head = parseFirstLine(await readHead(file));
    if (isRecord(head) && typeof head.sessionId === 'string' && /^[\w-]+$/.test(head.sessionId)) info.sessionId = head.sessionId;
    const cwd = await this.projectRoot(dirname(dirname(file)));
    if (cwd) info.cwd = cwd;
    // 날짜별 사용량·차례 수는 파일 전체를 한 번 훑는다 (같은 id는 대체라 tailer 재생과 겹쳐도 두 번 세지 않는다)
    await scanJsonl(file, (obj) => info.usage.add(obj), (line) => line.includes('"tokens"') || line.includes('"type":"user"') || line.includes('"startTime"'));
    this.files.set(file, info);
    return info;
  }

  private async handle(file: string, lines: string[], replay: boolean, emit: Emit): Promise<void> {
    const out: AgentEvent[] = [];
    const info = await this.info(file);
    for (const line of lines) {
      const obj = parseJsonLine(line);
      if (!obj) continue;
      info.usage.add(obj);
      const parsed = parseGeminiLine(obj, this.now());
      if (!parsed) continue;
      const e: AgentEvent = { agentId: `gemini:${info.sessionId}`, source: 'gemini-cli', ...parsed };
      if (info.usage.hasData()) e.usage = info.usage.snapshot(this.now());
      e.meta = info.cwd ? { cwd: info.cwd, transcript: file, beta: true } : { transcript: file, beta: true };
      if (info.cwd) e.name = basename(info.cwd);
      out.push(e);
    }
    emitFresh(out, replay, this.now() - this.maxAgeMs, emit);
  }
}
