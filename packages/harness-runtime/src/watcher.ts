import { basename, join, relative, sep } from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { TASKS_DIR } from './instruction.ts';
import { OMA_STATE_MAX, readRegularText } from './safeRead.ts';

export interface ResultFile {
  /** 저장소 기준 상대 경로 (`.oma/tasks/<agent>-<N>-result.md`) */
  path: string;
  /** 마지막 줄의 역할 이름 */
  role: string;
  /** contract = 계약을 쓰고 멈춤 (H7c, 계약 단계가 있는 Task만) */
  outcome: 'done' | 'failed' | 'contract';
  /** 앞부분 (~20줄) */
  summary: string;
}

export const SUMMARY_LINES = 20;
const TERMINAL_RE = /^\s*`?([\w.-]+) (done|failed|contract)`?\s*$/;

/** 결과 파일 본문 → 완료 신호. 마지막 줄(공백 아닌)이 `<role> done|failed|contract`가 아니면 null (아직 쓰는 중) */
export function parseResult(path: string, text: string): ResultFile | null {
  const lines = text.split(/\r?\n/);
  let last = lines.length - 1;
  while (last >= 0 && !lines[last]!.trim()) last--;
  if (last < 0) return null;
  const m = TERMINAL_RE.exec(lines[last]!);
  if (!m) return null;
  const body = lines.slice(0, last);
  while (body.length && !body[body.length - 1]!.trim()) body.pop();
  return { path, role: m[1]!, outcome: m[2] as ResultFile['outcome'], summary: body.slice(0, SUMMARY_LINES).join('\n') };
}

export const isResultName = (name: string) => /-result\.md$/.test(name);

export interface TaskFileWatcherOptions {
  /** 저장소 최상위 */
  root: string;
  /** 처리(Promise)가 끝날 때까지 check()가 기다린다 */
  onResult: (r: ResultFile) => void | Promise<void>;
  /** 마지막 변경 뒤 이만큼 조용하면 읽는다 (부분 쓰기 대비) */
  stableMs?: number;
  /** 테스트용: chokidar 없이 notify()만 쓴다 */
  noWatch?: boolean;
  read?: (abs: string) => Promise<string>;
}

/**
 * `.oma/tasks/*-result.md`를 감시한다.
 * 변경마다 stableMs 동안 기다렸다가(디바운스) 마지막 줄이 `<role> done|failed`면 onResult.
 * 같은 내용으로는 한 번만 알린다. 시작할 때 이미 있는 파일도 한 번 본다(서버 재시작 재개용).
 */
export class TaskFileWatcher {
  private readonly root: string;
  private readonly onResult: (r: ResultFile) => void | Promise<void>;
  private readonly stableMs: number;
  private readonly read: (abs: string) => Promise<string>;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** 이미 알린 내용 (path → text) */
  private readonly reported = new Map<string, string>();
  private watcher: FSWatcher | undefined;
  private stopped = false;

  constructor(private readonly opts: TaskFileWatcherOptions) {
    this.root = opts.root;
    this.onResult = opts.onResult;
    this.stableMs = opts.stableMs ?? 500;
    this.read = opts.read ?? ((p) => readRegularText(p, OMA_STATE_MAX));
  }

  start(): void {
    if (this.opts.noWatch || this.watcher) return;
    const dir = join(this.root, TASKS_DIR);
    try {
      const w = watch(dir, { ignoreInitial: false, persistent: false, depth: 0, ignored: (p, st) => !!st?.isFile() && !isResultName(basename(p)) });
      w.on('add', (p) => this.notify(p));
      w.on('change', (p) => this.notify(p));
      w.on('error', () => undefined);
      this.watcher = w;
    } catch {
      // 감시 실패 → runtime 주기 점검(check)으로 대신한다
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await this.watcher?.close();
    this.watcher = undefined;
  }

  /** 파일이 바뀌었다 (절대 경로 또는 저장소 기준 상대 경로) */
  notify(path: string): void {
    if (this.stopped || !isResultName(basename(path))) return;
    const rel = (path.startsWith(this.root) ? relative(this.root, path) : path).split(sep).join('/');
    const old = this.timers.get(rel);
    if (old) clearTimeout(old);
    const t = setTimeout(() => {
      this.timers.delete(rel);
      void this.check(rel);
    }, this.stableMs);
    t.unref?.();
    this.timers.set(rel, t);
  }

  /** 지금 내용을 읽어 완료 신호면 알린다. 알렸으면 true */
  async check(rel: string): Promise<boolean> {
    let text: string;
    try {
      text = await this.read(join(this.root, rel));
    } catch {
      return false;
    }
    if (this.stopped || this.reported.get(rel) === text) return false;
    const r = parseResult(rel, text);
    if (!r) return false;
    this.reported.set(rel, text);
    await this.onResult(r);
    return true;
  }
}
