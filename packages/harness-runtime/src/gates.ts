import { spawn } from 'node:child_process';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { OMA_STATE_MAX, readRegularText } from './safeRead.ts';
import { dirname, join } from 'node:path';
import type { Gate, GateKind, TaskTestResult } from '@oma/shared';
import { TASKS_DIR } from './instruction.ts';

/** 테스트 게이트·리뷰 판정·승인 게이트 저장 (H4, D17·D31) */

export const TEST_TIMEOUT_MIN = 10;
export const TEST_TAIL_LINES = 40;
const TEST_TAIL_BYTES = 6 * 1024;
const OUTPUT_KEEP_BYTES = 256 * 1024;

export type TestRunner = (command: string, cwd: string, timeoutMs: number) => Promise<TaskTestResult>;

const tailOf = (s: string) => {
  const lines = s.replace(/\s+$/, '').split('\n').slice(-TEST_TAIL_LINES).join('\n');
  return lines.length > TEST_TAIL_BYTES ? lines.slice(-TEST_TAIL_BYTES) : lines;
};

/**
 * dev2-57 (qa-39 B1): the program the shell couldn't find, from its own message — `sh: npm: command not found`,
 * `/bin/sh: 1: pnpm: not found`, `zsh: command not found: npm`, `env: node: No such file or directory`. Else the command's first word
 */
const SHELL_WORDS: ReadonlySet<string> = new Set(['exit', 'cd', 'test', 'true', 'false', 'export', 'set', 'eval', 'exec', 'command', 'env', 'sh', 'bash', 'zsh', 'if', 'for', 'while', 'time', 'sudo']);

export function missingTool(output: string, command: string): string | undefined {
  const name = /[\w.@+-]+/.source;
  const pats = [new RegExp(`command not found: (${name})`), new RegExp(`(${name}): (?:command )?not found`), new RegExp(`env: (${name}): No such file or directory`), new RegExp(`(${name}): No such file or directory`)];
  for (const re of pats) {
    const m = re.exec(output);
    if (m?.[1] && !/^\d+$/.test(m[1]) && !/^(sh|bash|zsh|dash)$/.test(m[1])) return m[1];
  }
  const first = command.trim().split(/\s+/)[0]?.replace(/^.*\//, '');
  // a shell builtin / wrapper isn't "the missing program" (`exit 127`, `env X=1 npm test`) → the plain "can't run" line
  return first && /^[\w.@+-]+$/.test(first) && !SHELL_WORDS.has(first) ? first : undefined;
}

/** exit 127 (not found) / 126 (can't execute), or a spawn error: the command never ran */
const cantRunOf = (code: number | null, output: string, command: string, spawnFailed = false): TaskTestResult['cantRun'] => {
  if (!spawnFailed && code !== 127 && code !== 126) return undefined;
  const tool = missingTool(output, command);
  return tool ? { tool } : {};
};

/**
 * 오피스 테스트 명령을 worktree에서 셸로 실행한다 (사용자가 온보딩에서 정한 명령).
 * 빈 명령은 통과. 시간이 지나면 프로세스 그룹째 끈다.
 */
export const runTestCommand: TestRunner = (command, cwd, timeoutMs) =>
  new Promise((resolve) => {
    const start = Date.now();
    if (!command.trim()) return resolve({ ok: true, command: '', code: 0, tail: '(테스트 명령 없음 — 통과로 봄)', ms: 0 });
    let out = '';
    let timedOut = false;
    const keep = (b: Buffer) => {
      out += b.toString('utf8');
      if (out.length > OUTPUT_KEEP_BYTES) out = out.slice(-OUTPUT_KEEP_BYTES);
    };
    let child;
    try {
      child = spawn(command, { cwd, shell: true, detached: process.platform !== 'win32', env: { ...process.env, CI: '1', FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ ok: false, command, code: null, tail: `실행 실패: ${(e as Error).message}`, ms: Date.now() - start, cantRun: cantRunOf(null, '', command, true)! });
    }
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const kill = () => {
      try {
        if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // 이미 끝남
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    timer.unref?.();
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, command, code: null, tail: tailOf(`${out}\n실행 실패: ${e.message}`), ms: Date.now() - start, cantRun: cantRunOf(null, out, command, true)! });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const r: TaskTestResult = { ok: !timedOut && code === 0, command, code: timedOut ? null : code, tail: tailOf(timedOut ? `${out}\n(시간 초과: ${Math.round(timeoutMs / 60_000)}분)` : out), ms: Date.now() - start };
      if (timedOut) r.timedOut = true;
      const cant = timedOut ? undefined : cantRunOf(code, out, command);
      if (cant) r.cantRun = cant;
      resolve(r);
    });
  });

/**
 * 리뷰 결과 파일의 판정 줄 (D31): `Blocking: none` → 0, `Blocking: <n>` → n, 줄이 없으면 null (미통과 → 사람).
 * 마크다운 강조·목록 기호는 무시한다. 여러 줄이면 마지막 것.
 */
export function parseBlocking(text: string): number | null {
  let found: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:[-*>]\s*)?(?:\*\*|__)?blocking(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(none|no|0|\d+)\b/i.exec(line);
    if (!m) continue;
    const v = m[1]!.toLowerCase();
    found = v === 'none' || v === 'no' ? 0 : Number(v);
  }
  return found;
}

/** 리뷰 역할: 이름이 review로 시작하는 역할 (첫 번째) */
export const isReviewRole = (name: string) => /^review/i.test(name);

// ─── 게이트 저장 (`.oma/tasks/gates.json`) ─────────────────────

export const GATES_FILE = `${TASKS_DIR}/gates.json`;

const KINDS: readonly GateKind[] = ['merge-main', 'push', 'pr'];

const isGate = (v: unknown): v is Gate => {
  if (typeof v !== 'object' || v === null) return false;
  const g = v as Record<string, unknown>;
  return typeof g.id === 'string' && KINDS.includes(g.kind as GateKind) && Array.isArray(g.taskIds) && ['pending', 'approved', 'rejected'].includes(g.status as string);
};

export async function loadGates(root: string): Promise<Gate[]> {
  try {
    const j = JSON.parse(await readRegularText(join(root, GATES_FILE), OMA_STATE_MAX)) as { gates?: unknown };
    return Array.isArray(j.gates) ? j.gates.filter(isGate) : [];
  } catch {
    return [];
  }
}

export async function saveGates(root: string, gates: readonly Gate[]): Promise<void> {
  const path = join(root, GATES_FILE);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify({ version: 1, gates }, null, 2)}\n`);
  await rename(tmp, path);
}

/** 오래된 결정 게이트는 최근 50개만 남긴다 (대기 중은 모두) */
export function pruneGates(gates: readonly Gate[], keep = 50): Gate[] {
  const decided = gates.filter((g) => g.status !== 'pending');
  const drop = new Set(decided.slice(0, Math.max(0, decided.length - keep)).map((g) => g.id));
  return gates.filter((g) => !drop.has(g.id));
}
