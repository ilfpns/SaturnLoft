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
      return resolve({ ok: false, command, code: null, tail: `실행 실패: ${(e as Error).message}`, ms: Date.now() - start });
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
      resolve({ ok: false, command, code: null, tail: tailOf(`${out}\n실행 실패: ${e.message}`), ms: Date.now() - start });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const r: TaskTestResult = { ok: !timedOut && code === 0, command, code: timedOut ? null : code, tail: tailOf(timedOut ? `${out}\n(시간 초과: ${Math.round(timeoutMs / 60_000)}분)` : out), ms: Date.now() - start };
      if (timedOut) r.timedOut = true;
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
