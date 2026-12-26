/**
 * 세션 ↔ 개발물 연결 (순수 함수 + 누적기).
 * 트랜스크립트의 파일 편집 도구와 Bash의 git commit / git merge / gh pr create를 모아,
 * 저장소 상태와 맞춰 "이 세션이 만든 것"(건드린 파일, 커밋, PR)을 낸다.
 */
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { AgentWork, RepoState, TouchedFile } from '@oma/shared';
import { isRecord } from '../adapters/summary.ts';

export const EDIT_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export type GitActionKind = 'commit' | 'merge' | 'pr-create';

export interface GitAction {
  kind: GitActionKind;
  toolUseId: string;
  /** 도구를 부른 시각 */
  ts: number;
  /** 결과가 돌아온 시각 */
  resultTs?: number;
  /** 결과에서 찾은 커밋 해시 (`[main 1a2b3c4] 제목`) */
  shas?: string[];
  /** 결과에서 찾은 PR 번호 (…/pull/12) */
  prs?: number[];
  /** 도구 결과가 오류 */
  failed?: boolean;
}

export interface SessionActivity {
  /** 절대 경로 → 횟수·마지막 시각 */
  edits: Map<string, { count: number; lastTs: number }>;
  actions: GitAction[];
}

/**
 * 셸 명령을 실행 단위로 나눈다 (대략): heredoc 본문과 따옴표 안 글자를 지우고 ; & | ( ) 줄바꿈 ` 로 자른다.
 * `$(...)` 안의 명령도 따로 나온다. 파일에 쓰는 글(heredoc)이나 메시지 안의 "git commit"은 명령이 아니다.
 */
