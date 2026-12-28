import { constants } from 'node:fs';
import { open, stat, type FileHandle } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import { watch, type FSWatcher } from 'chokidar';

const NL = 0x0a;

/**
 * Opens a regular file for reading, or throws. Non-blocking open + fstat: a FIFO or device named like a transcript
 * (`session-x.jsonl` → named pipe, `.project_root` → `/dev/stdin`) would otherwise block a libuv thread forever
 * (sec-10 S10-1, same as sec-7 S7-3 for the conflict scanner). The fd is the checked file, so there is no stat/open race.
 */
export async function openRegular(file: string): Promise<FileHandle> {
  const fh = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if ((await fh.stat()).isFile()) return fh;
  } catch {
    // fall through
  }
  await fh.close();
  throw Object.assign(new Error(`not a regular file: ${file}`), { code: 'ENOTREG' });
}

/** First `max` bytes of a regular file as UTF-8 (missing, unreadable or not a regular file → undefined) */
export async function readSmall(file: string, max: number): Promise<string | undefined> {
  let fh: FileHandle | undefined;
  try {
    fh = await openRegular(file);
    const buf = Buffer.alloc(max);
    const { bytesRead } = await fh.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return undefined;
  } finally {
    await fh?.close();
  }
}

export interface TailerOptions {
  /** 감시할 루트 디렉터리 */
  root: string;
  /** root 기준 상대 경로('/' 구분)가 tail 대상 파일인지 */
  match: (rel: string) => boolean;
  /** 들어가지 않을 디렉터리 (root 기준 상대 경로) */
  skipDir?: (rel: string) => boolean;
  /** root 아래로 몇 단계까지 볼지 */
  depth?: number;
  /**
   * 새로 붙은 완전한 줄들 (빈 줄 제외). Promise를 돌려주면 같은 파일의 다음 읽기는 그 뒤에 한다.
   * replay: 이 파일에서 처음 넘기는 묶음(끝 initialBytes를 따라잡는 읽기)이면 true.
   */
  onLines: (file: string, lines: string[], replay: boolean) => void | Promise<void>;
  now?: () => number;
  /** 시작 시 이보다 오래 수정되지 않은 파일은 무시 (기본 30분) */
  maxAgeMs?: number;
  /** 처음 볼 때 파일 끝에서 읽을 바이트 수 (기본 64KB) */
  initialBytes?: number;
  /** 테스트·네트워크 드라이브용 */
  usePolling?: boolean;
}

interface FileState {
  offset: number;
  /** 아직 줄바꿈이 오지 않은 마지막 조각 */
  partial: Buffer;
  /** 파일 중간부터 읽기 시작해서 첫 조각이 잘린 줄일 때 */
  dropFirst: boolean;
  /** 같은 파일의 읽기를 순서대로 */
  queue: Promise<void>;
  /** 아직 한 번도 줄을 넘기지 않았음 */
  first: boolean;
}

/**
 * 디렉터리를 감시하며 `*.jsonl` 같은 줄 단위 파일을 tail 한다.
 * 파일을 처음 볼 때는 끝의 initialBytes만 읽어 현재 상태를 복원하고, 이후엔 append된 부분만 넘긴다.
 * 파일은 읽기만 한다.
 */
export class Tailer {
  private readonly files = new Map<string, FileState>();
  private readonly opts: Required<Omit<TailerOptions, 'skipDir' | 'depth'>> & Pick<TailerOptions, 'skipDir' | 'depth'>;
  private watcher: FSWatcher | undefined;

  constructor(opts: TailerOptions) {
    this.opts = {
      now: Date.now,
      maxAgeMs: 30 * 60_000,
      initialBytes: 64 * 1024,
      usePolling: false,
      ...opts,
    };
  }

  /** 감시를 시작하고, 시작 시점 파일들의 초기 읽기가 끝나면 resolve. */
  async start(): Promise<void> {
    if (this.watcher) return;
    const { root, depth, usePolling, skipDir, match } = this.opts;
    let ready = false;
    const initial: Promise<void>[] = [];

    const watcher = watch(root, {
      depth,
      ignoreInitial: false,
      persistent: true,
      ...(usePolling ? { backend: 'polling' as const, pollingInterval: 50 } : {}),
      ignored: (p, stats) => {
        const rel = this.rel(p);
        if (rel === '') return false;
        if (stats?.isDirectory()) return skipDir?.(rel) ?? false;
        if (stats?.isFile()) return !match(rel);
        return false;
      },
    });
    this.watcher = watcher;

    watcher.on('add', (file) => {
      if (!this.matches(file)) return;
      if (ready) {
        this.track(file);
        return;
      }
      // 시작 시점의 파일은 최근에 수정된 것만 본다.
      initial.push(
        stat(file).then(
          (s) => {
            if (this.opts.now() - s.mtimeMs <= this.opts.maxAgeMs) return this.track(file);
          },
          () => undefined,
        ),
      );
    });
    watcher.on('change', (file) => {
      if (!this.matches(file)) return;
      if (this.files.has(file)) void this.read(file);
      else if (ready) void this.track(file); // 오래돼서 무시하던 파일이 다시 쓰이기 시작함
    });
    watcher.on('unlink', (file) => this.files.delete(file));
    watcher.on('error', () => undefined);

    await new Promise<void>((resolve) => watcher.once('ready', () => resolve()));
    ready = true;
    await Promise.all(initial);
  }

