/** 저장소 패널·게시판·카드용 순수 함수 */
import { repoCiState, type Msg, type AgentState, type AgentWork, type ChangeGroup, type RepoCommit, type RepoFileChange, type RepoState } from '@oma/shared';
import { labels, msgText, t } from './i18n/index.ts';

export type CiState = ReturnType<typeof repoCiState>;

export const CI_LABEL: Record<CiState, string> = labels({ failed: 'repo.ciFailed', pending: 'repo.ciPending', passed: 'repo.ciPassed', none: 'repo.ciNone' });

/** 변경된 파일 수 (staged·unstaged에 모두 있는 파일은 하나로) */
export function changedCount(repo: RepoState | undefined): number {
  return repo ? new Set(repo.changes.map((c) => c.path)).size : 0;
}

/** 게시판·카드 한 줄 요약 */
export function repoSummary(repo: RepoState | undefined): { branch: string; changes: number; ci: CiState; ahead: number; behind: number } | undefined {
  if (!repo || !repo.ok) return undefined;
  return {
    branch: repo.branch ?? (repo.head ? `@${repo.head.slice(0, 7)}` : t('repo.none')),
    changes: changedCount(repo),
    ci: repoCiState(repo),
    ahead: repo.ahead ?? 0,
    behind: repo.behind ?? 0,
  };
}

export const GROUP_ORDER: readonly ChangeGroup[] = ['conflict', 'staged', 'unstaged', 'untracked'];
export const GROUP_LABEL: Record<ChangeGroup, string> = labels({ conflict: 'repo.gConflict', staged: 'repo.gStaged', unstaged: 'repo.gUnstaged', untracked: 'repo.gUntracked' });

export function groupChanges(changes: readonly RepoFileChange[]): { group: ChangeGroup; items: RepoFileChange[] }[] {
  return GROUP_ORDER.map((group) => ({ group, items: changes.filter((c) => c.group === group).sort((a, b) => a.path.localeCompare(b.path)) })).filter((g) => g.items.length > 0);
}

/** 오피스 에이전트들의 work → 경로별로 건드린 에이전트 id (최근에 건드린 순) */
export function touchedBy(agents: readonly AgentState[]): Map<string, string[]> {
  const rows: { path: string; id: string; ts: number }[] = [];
  for (const a of agents) for (const f of a.work?.touchedFiles ?? []) rows.push({ path: f.path, id: a.id, ts: f.lastTs });
  rows.sort((x, y) => y.ts - x.ts);
  const map = new Map<string, string[]>();
  for (const r of rows) {
    const list = map.get(r.path);
    if (!list) map.set(r.path, [r.id]);
    else if (!list.includes(r.id)) list.push(r.id);
  }
  return map;
}

/** 커밋 sha → 만든 에이전트 id들 */
export function commitAuthors(agents: readonly AgentState[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const a of agents)
    for (const sha of a.work?.commits ?? []) {
      const list = map.get(sha);
      if (list) list.push(a.id);
      else map.set(sha, [a.id]);
    }
  return map;
}

export function workSummary(work: AgentWork | undefined): { touched: number; uncommitted: number; commits: number; prs: number } {
  return {
    touched: work?.touchedFiles.length ?? 0,
    uncommitted: work?.touchedFiles.filter((f) => f.uncommitted).length ?? 0,
    commits: work?.commits.length ?? 0,
    prs: work?.prs.length ?? 0,
  };
}

// ─── diff 보기 ───────────────────────────────────────────────

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk' | 'meta';
  text: string;
  oldNo?: number;
  newNo?: number;
}

/** unified diff → 줄 번호가 붙은 줄들. 파일 머리(diff --git, index, ---, +++)는 meta */
export function parseDiff(text: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  for (const line of lines) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      inHunk = true;
      out.push({ kind: 'hunk', text: line });
      continue;
    }
    if (!inHunk || line.startsWith('diff --git ')) {
      inHunk = false;
      out.push({ kind: 'meta', text: line });
      continue;
    }
    if (line.startsWith('+')) out.push({ kind: 'add', text: line.slice(1), newNo: newNo++ });
    else if (line.startsWith('-')) out.push({ kind: 'del', text: line.slice(1), oldNo: oldNo++ });
    else if (line.startsWith('\\')) out.push({ kind: 'meta', text: line });
    else out.push({ kind: 'ctx', text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
  }
  return out;
}

export type DiffBlock = { kind: 'lines'; lines: DiffLine[] } | { kind: 'fold'; lines: DiffLine[] };