export function shellSegments(command: string): string[] {
  let s = command;
  // heredoc 본문: <<'EOF' … EOF / <<-EOF … EOF
  s = s.replace(/<<-?\s*(['"]?)([\w.-]+)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, (m) => m.slice(0, m.indexOf('\n')));
  // 작은따옴표 문자열은 통째로, 큰따옴표는 $( … ) 바깥 글자만 지운다
  s = s.replace(/'[^']*'/g, "''");
  s = s.replace(/"(?:[^"\\$]|\\.|\$(?!\())*"/g, '""');
  return s
    .split(/[;&|()\n`]+|\$\(/)
    .map((seg) => seg.trim())
    .filter(Boolean);
}

/** 실행 단위 앞의 `VAR=값`, env, sudo, time, command 를 걷어낸다 */
function stripPrefix(seg: string): string {
  let rest = seg;
  for (;;) {
    const m = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*|env|sudo|time|command|nohup)\s+/.exec(rest);
    if (!m) return rest;
    rest = rest.slice(m[0].length);
  }
}

/** Bash 명령 안의 git commit / git merge / gh pr create (실행 위치에 있는 것만, 여러 개면 전부) */
export function detectGitActions(command: string): GitActionKind[] {
  const kinds: GitActionKind[] = [];
  const add = (k: GitActionKind) => {
    if (!kinds.includes(k)) kinds.push(k);
  };
  for (const raw of shellSegments(command)) {
    const seg = stripPrefix(raw);
    // git 전역 옵션(-C 경로, -c k=v, --no-pager 등)을 건너뛰고 하위 명령을 본다
    const m = /^git((?:\s+(?:-C\s+\S+|-c\s+\S+|--[\w-]+(?:=\S+)?))*)\s+(commit|merge)\b(.*)$/.exec(seg);
    if (m) {
      // `git merge --abort` 등은 커밋을 만들지 않는다
      if (m[2] === 'merge' && /^\s*--(abort|quit|continue)\b/.test(m[3] ?? '')) continue;
      add(m[2] === 'commit' ? 'commit' : 'merge');
    } else if (/^gh\s+pr\s+create\b/.test(seg)) add('pr-create');
  }
  return kinds;
}

/** git commit 출력의 `[branch abc1234] subject` (root-commit·detached 표시 포함) */
export function commitShasFromOutput(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^\[[^\]\n]*?\s([0-9a-f]{7,40})\]/gm)) out.push(m[1]!);
  return out;
}

export function prNumbersFromOutput(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/g)) {
    const n = Number(m[1]);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

function lineTs(obj: Record<string, unknown>): number | undefined {
  const t = obj.timestamp;
  if (typeof t === 'number' && Number.isFinite(t)) return t;
  if (typeof t === 'string') {
    const ms = Date.parse(t);
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (isRecord(b) && typeof b.text === 'string' ? b.text : '')).join('\n');
}

/**
 * Claude 트랜스크립트 한 파일의 세션 활동. 같은 줄을 두 번 넣어도(전체 스캔 + 끝 재생) 결과가 같다
 * (tool_use id로 중복을 거른다).
 */
export class WorkAccumulator {
  private readonly seenTools = new Set<string>();
  private readonly edits = new Map<string, { count: number; lastTs: number }>();
  private readonly actions = new Map<string, GitAction>();
  private version = 0;

  /** 줄 하나를 넣고 바뀌었으면 true */
  add(obj: Record<string, unknown>, opts: { skipSidechain?: boolean } = {}): boolean {
    if (opts.skipSidechain && obj.isSidechain === true) return false;
    const msg = obj.message;
    if (!isRecord(msg) || !Array.isArray(msg.content)) return false;
    const ts = lineTs(obj);
    if (ts === undefined) return false;
    let changed = false;
    for (const b of msg.content) {
      if (!isRecord(b)) continue;
      if (obj.type === 'assistant' && b.type === 'tool_use' && typeof b.id === 'string') {
        if (this.seenTools.has(b.id)) continue;
        const name = typeof b.name === 'string' ? b.name : '';
        const input = isRecord(b.input) ? b.input : {};
        if (EDIT_TOOLS.has(name)) {
          const p = input.file_path ?? input.notebook_path;
          if (typeof p === 'string' && p) {
            this.seenTools.add(b.id);
            const e = this.edits.get(p);
            if (e) {
              e.count++;
              e.lastTs = Math.max(e.lastTs, ts);
            } else this.edits.set(p, { count: 1, lastTs: ts });
            changed = true;
          }
        } else if (name === 'Bash' && typeof input.command === 'string') {
          const kinds = detectGitActions(input.command);
          if (kinds.length) {
            this.seenTools.add(b.id);
            // 명령 하나에 여러 동작이 있으면 같은 결과를 공유한다
            for (const kind of kinds) this.actions.set(`${b.id}:${kind}`, { kind, toolUseId: b.id, ts });
            changed = true;
          }
        }
      } else if (obj.type === 'user' && b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        for (const kind of ['commit', 'merge', 'pr-create'] as const) {
          const a = this.actions.get(`${b.tool_use_id}:${kind}`);
          if (!a || a.resultTs !== undefined) continue;
          const text = resultText(b.content);
          a.resultTs = ts;
          if (b.is_error === true) a.failed = true;
          const shas = commitShasFromOutput(text);
          if (shas.length) a.shas = shas;
          const prs = prNumbersFromOutput(text);
          if (prs.length) a.prs = prs;
          changed = true;
        }
      }
    }
    if (changed) this.version++;
    return changed;
  }

  /** 바뀔 때마다 오르는 번호 (변경 감지용) */
  get rev(): number {
    return this.version;
  }

  hasData(): boolean {
    return this.edits.size > 0 || this.actions.size > 0;
  }

  snapshot(): SessionActivity {
    return { edits: new Map([...this.edits].map(([k, v]) => [k, { ...v }])), actions: [...this.actions.values()].map((a) => ({ ...a })) };
  }
}

/** 커밋 시각(초 단위)이 명령 직전에 찍힐 수 있어서 앞쪽 여유 */
export const MATCH_BEFORE_MS = 5_000;
/** 결과가 없을 때(아직 실행 중 등) 명령 뒤로 이 시간 안의 커밋을 본다 */
export const MATCH_AFTER_MS = 120_000;
export const TOUCHED_LIMIT = 300;

/**
 * 세션 활동 + 저장소 상태 → 이 세션의 개발물 (순수 함수).
 * - 건드린 파일: 저장소 안의 것만 상대 경로로. 지금 변경 목록에 있으면 uncommitted.
 * - 커밋: 결과에서 해시를 찾았으면 그 해시로, 없으면 명령 시각 ~ 결과 시각(+여유) 사이에 생긴 커밋.
 * - PR: 결과의 PR URL, 없으면 그 시각 무렵 생긴 이 저장소의 PR.
 * cwd: 상대 경로로 기록된 파일을 풀 기준 (세션 시작 폴더)
 */
export function matchSessionWork(activity: SessionActivity, repo: Pick<RepoState, 'path' | 'changes' | 'commits' | 'remote'>, cwd?: string): AgentWork {
  const root = repo.path;
  const changed = new Set(repo.changes.map((c) => c.path));
  const touchedFiles: TouchedFile[] = [];
  for (const [p, e] of activity.edits) {
    const abs = isAbsolute(p) ? p : resolve(cwd ?? root, p);
    const rel = relative(root, abs);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
    const path = rel.split(sep).join('/');
    const t: TouchedFile = { path, count: e.count, lastTs: e.lastTs };
    if (changed.has(path) || [...changed].some((c) => c.endsWith('/') && path.startsWith(c))) t.uncommitted = true;
    touchedFiles.push(t);
  }
  touchedFiles.sort((a, b) => b.lastTs - a.lastTs || a.path.localeCompare(b.path));
  if (touchedFiles.length > TOUCHED_LIMIT) touchedFiles.length = TOUCHED_LIMIT;

  const commits: string[] = [];
  for (const c of repo.commits) {
    const hit = activity.actions.some((a) => {
      if (a.kind === 'pr-create' || a.failed) return false;
      if (a.shas?.length) return a.shas.some((s) => c.sha.startsWith(s));
      const end = (a.resultTs ?? a.ts) + (a.resultTs !== undefined ? MATCH_BEFORE_MS : MATCH_AFTER_MS);
      return c.ts >= a.ts - MATCH_BEFORE_MS && c.ts <= end;
    });
    if (hit) commits.push(c.sha);
  }

  const prs: number[] = [];
  const known = repo.remote.provider === 'github' && repo.remote.available ? repo.remote.prs : [];
  for (const a of activity.actions) {
    if (a.kind !== 'pr-create' || a.failed) continue;
    if (a.prs?.length) {
      for (const n of a.prs) if (!prs.includes(n)) prs.push(n);
      continue;
    }
    const end = (a.resultTs ?? a.ts) + MATCH_AFTER_MS;
    for (const pr of known) if (pr.createdAt >= a.ts - MATCH_BEFORE_MS && pr.createdAt <= end && !prs.includes(pr.number)) prs.push(pr.number);
  }
  return { touchedFiles, commits, prs };
}

/** 개발물이 같은가 (바뀔 때만 브로드캐스트) */
export function sameWork(a: AgentWork | undefined, b: AgentWork | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