  async stop(): Promise<void> {
    const w = this.watcher;
    this.watcher = undefined;
    this.files.clear();
    await w?.close();
  }

  /**
   * 오래돼서 무시하던 파일도 지금부터 따라간다 (끝 initialBytes부터 다시 읽음).
   * reset이면 이미 따라가던 파일도 처음 본 것처럼 다시 읽는다.
   */
  async follow(file: string, opts: { reset?: boolean } = {}): Promise<void> {
    if (!this.watcher) return;
    if (this.files.has(file) && !opts.reset) return;
    await this.track(file);
  }

  /** 지금 tail 중인 파일 목록 */
  tracked(): string[] {
    return [...this.files.keys()];
  }

  private rel(p: string): string {
    return relative(this.opts.root, p).split(sep).join('/');
  }

  private matches(file: string): boolean {
    return this.opts.match(this.rel(file));
  }

  /** 파일을 처음 볼 때: 끝의 initialBytes부터 읽는다. */
  private track(file: string): Promise<void> {
    const st: FileState = { offset: -1, partial: Buffer.alloc(0), dropFirst: false, queue: Promise.resolve(), first: true };
    this.files.set(file, st);
    return this.read(file);
  }

  private read(file: string): Promise<void> {
    const st = this.files.get(file);
    if (!st) return Promise.resolve();
    st.queue = st.queue.then(() => this.readNow(file, st)).catch(() => undefined);
    return st.queue;
  }

  private async readNow(file: string, st: FileState): Promise<void> {
    if (this.files.get(file) !== st) return; // stop/unlink 이후
    const fh = await openRegular(file);
    try {
      const { size } = await fh.stat();
      if (st.offset < 0) {
        st.offset = Math.max(0, size - this.opts.initialBytes);
        st.dropFirst = st.offset > 0;
      } else if (size < st.offset) {
        // truncate: 처음부터 다시
        st.offset = 0;
        st.partial = Buffer.alloc(0);
        st.dropFirst = false;
      }
      if (size === st.offset) return;

      const chunk = Buffer.alloc(size - st.offset);
      const { bytesRead } = await fh.read(chunk, 0, chunk.length, st.offset);
      st.offset += bytesRead;
      let buf = Buffer.concat([st.partial, chunk.subarray(0, bytesRead)]);

      if (st.dropFirst) {
        const nl = buf.indexOf(NL);
        if (nl < 0) {
          st.partial = Buffer.alloc(0);
          return;
        }
        buf = buf.subarray(nl + 1);
        st.dropFirst = false;
      }

      const last = buf.lastIndexOf(NL);
      // 바이트 단위로 자르므로 멀티바이트 문자가 조각 경계에서 깨지지 않는다.
      st.partial = Buffer.from(last < 0 ? buf : buf.subarray(last + 1));
      if (last < 0) return;
      const lines = buf
        .subarray(0, last)
        .toString('utf8')
        .split('\n')
        .map((l) => l.replace(/\r$/, ''))
        .filter((l) => l.trim() !== '');
      if (lines.length > 0 && this.files.get(file) === st) {
        const replay = st.first;
        st.first = false;
        await this.opts.onLines(file, lines, replay);
      }
    } finally {
      await fh.close();
    }
  }
}

/** 파일 앞부분을 읽는다 (첫 줄의 세션 메타데이터 등). 없으면 ''. */
export async function readHead(file: string, bytes = 64 * 1024): Promise<string> {
  return (await readSmall(file, bytes)) ?? '';
}

/** readHead 결과의 첫 줄을 JSON으로. 잘렸거나 깨졌으면 undefined. */
export function parseFirstLine(head: string): unknown {
  const nl = head.indexOf('\n');
  if (nl < 0) return undefined;
  try {
    return JSON.parse(head.slice(0, nl));
  } catch {
    return undefined;
  }
}
