import { appendFile, mkdtemp, mkdir, rm, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseFirstLine, readHead, Tailer } from './tailer.ts';

let dir: string;
let tailer: Tailer | undefined;
let got: { file: string; line: string }[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oma-tailer-'));
  got = [];
});
afterEach(async () => {
  await tailer?.stop();
  tailer = undefined;
  await rm(dir, { recursive: true, force: true });
});

function make(extra: Partial<ConstructorParameters<typeof Tailer>[0]> = {}) {
  tailer = new Tailer({
    root: dir,
    match: (rel) => rel.endsWith('.jsonl'),
    onLines: (file, lines) => {
      for (const line of lines) got.push({ file, line });
    },
    usePolling: true,
    ...extra,
  });
  return tailer;
}

const lines = () => got.map((g) => g.line);

describe('Tailer', () => {
  it('reads existing recent files, then only appended lines', async () => {
    const f = join(dir, 'a.jsonl');
    await writeFile(f, 'one\ntwo\n');
    await make().start();
    expect(lines()).toEqual(['one', 'two']);

    await appendFile(f, 'three\n');
    await vi.waitFor(() => expect(lines()).toEqual(['one', 'two', 'three']));
  });

  it('marks only the first batch of each file as replay', async () => {
    const f = join(dir, 'a.jsonl');
    await writeFile(f, 'one\n');
    const flags: boolean[] = [];
    await make({ onLines: (_f, _l, replay) => void flags.push(replay) }).start();
    await appendFile(f, 'two\n');
    await vi.waitFor(() => expect(flags).toEqual([true, false]));
  });

  it('buffers a partial last line until its newline arrives', async () => {
    const f = join(dir, 'a.jsonl');
    await writeFile(f, '{"a":1}\n{"b":');
    await make().start();
    expect(lines()).toEqual(['{"a":1}']);

    await appendFile(f, '2}\n');
    await vi.waitFor(() => expect(lines()).toEqual(['{"a":1}', '{"b":2}']));
  });

  it('keeps multibyte characters intact across reads', async () => {
    const f = join(dir, 'a.jsonl');
    const word = Buffer.from('한글', 'utf8');
    await writeFile(f, Buffer.concat([Buffer.from('x'), word.subarray(0, 2)]));
    await make().start();
    await appendFile(f, Buffer.concat([word.subarray(2), Buffer.from('\n')]));
    await vi.waitFor(() => expect(lines()).toEqual(['x한글']));
  });

  it('ignores files not modified in the last 30 minutes at startup', async () => {
    const old = join(dir, 'old.jsonl');
    const fresh = join(dir, 'fresh.jsonl');
    await writeFile(old, 'old\n');
    await writeFile(fresh, 'fresh\n');
    const past = (Date.now() - 31 * 60_000) / 1000;
    await utimes(old, past, past);
    const t = make();
    await t.start();
    expect(lines()).toEqual(['fresh']);
    expect(t.tracked()).toEqual([fresh]);
  });

  it('only reads the last initialBytes of a file, dropping the cut line', async () => {
    const f = join(dir, 'a.jsonl');
    await writeFile(f, 'aaaaaaaaaa\nbbbb\ncccc\n'); // 21 bytes
    await make({ initialBytes: 8 }).start(); // 'bb\ncccc\n' → 앞의 잘린 'bb'는 버림
    expect(lines()).toEqual(['cccc']);
  });

  it('picks up new files and files in subdirectories', async () => {
    await make().start();
    await mkdir(join(dir, 'sub'));
    await writeFile(join(dir, 'sub', 'n.jsonl'), 'new\n');
    await writeFile(join(dir, 'skip.txt'), 'nope\n');
    await vi.waitFor(() => expect(lines()).toEqual(['new']));
  });

  it('restarts from 0 when the file is truncated', async () => {
    const f = join(dir, 'a.jsonl');
    await writeFile(f, 'one\ntwo\n');
    await make().start();
    await truncate(f, 0);
    await new Promise((r) => setTimeout(r, 150));
    await appendFile(f, 'x\n');
    await vi.waitFor(() => expect(lines()).toEqual(['one', 'two', 'x']));
  });
});

describe('readHead / parseFirstLine', () => {
  it('parses the first complete line only', async () => {
    const f = join(dir, 'a.jsonl');
    await writeFile(f, '{"type":"session_meta"}\n{"x":1}\n');
    expect(parseFirstLine(await readHead(f))).toEqual({ type: 'session_meta' });
    expect(parseFirstLine(await readHead(f, 5))).toBeUndefined();
    expect(await readHead(join(dir, 'missing'))).toBe('');
  });
});

describe('FIFOs / devices named like transcripts never block (sec-10 S10-1)', () => {
  const mkfifo = async (p: string) => (await import('node:child_process')).execFileSync('mkfifo', [p]);
  const unix = process.platform !== 'win32';

  it.runIf(unix)('readHead / readSmall / scanJsonl return at once for a named pipe', async () => {
    const { readSmall } = await import('./tailer.ts');
    const { scanJsonl } = await import('./claudeUsage.ts');
    const f = join(dir, 'pipe.jsonl');
    await mkfifo(f);
    expect(await readHead(f)).toBe('');
    expect(await readSmall(f, 10)).toBeUndefined();
    expect(await scanJsonl(f, () => undefined)).toBe(0);
  }, 5_000);

  it.runIf(unix)('a named pipe among the files does not hang start(); regular files still tail', async () => {
    await mkfifo(join(dir, 'pipe.jsonl'));
    await writeFile(join(dir, 'a.jsonl'), 'one\n');
    await make().start();
    await vi.waitFor(() => expect(lines()).toEqual(['one']));
  }, 5_000);
});