/** 바뀐 줄에서 context줄 이상 떨어진 변경 없는 줄 묶음은 접는다 (긴 파일 접기) */
export function foldDiff(lines: readonly DiffLine[], context = 3, minFold = 8): DiffBlock[] {
  const near = lines.map(() => false);
  lines.forEach((l, i) => {
    if (l.kind === 'hunk' || l.kind === 'meta') near[i] = true; // 머리 줄은 늘 보인다
    if (l.kind !== 'add' && l.kind !== 'del') return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) near[k] = true;
  });
  const blocks: DiffBlock[] = [];
  let run: DiffLine[] = [];
  let runFold = false;
  const flush = () => {
    if (!run.length) return;
    if (runFold && run.length >= minFold) blocks.push({ kind: 'fold', lines: run });
    else {
      const last = blocks[blocks.length - 1];
      if (last?.kind === 'lines') last.lines.push(...run);
      else blocks.push({ kind: 'lines', lines: run });
    }
    run = [];
  };
  lines.forEach((l, i) => {
    const fold = !near[i];
    if (fold !== runFold) {
      flush();
      runFold = fold;
    }
    run.push(l);
  });
  flush();
  return blocks;
}

// ─── 커밋 그래프 (간단한 선) ─────────────────────────────────

export interface GraphRow {
  sha: string;
  /** 이 커밋의 칸 */
  lane: number;
  /** 이 줄을 지나가는 칸들 (커밋 칸 포함) */
  lanes: number[];
  /** 병합 커밋: 두 번째 부모가 이어지는 칸 */
  mergeFrom?: number;
}

/**
 * 최신 → 오래된 커밋 목록 → 칸 배치. 칸마다 "기다리는 부모 sha"를 들고 내려가며,
 * 커밋이 기다리던 칸에 놓이고 첫 부모를 같은 칸에, 다른 부모는 새 칸에 이어 준다.
 */
export function commitGraph(commits: readonly RepoCommit[], maxLanes = 4): GraphRow[] {
  const lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];
  for (const c of commits) {
    let lane = lanes.indexOf(c.sha);
    if (lane < 0) {
      lane = lanes.indexOf(null);
      if (lane < 0) lane = lanes.length;
    }
    // 같은 커밋을 기다리던 다른 칸은 여기서 합쳐진다
    for (let i = 0; i < lanes.length; i++) if (i !== lane && lanes[i] === c.sha) lanes[i] = null;
    lanes[lane] = c.parents[0] ?? null;
    let mergeFrom: number | undefined;
    for (const p of c.parents.slice(1)) {
      let k = lanes.indexOf(p);
      if (k < 0) {
        k = lanes.indexOf(null);
        if (k < 0) k = lanes.length;
        if (k >= maxLanes) continue;
        lanes[k] = p;
      }
      mergeFrom = k;
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    const active = lanes.map((v, i) => (v !== null || i === lane ? i : -1)).filter((i) => i >= 0 && i < maxLanes);
    rows.push({ sha: c.sha, lane: Math.min(lane, maxLanes - 1), lanes: active.includes(lane) ? active : [...active, lane], ...(mergeFrom !== undefined ? { mergeFrom } : {}) });
  }
  return rows;
}

/** GitHub 웹 URL (원격이 GitHub일 때만) */
export function githubUrl(repo: RepoState | undefined): string | undefined {
  const r = repo?.remote;
  if (!r || r.provider !== 'github') return undefined;
  if (r.available) return r.url;
  return r.url;
}

/** 게시판에 찍을 브랜치 이름 (3×5 글꼴이 아는 글자만, 길면 자른다) */
export function boardBranch(name: string, max: number): string {
  const up = name.toUpperCase().replace(/[^A-Z0-9/_.\-@]/g, '?');
  return up.length > max ? `${up.slice(0, max - 1)}~` : up;
}

/** gh가 없어서 GitHub를 못 읽음 (서버 ghFailureReason의 ENOENT 문구 "…설치…", qa-7 P2-4) — 로그인 대신 설치를 안내한다 */
export function ghMissing(reason: string | undefined, reasonMsg?: Msg): boolean {
  if (reasonMsg?.code === 'gh.notInstalled') return true;
  return !!reason && /\uC124\uCE58|not installed|ENOENT/i.test(reason) && /gh/i.test(reason);
}

/** gh 사용 불가 이유: 설치 안 됨은 쉬운 말로, 나머지는 서버 메시지 코드 → 지금 언어 */
export function ghReasonText(reason: string, reasonMsg?: Msg): string {
  return ghMissing(reason, reasonMsg) ? t('rp2.ghMissing') : msgText(reasonMsg, reason);
}

export const GH_INSTALL_URL = 'https://cli.github.com/';
