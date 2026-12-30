import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { RoleDef } from '@oma/shared';
import { GATED_PATHS, PROTECTED_PATHS } from '@oma/harness-core';
import { readRegularText, type GuardPolicy } from '@oma/harness-runtime';
import { shellQuote } from './paneStart.ts';

/**
 * role-guard (sec-25 S25-1/S25-6, plan-13 D90): 앱이 띄우는 Claude pane에 PreToolUse 훅을 붙여 Edit/Write를 실제로 막는다.
 * - 출력 예외 (D104): 정책 `outputs`(이 지시의 결과·상세·계약·계획 JSON)는 먼저 본다 — 정확한 경로, `<root>/.oma/tasks` 바로 아래,
 *   없거나 링크 아닌 보통 파일(nlink 1)일 때만 통과. 아니면 아래 규칙으로
 * - 읽기 전용 역할: 시작 인자 `--disallowedTools Edit,NotebookEdit,MultiEdit` (Write는 켜 둠) + 훅이 outputs 밖 쓰기 모두 거부
 * - 쓰기 역할: 훅이 작업 경로 밖·P1 보호 경로(`.git` 내부 포함)·(owns ∩ paths) 밖 쓰기 거부.
 *   P2(`package.json`, D101)는 Task owns에 그 파일이 정확히 있을 때만 허용 (게이트에서 사용자 확인)
 * 훅 설정·스크립트·정책은 사용자 소유 `~/.oh-my-agents/guard/` (저장소 밖 — 에이전트가 고칠 `.oma/`가 아님).
 * 실패 닫힘: 정책을 못 읽거나 입력이 이상하면 거부 (exit 2). Bash는 계속 Claude 승인을 묻는다 (이 훅은 파일 도구만).
 * 직접 띄운(adopt) pane에는 붙일 수 없다 → "권한 강제 안 됨" (plan-13).
 */

export const GUARDED_TOOLS = 'Edit|Write|MultiEdit|NotebookEdit';

/**
 * 훅 본체 — 이 함수의 소스를 그대로 `role-guard.cjs`로 쓴다 (밖의 이름을 쓰지 않는다: 인자로 받은 require와 process만).
 * glob 규칙은 @oma/harness-core glob.ts·protect.ts와 같다 (guard.test.ts가 같은 표로 맞춰 본다).
 * argv[2] = 정책 파일, stdin = Claude PreToolUse 입력. exit 2 = 막음 (실패 닫힘), 0 = 통과.
 * PROTECTED = P1 (항상 거부), GATED = P2 (owns에 정확한 파일 이름이 있을 때만)
 */
