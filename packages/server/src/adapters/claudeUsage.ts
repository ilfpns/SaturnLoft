import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { openRegular } from './tailer.ts';
import { dayKey, emptyDay, trimDaily, type AgentUsage, type DailyUsage } from '@oma/shared';
import { isRecord } from './summary.ts';
import { num, parseJsonLine } from './transcript.ts';

interface Counted {
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
}

const FIELDS: (keyof Counted)[] = ['input', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h', 'output'];

/** assistant message.usage → 필드별 토큰. 캐시 쓰기는 5m/1h로 나누고, 나뉘어 있지 않으면 전부 5m. */
export function readClaudeUsage(usage: Record<string, unknown>): Counted & { cacheWriteTotal: number } {
  const cc = isRecord(usage.cache_creation) ? usage.cache_creation : undefined;
  const total = num(usage.cache_creation_input_tokens);
  let w5 = total;
  let w1 = 0;
  if (cc && (typeof cc.ephemeral_5m_input_tokens === 'number' || typeof cc.ephemeral_1h_input_tokens === 'number')) {
    w5 = num(cc.ephemeral_5m_input_tokens);
    w1 = num(cc.ephemeral_1h_input_tokens);
  }
  return {
    input: num(usage.input_tokens),
    cacheRead: num(usage.cache_read_input_tokens),
    cacheWrite5m: w5,
    cacheWrite1h: w1,
    output: num(usage.output_tokens),
    cacheWriteTotal: Math.max(total, w5 + w1),
  };
}

function tsOf(obj: Record<string, unknown>): number | undefined {
  if (typeof obj.timestamp !== 'string') return undefined;
  const ms = Date.parse(obj.timestamp);
  return Number.isFinite(ms) ? ms : undefined;
}

function isUserTurn(obj: Record<string, unknown>): boolean {
  if (obj.type !== 'user' || obj.isMeta === true || !isRecord(obj.message)) return false;
  const c = obj.message.content;
  if (typeof c === 'string') return c.trim() !== '';
  return Array.isArray(c) && c.some((b) => isRecord(b) && b.type === 'text');
}

/**
 * Claude 트랜스크립트 한 파일의 세션 누적 사용량.
 * 같은 응답이 content 블록마다 여러 줄로 나뉘고 usage가 반복되므로 message.id별로 필드마다 최댓값만 센다.
 * 같은 줄을 두 번 넣어도(전체 스캔 + 끝 재생) 결과가 같다.
 */
export class ClaudeUsageAccumulator {
  private readonly byMsg = new Map<string, Counted>();
  /** message.id → 처음 본 줄의 로컬 날짜 (같은 응답의 뒷줄도 같은 날에 센다) */
  private readonly msgDay = new Map<string, string>();
  /** 로컬 날짜 → 그날 토큰 (스냅샷 때 최근 14일만 내보낸다) */
  private readonly daily = new Map<string, DailyUsage>();
  private readonly turnIds = new Set<string>();
  private readonly total: Counted = { input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0 };
  private model: string | undefined;
  private contextTokens: number | undefined;
  /** 마지막 assistant 메시지 시각 (이보다 오래된 줄은 model/context를 바꾸지 않음) */
  private lastTs = -Infinity;
  private firstTs: number | undefined;

  add(obj: Record<string, unknown>, opts: { skipSidechain?: boolean } = {}): void {
    if (opts.skipSidechain && obj.isSidechain === true) return;
    const ts = tsOf(obj);
    if (ts !== undefined && (this.firstTs === undefined || ts < this.firstTs)) this.firstTs = ts;

    if (isUserTurn(obj)) {
      // uuid가 없는 줄은 시각+내용으로 (스캔과 재생에서 같은 줄을 두 번 세지 않게)
      const key = typeof obj.uuid === 'string' ? obj.uuid : `${String(obj.timestamp)}|${JSON.stringify((obj.message as Record<string, unknown>).content).slice(0, 120)}`;
      this.turnIds.add(key);
      return;
    }
    if (obj.type !== 'assistant' || !isRecord(obj.message) || !isRecord(obj.message.usage)) return;
    const msg = obj.message;
    const u = readClaudeUsage(msg.usage as Record<string, unknown>);
    const id = typeof msg.id === 'string' ? msg.id : typeof obj.uuid === 'string' ? obj.uuid : undefined;
    const prev = id ? this.byMsg.get(id) : undefined;
    const next: Counted = { ...u };
    // 날짜 버킷: 메시지 시각(없으면 마지막 assistant 시각)의 로컬 날짜
    const at0 = ts ?? (Number.isFinite(this.lastTs) ? this.lastTs : undefined);
    let day = id ? this.msgDay.get(id) : undefined;
    if (!day && at0 !== undefined) {
      day = dayKey(at0);
      if (id) this.msgDay.set(id, day);
    }
    let bucket = day ? this.daily.get(day) : undefined;
    if (day && !bucket) this.daily.set(day, (bucket = emptyDay()));
    for (const f of FIELDS) {
      const before = prev?.[f] ?? 0;
      next[f] = Math.max(before, u[f]);
      this.total[f] += next[f] - before;
      if (bucket) bucket[f] += next[f] - before;
    }
    if (id) this.byMsg.set(id, next);

    const at = ts ?? this.lastTs;
    if (at >= this.lastTs) {
      this.lastTs = at;
      this.contextTokens = u.input + u.cacheRead + u.cacheWriteTotal;
      const model = typeof msg.model === 'string' ? msg.model : undefined;
      if (model && !model.startsWith('<')) this.model = model; // <synthetic> 등 제외
    }
  }

  hasData(): boolean {
    return this.byMsg.size > 0 || this.turnIds.size > 0;
  }

  /** now = 날짜 버킷을 최근 14일로 자르는 기준 */
  snapshot(now: number = Date.now()): AgentUsage {
    const s: AgentUsage = { ...this.total, turns: this.turnIds.size };
    if (this.model) s.model = this.model;
    if (this.contextTokens !== undefined) s.contextTokens = this.contextTokens;
    if (this.firstTs !== undefined) s.firstTs = this.firstTs;
    const daily = trimDaily(Object.fromEntries(this.daily), now);
    if (daily) s.daily = daily;
    return s;
  }
}

/** 사용량에 필요한 줄만 고르는 빠른 거름 (JSON.parse 전에) */
function mayMatter(line: string): boolean {
  return line.includes('"usage"') || line.includes('"type":"user"') || line.includes('"timestamp"');
}

/**
 * 파일 전체를 스트리밍으로 한 번 읽어 누적기에 넣는다 (큰 파일도 이벤트 루프를 오래 막지 않게 줄 단위).
 * 읽은 바이트 수를 돌려준다. 파일이 없거나 읽기 실패면 0.
 */
export async function scanClaudeUsage(
  file: string,
  acc: ClaudeUsageAccumulator,
  opts: { skipSidechain?: boolean; onLine?: (obj: Record<string, unknown>) => void } = {},
): Promise<number> {
  return scanJsonl(
    file,
    (obj) => {
      acc.add(obj, opts);
      opts.onLine?.(obj);
    },
    mayMatter,
  );
}

/** jsonl 파일 전체를 줄 단위 스트리밍으로 읽어 객체마다 onObj. keep으로 JSON.parse 전에 거른다. 읽은 바이트 수(실패면 0). */
export async function scanJsonl(file: string, onObj: (obj: Record<string, unknown>) => void, keep: (line: string) => boolean = () => true): Promise<number> {
  let bytes = 0;
  try {
    // regular files only (a FIFO named like a transcript would block forever — sec-10 S10-1)
    const fh = await openRegular(file);
    const rl = createInterface({ input: createReadStream(file, { fd: fh, encoding: 'utf8' }), crlfDelay: Infinity });
    let n = 0;
    for await (const line of rl) {
      bytes += Buffer.byteLength(line) + 1;
      if (!keep(line)) continue;
      const obj = parseJsonLine(line);
      if (obj) onObj(obj);
      // 아주 긴 파일에서 다른 작업에 숨 쉴 틈을 준다
      if (++n % 2000 === 0) await new Promise((r) => setImmediate(r));
    }
  } catch {
    return 0;
  }
  return bytes;
}