export function roleGuardMain(load: (id: string) => unknown, PROTECTED: readonly string[], GATED: readonly string[], GUARDED: string): void {
  // require는 인자로 받는다 (번들러가 함수 안의 require를 바꾸지 않게)
  const fs = load('node:fs') as typeof import('node:fs');
  const path = load('node:path') as typeof import('node:path');
  const os = load('node:os') as typeof import('node:os');
  const deny = (why: string): never => {
    process.stderr.write(`Blocked by SaturnLoft role-guard: ${why}\n`);
    process.exit(2);
  };
  const fold = (p: string) => p.normalize('NFC').replace(/\\/g, '/').toLowerCase();
  const braces = (p: string): string[] => {
    const o = p.indexOf('{');
    if (o < 0) return [p];
    let d = 0;
    let c = -1;
    const cuts = [o];
    for (let i = o; i < p.length; i++) {
      if (p[i] === '{') d++;
      else if (p[i] === '}') {
        d--;
        if (d === 0) {
          c = i;
          break;
        }
      } else if (p[i] === ',' && d === 1) cuts.push(i);
    }
    if (c < 0) return [p];
    cuts.push(c);
    const out: string[] = [];
    for (let k = 0; k < cuts.length - 1 && out.length < 64; k++) for (const e of braces(p.slice(0, o) + p.slice(cuts[k]! + 1, cuts[k + 1]) + p.slice(c + 1))) out.push(e);
    return out;
  };
  const norm = (p: string) => p.trim().replace(/^\.\//, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/');
  const segs = (p: string) => (p ? p.split('/') : []);
  const wild = (x: string) => /[*?[{]/.test(x);
  const segRe = (seg: string) => {
    let src = '';
    for (let i = 0; i < seg.length; i++) {
      const ch = seg[i]!;
      if (ch === '*') src += '[^/]*';
      else if (ch === '?') src += '[^/]';
      else if (ch === '[') {
        const e = seg.indexOf(']', i + 1);
        if (e < 0) src += '\\[';
        else {
          src += `[${seg.slice(i + 1, e).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
          i = e;
        }
      } else src += ch.replace(/[.+^${}()|\\\]]/g, '\\$&');
    }
    return new RegExp(`^${src}$`);
  };
  const patSegs = (p: string) => {
    const x = segs(norm(p));
    return x.some(wild) || !x.length ? x : [...x, '**'];
  };
  const match = (pat: string[], p: string[], i = 0, j = 0): boolean => {
    if (i === pat.length) return j === p.length;
    if (pat[i] === '**') {
      for (let k = j; k <= p.length; k++) if (match(pat, p, i + 1, k)) return true;
      return false;
    }
    if (j === p.length) return false;
    return segRe(pat[i]!).test(p[j]!) && match(pat, p, i + 1, j + 1);
  };
  const one = (g: string, p: string) => braces(fold(g).replace(/^!/, '')).some((x) => match(patSegs(x), segs(norm(fold(p)))));
  const list = (gs: readonly string[], p: string) => gs.filter((g) => !g.trim().startsWith('!')).some((g) => one(g, p)) && !gs.filter((g) => g.trim().startsWith('!')).some((g) => one(g, p));
  const real = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      // 아직 없는 파일: 있는 부모까지 실제 경로로
      const parent = path.dirname(p);
      return parent === p ? p : path.join(real(parent), path.basename(p));
    }
  };
  try {
    const input = JSON.parse(fs.readFileSync(0, 'utf8')) as { tool_name?: unknown; tool_input?: Record<string, unknown>; cwd?: unknown };
    const policy = JSON.parse(fs.readFileSync(process.argv[2] ?? '', 'utf8')) as { role: string; readOnly: boolean; workdir: string; root?: string; paths?: string[]; owns?: string[]; outputs?: string[] };
    const tool = String(input.tool_name ?? '');
    if (!new RegExp(`^(${GUARDED})$`).test(tool)) process.exit(0);
    const raw = String(input.tool_input?.file_path ?? input.tool_input?.notebook_path ?? '');
    if (!raw) deny('no file path');
    const target = path.resolve(String(input.cwd ?? process.cwd()), raw);
    // D104: 이 지시의 출력 파일은 먼저 (읽기 전용 역할 포함). 세 조건이 모두 맞을 때만 — 아니면 아래 규칙으로
    if (policy.outputs?.length && policy.root && policy.outputs.some((o) => fold(o) === fold(target))) {
      // `.oma`·`tasks`가 링크면 실제 경로가 달라진다 → 통과 안 함
      const sameDir = fold(real(path.dirname(target))) === fold(path.join(real(policy.root), '.oma', 'tasks'));
      let plain = false;
      try {
        const st = fs.lstatSync(target);
        plain = st.isFile() && !st.isSymbolicLink() && st.nlink === 1;
      } catch (e) {
        plain = (e as { code?: string }).code === 'ENOENT';
      }
      if (sameDir && plain) process.exit(0);
    }
    if (policy.readOnly) deny(`role ${policy.role} is read-only (no file edits except its own result files)`);
    const abs = real(target);
    const inside = (base: string) => {
      const r = path.relative(real(base), abs);
      return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
    };
    if (!inside(policy.workdir)) {
      // git 내부·하네스 상태는 어디서든 거부 (worktree에서 본 저장소 .git·.oma에 닿는 경우 — 임시 폴더 안이어도). 자기 출력 파일은 위에서 통과
      const parts = segs(fold(abs).split(path.sep).join('/'));
      if (parts.includes('.git')) deny(`${abs} is inside git internals (.git)`);
      if (parts.includes('.oma')) deny(`${abs} is harness state (.oma); only this task's own result files may be written there`);
      if ([os.tmpdir(), '/tmp', '/private/tmp'].some(inside)) process.exit(0);
      deny(`${abs} is outside the working directory ${policy.workdir}`);
    }
    const rel = path.relative(real(policy.workdir), abs).split(path.sep).join('/');
    if (PROTECTED.some((g) => one(g, rel))) deny(`${rel} is a protected path (agent instructions, git internals, CI, tool or harness settings)`);
    if (GATED.some((g) => one(g, rel))) {
      // P2: 정확한 파일 이름이 owns에 있어야 (glob 불가). 역할 paths와 무관 — 게이트가 사용자 확인으로 보낸다
      const exact = (g: string) => !g.trim().startsWith('!') && !wild(g) && norm(fold(g)).replace(/^(\.\/)+/, '') === norm(fold(rel));
      if (policy.owns?.some(exact)) process.exit(0);
      deny(`${rel} needs the user's review; it may change only when this task's owns lists that exact file`);
    }
    if (policy.owns?.length && !list(policy.owns, rel)) deny(`${rel} is outside this task's owns (${policy.owns.join(', ')})`);
    if (policy.paths?.length && !list(policy.paths, rel)) deny(`${rel} is outside role ${policy.role} paths (${policy.paths.join(', ')})`);
    process.exit(0);
  } catch (e) {
    deny(`could not check this edit (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** 훅 스크립트 파일 내용 (CommonJS, 의존성 없음) */
export function guardScript(protectedPaths: readonly string[] = PROTECTED_PATHS, gatedPaths: readonly string[] = GATED_PATHS): string {
  return `// SaturnLoft role-guard — generated; edits are overwritten. Exit 2 = block (fail closed).\n'use strict';\n(${roleGuardMain.toString()})(require, ${JSON.stringify(protectedPaths)}, ${JSON.stringify(gatedPaths)}, ${JSON.stringify(GUARDED_TOOLS)});\n`;
}

/** Session env the guard settings pin (sec-28 S28-1): empty = off, whatever the repo's `.claude/settings{,.local}.json` sets */
export const GUARD_ENV_OVERRIDES: Readonly<Record<string, string>> = {
  CLAUDE_CODE_SHELL_PREFIX: '',
  LD_PRELOAD: '',
  LD_LIBRARY_PATH: '',
  LD_AUDIT: '',
  DYLD_INSERT_LIBRARIES: '',
  DYLD_LIBRARY_PATH: '',
  DYLD_FRAMEWORK_PATH: '',
};

/**
 * Hook command (sec-28 S28-1): an empty environment for node (repo `env.NODE_OPTIONS=--require …` would run inside the guard and
 * could exit 0). Absolute paths only; TMPDIR is pinned to the server's so the tmp allowance stays the same. Windows: plain argv
 */
export function guardCommand(node: string, script: string, policy: string, platform: NodeJS.Platform = process.platform): string {
  const argv = platform === 'win32' ? [node, script, policy] : ['/usr/bin/env', '-i', `TMPDIR=${tmpdir()}`, node, script, policy];
  return argv.map(shellQuote).join(' ');
}

/** 오피스 키 (저장소 최상위 경로의 해시 앞부분) */
export const officeKey = (root: string) => createHash('sha256').update(root).digest('hex').slice(0, 16);

async function writePrivate(path: string, text: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, text, { mode, flag: 'wx' });
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

/** `~/.oh-my-agents/guard/` 아래 스크립트·설정·정책 */
export class GuardFiles {
  readonly script: string;
  private scriptReady: Promise<void> | undefined;

  constructor(
    readonly dir: string,
    private readonly node: string = process.execPath,
  ) {
    this.script = join(dir, 'role-guard.cjs');
  }

  private ensureScript(): Promise<void> {
    this.scriptReady ??= (async () => {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await chmod(this.dir, 0o700);
      await writePrivate(this.script, guardScript());
    })();
    return this.scriptReady;
  }

  policyPath(root: string, agent: string): string {
    return join(this.dir, officeKey(root), `${agent}.policy.json`);
  }

  settingsPath(root: string, agent: string): string {
    return join(this.dir, officeKey(root), `${agent}.settings.json`);
  }

  /** 정책 쓰기 (dispatch마다 Task owns로, 시작할 때 역할 기본값으로) */
  async writePolicy(root: string, agent: string, policy: GuardPolicy): Promise<void> {
    await writePrivate(this.policyPath(root, agent), `${JSON.stringify(policy)}\n`);
  }

  /** 지금 정책 (없거나 못 읽으면 undefined) — S28-5: 재시작 뒤에도 정책 주인(taskId)을 디스크에서 본다 */
  async readPolicy(root: string, agent: string): Promise<GuardPolicy | undefined> {
    try {
      const j = JSON.parse(await readRegularText(this.policyPath(root, agent), 64 * 1024)) as GuardPolicy;
      return typeof j === 'object' && j !== null && typeof j.taskId === 'string' ? j : undefined;
    } catch {
      return undefined;
    }
  }

  /** pane 시작 전: 스크립트 + 역할 기본 정책 + `--settings` 파일. 경로를 돌려준다 (실패하면 던진다 → 시작하지 않음) */
  async prepare(root: string, prefix: string, role: RoleDef): Promise<string> {
    await this.ensureScript();
    const agent = `${prefix}-${role.name}`;
    const policy = this.policyPath(root, agent);
    await this.writePolicy(root, agent, { role: role.name, readOnly: !role.permissions.write, workdir: root, root, paths: [...role.permissions.paths], owns: [], taskId: '' });
    // sec-27 S27-1: a repo's `.claude/settings{,.local}.json` with `disableAllHooks: true` turns every non-managed hook off,
    // including this one. `--settings` outranks project/local settings, so an explicit false keeps the guard on (verified on Claude Code 2.1.311)
    const settings = {
      disableAllHooks: false,
      // sec-28 S28-1: repo settings `env` reaches the hook process. CLAUDE_CODE_SHELL_PREFIX wraps (and can skip) the hook command;
      // loader variables run repo code in the shell before node starts. Flag settings env outranks project/local env (verified)
      env: GUARD_ENV_OVERRIDES,
      hooks: { PreToolUse: [{ matcher: GUARDED_TOOLS, hooks: [{ type: 'command', command: guardCommand(this.node, this.script, policy) }] }] },
    };
    const path = this.settingsPath(root, agent);
    await writePrivate(path, `${JSON.stringify(settings, null, 2)}\n`);
    return path;
  }
}
