import { goalTitle, type AgentKind, type AgentState, type Gate, type Task } from '@oma/shared';
import { toneOf, type Tone } from '../components/ui.tsx';
import { STATUS_LABELS } from '../office/palette.ts';
import { harnessTaskTitle } from '../meta.ts';
import { detailText, t } from '../i18n/index.ts';
import { sourceName } from '../easy.ts';
import { agentKind, type ConnKind } from '../connectors.ts';

/**
 * 오피스 "블록 보기" (brief-13 §3-3, 순수 함수): 에이전트 = 블록, "누가 누구에게 일을 넘기는지" = 선.
 * 선은 작업 담당자와 의존 관계로 계산한다 — 리더 → 담당 (지금 맡긴 작업 이름), 앞 작업 담당 → 뒤 작업 담당,
 * 승인 대기 게이트가 있으면 마지막 "합치기" 블록.
 * 배치는 작업 그래프(taskLayout)와 같은 규칙: 깊이별 열(좌→우), 같은 열 안에서는 들어온 순서대로.
 */

export const BLOCK_SIZE = 96;
export const BLOCK_COL_W = 260;
export const BLOCK_ROW_H = 160;
/** 한 열에 세로로 놓는 블록 수 (넘치면 옆에 작은 열) */
export const BLOCK_MAX_ROWS = 6;
/** 작은 열 사이 간격 (블록 + 이름 줄 폭) */
export const BLOCK_SUB_W = 190;
/** 선 위 글자 최대 길이 (넘치면 말줄임) */
export const WIRE_LABEL_MAX = 18;
export const MERGE_ID = 'merge';
/** 좁은 화면(≤700) 위→아래 배치: 깊이 = 줄, 같은 깊이는 옆으로. 한 줄에 놓는 블록 수 (넘치면 아래에 작은 줄) */
export const BLOCK_V_MAX_COLS = 3;
/** 위→아래 배치 칸 폭 (블록 + 좁은 이름 줄, 390px 화면에서 3칸이 80%로 들어간다) · 줄 높이 (블록 + 이름 두 줄 + 선 자리) · 작은 줄 높이 */
export const BLOCK_V_COL_W = 140;
export const BLOCK_V_ROW_H = 230;
export const BLOCK_V_SUB_H = 170;
/** 위→아래 배치에서 블록 아래 이름·보조 줄 높이 (선은 그 아래에서 나간다) */
export const BLOCK_V_TEXT_H = 50;

export interface Block {
  id: string;
  kind: 'agent' | 'merge';
  /** kind = agent */
  agent?: Pick<AgentState, 'id' | 'name' | 'source' | 'status'>;
  name: string;
  tone: Tone;
  /** 상태 단어 (블록 aria-label·보조 줄). 리더는 "일 나누는 중", 차례를 기다리는 작업은 "대기" */
  word: string;
  /** 보조 줄 앞부분: 맡은 작업 / 역할 (말줄임은 이 부분만, brief-13 f3) */
  task?: string;
  /** 보조 줄: "작업 · 상태 단어" (작업이 없으면 상태 단어) */
  sub: string;
  /** 보조 줄 툴팁: "도구 이름 · 작업 · 상태 단어" */
  tip: string;
  /** kind = agent: connector kind (badge at the bottom-right, brief-15 §3-2) */
  connKind?: ConnKind;
  lead: boolean;
  depth: number;
  row: number;
  /** 블록 왼쪽 위 (캔버스 좌표) */
  x: number;
  y: number;
}

export interface Wire {
  id: string;
  from: string;
  to: string;
  /** 출발 블록 상태 (선 색) */
  tone: Tone;
  /** 일이 오가는 중 (출발 블록이 작업·생각·대기) → 출발 블록 색 점선 + 흐름 */
  live: boolean;
  /** 출발 블록이 막혔다 → 빨강 실선 (brief-13 f3: 막힌 블록에서 나가는 선) */
  blocked: boolean;
  /** 막힌 블록으로 들어간다 → 화살촉만 빨강 */
  toErr: boolean;
  /** 리더 → 팀원 선에만: 지금 맡긴 작업 이름 (말줄임) */
  label?: string;
}

export interface BlockGoal {
  title: string;
  /** tasks really done (dev-90: dropped ones are in neither number) */
  done: number;
  total: number;
  /** dev2-55: the user stopped this goal (dropped its last open task) — views say "내가 멈췄어요", not "N/N 끝" */
  stopped?: true;
  /** dev-90 (qa-40 m3): dropped tasks, left out of done and total and said apart ("2/2 끝 · 1개 뺌") */
  dropped?: number;
}

export interface BlockGraph {
  blocks: Block[];
  wires: Wire[];
  goal?: BlockGoal;
  /** status 배치: 묶음 라벨 (빈 묶음은 없다) */
  sections?: StatusSection[];
  /** 블록 전체 크기 (캔버스 좌표, 맞춤용) */
  width: number;
  height: number;
}

const LIVE_TONES = new Set<Tone>(['work', 'think', 'wait']);
const OPEN_TASK = new Set<Task['status']>(['pending', 'queued', 'running']);

export const ellipsize = (s: string, max = WIRE_LABEL_MAX): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** 블록 보조 줄 작업 글자: 줄여도 이만큼(글자)은 남긴다 */
export const TASK_MIN_CHARS = 6;
/**
 * "작업 · 상태" 줄의 작업 부분을 폭(px)에 맞춰 직접 자른다 — CSS 말줄임은 글자 경계에서 멈춰
 * 상자 끝에 빈칸이 남고 " · 상태"가 떨어져 보인다. 잘린 글자 + "…"는 상자 폭이 내용과 같아 딱 붙는다.
 * 상태 단어가 먼저: 작업은 보통 min글자 + "…"까지만 줄이지만, 그래도 줄에 안 들어가면(qa-13 B2)
 * min보다 더 줄이고(1글자 + "…"), 그마저 안 되면 "…"만 남긴다 — 줄 밖으로 넘치는 일은 없다.
 */
export function fitTask(text: string, max: number, measure: (s: string) => number, min = TASK_MIN_CHARS): string {
  if (measure(text) <= max) return text;
  const chars = Array.from(text);
  const top = chars.length - 1;
  const cut = (n: number) => `${chars.slice(0, n).join('').trimEnd()}…`;
  const fits = (n: number) => measure(cut(n)) <= max;
  /** [lo, hi]에서 맞는 가장 긴 n (fits(lo)는 참) */
  const longest = (lo: number, hi: number) => {
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(mid)) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  if (top < 1) return '…';
  const floor = Math.min(min, top);
  if (fits(floor)) return cut(longest(floor, top));
  if (fits(1)) return cut(longest(1, Math.max(1, floor - 1)));
  return '…';
}

/** 블록 상태 단어: 기다림은 "내 답 기다림" (블록은 사람 중심) */
export function blockWord(status: AgentKind): string {
  return status === 'waiting-user' ? t('blk.waitMe') : STATUS_LABELS[status];
}

const BUSY = new Set<AgentKind>(['thinking', 'tool', 'writing']);
const RESTING = new Set<AgentKind>(['idle', 'online', 'done']);

/**
 * 보조 줄 상태 단어 (brief-13 f3): 일하는 리더 = "일 나누는 중", 쉬는 팀원에게 차례를 기다리는 작업이 있으면 "대기",
 * 그 밖에는 블록 상태 단어
 */
export function blockLineWord(status: AgentKind, opts: { lead?: boolean; queued?: boolean } = {}): string {
  if (opts.lead && BUSY.has(status)) return t('blk.leadWorking');
  if (opts.queued && RESTING.has(status)) return t('blk.queued');
  return blockWord(status);
}

export const WIRE_IDLE = 'rgb(255 255 255 / 16%)';

/**
 * 선 모양 (brief-13 수정 §1): 색은 출발 블록 상태를 따른다. 막힘 → 빨강 실선, 일하는 중(작업·생각·대기) → 출발 블록 색 점선(흐름),
 * 쉼·끝 → 회색 실선. 막힌 블록으로 들어가는 선은 화살촉만 빨강
 */
export function wireStyle(w: Pick<Wire, 'tone' | 'live' | 'blocked' | 'toErr'>): { color: string; dashed: boolean; arrow: string } {
  const base = w.blocked ? { color: 'var(--st-err)', dashed: false } : w.live ? { color: `var(--st-${w.tone})`, dashed: true } : { color: WIRE_IDLE, dashed: false };
  return { ...base, arrow: w.toErr ? 'var(--st-err)' : base.color };
}

/** 블록 안 픽셀 별 (11×10칸, f3): 줄마다 칠한 칸 구간 [시작, 끝] */
export const BLOCK_STAR_ROWS: readonly (readonly (readonly [number, number])[])[] = [
  [[5, 5]],
  [[4, 6]],
  [[4, 6]],
  [[0, 10]],
  [[1, 9]],
  [[2, 8]],
  [[2, 8]],
  [[1, 4], [6, 9]],
  [[1, 3], [7, 9]],
  [[0, 1], [9, 10]],
];
/** 별 가운데 하이라이트 눈 2개 (칸 좌표) */
export const BLOCK_STAR_EYES: readonly (readonly [number, number])[] = [
  [4, 4],
  [6, 4],
];

/** 작업이 끝난 것으로 보나 (진행률) */
const finished = (task: Task) => task.status === 'done' || task.status === 'skipped';

/** dev2-54/55: a goal the user stopped (dropped its last open task) — every task finished and one carries the server's stop reason */
export const stoppedByUser = (work: readonly Task[]): boolean => work.length > 0 && work.every(finished) && work.some((x) => x.reasonMsg?.code === 'task.goalStopped');

/**
 * a goal's count: tasks really done out of the ones not dropped. dev-90 (qa-40 m3): a dropped task is neither done nor left
 * to do, so it leaves both numbers and is counted apart (the worker rings agree)
 */
export const goalCount = (list: readonly Task[]): Pick<BlockGoal, 'done' | 'total' | 'stopped' | 'dropped'> => {
  const kept = list.filter((x) => x.status !== 'skipped');
  const dropped = list.length - kept.length;
  return { done: kept.filter((x) => x.status === 'done').length, total: kept.length, ...(dropped ? { dropped } : {}), ...(stoppedByUser(list) ? { stopped: true as const } : {}) };
};

/** " · 1개 뺌" after a count when the goal has dropped tasks (dev-90) */
export const droppedNote = (dropped: number | undefined): string => (dropped ? `\u00a0· ${t('goal.dropped', { n: dropped })}` : '');

/**
 * a goal count as the views show it: `count` plus " · 1개 뺌". dev-94 (qa-42 N3): with every task dropped there is nothing to
 * count ("0개 중 0개 끝냈어요 · 1개 뺌"), so it says "작업을 모두 뺐어요" (after "내가 멈췄어요" when the goal stopped)
 */
export function goalCountText(g: { total: number; dropped?: number | undefined; stopped?: true | undefined }, count: string): string {
  if (g.total === 0 && g.dropped) return g.stopped ? `${t('goal.stopped')}\u00a0· ${t('goal.allDropped')}` : t('goal.allDropped');
  return count + droppedNote(g.dropped);
}

/** 목표 칩: 가장 최근 작업의 목표(없으면 제목) · 끝난 수 / 전체. 리뷰 작업은 세지 않는다 */
/**
 * qa-26 M1: the lead's plan gives every task its own `goal` (the task objective); the user's goal is `goalBatch` (id = the plan
 * task). The current goal = the batch of the newest task that has one; its work = that batch minus plan/replan and review tasks
 */
export function currentBatch(tasks: readonly Task[]): { id: string; goal: string; all: Task[]; work: Task[] } | undefined {
  const withBatch = tasks.filter((x) => x.goalBatch);
  if (!withBatch.length) return undefined;
  const newest = withBatch.reduce((a, b) => ((b.createdAt ?? 0) >= (a.createdAt ?? 0) ? b : a));
  const batch = newest.goalBatch!;
  const all = tasks.filter((x) => x.goalBatch?.id === batch.id || x.id === batch.id);
  // display title (qa-28 N1): the server's, or the first line for older tasks — never the criteria a chat goal carries
  return { id: batch.id, goal: batch.title ?? goalTitle(batch.goal), all, work: all.filter((x) => !x.reviewOf && !x.kind) };
}

export function blockGoal(tasks: readonly Task[]): BlockGoal | undefined {
  const w = goalWork(tasks);
  return w && { title: w.title, ...goalCount(w.list) };
}

/**
 * the current goal and its tasks (review tasks left out): a lead-planned goal is its goalBatch work, else the newest goal
 * sentence's tasks, else the newest task and the tasks linked to it. dev-90 (qa-40 M1): the worker rings count only these
 */
export function goalWork(tasks: readonly Task[]): { title: string; list: Task[] } | undefined {
  const main = tasks.filter((x) => !x.reviewOf);
  if (main.length === 0) return undefined;
  const batch = currentBatch(main);
  if (batch) return { title: batch.goal, list: batch.work.length ? batch.work : batch.all };
  const newest = (list: readonly Task[]) => list.reduce((a, b) => ((b.createdAt ?? 0) >= (a.createdAt ?? 0) ? b : a));
  // 목표 문장이 있는 가장 최근 작업 (나눠진 작업들은 같은 목표를 단다), 없으면 가장 최근 작업 제목
  const withGoal = main.filter((x) => x.goal);
  const latest = newest(withGoal.length ? withGoal : main);
  // 진행은 그 목표의 작업만 센다 (qa-11 P2-C): 같은 목표 문장, 목표가 없으면 의존으로 이어진 작업 묶음
  const mine = latest.goal ? main.filter((x) => x.goal === latest.goal) : linked(main, latest.id);
  return { title: latest.goal ?? latest.title, list: mine };
}

/** id에서 의존(앞뒤 모두)으로 닿는 작업들 */
function linked(tasks: readonly Task[], id: string): Task[] {
  const seen = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const x of tasks) {
      if (seen.has(x.id)) {
        for (const d of x.deps) if (!seen.has(d) && tasks.some((y) => y.id === d)) seen.add(d), (grew = true);
      } else if (x.deps.some((d) => seen.has(d))) seen.add(x.id), (grew = true);
    }
  }
  return tasks.filter((x) => seen.has(x.id));
}

export interface BlockInput {
  /** 이 오피스 에이전트 (offline은 그리지 않는다) */
  agents: Record<string, AgentState>;
  /** 이 오피스 하네스 작업 */
  tasks: readonly Task[];
  mainId: string | undefined;
  /** 승인 대기 게이트 수 (> 0이면 합치기 블록) */
  gatesPending: number;
  /** dev2-60: task ids in pending merge-main gates. Only their owners get a wire to the merge step (unknown: done work merged into the integration branch) */
  mergeTaskIds?: readonly string[] | undefined;
  /** 블록 순서 (오피스 자리와 같은 순서) */
  firstSeen?: readonly string[];
  /** 위→아래 배치 (좁은 화면). 기본은 왼쪽→오른쪽 */
  vertical?: boolean;
  /**
   * 하네스 없는 오피스 (dev3-34): 리더 위 + 상태별 줄. availW = 쓸 수 있는 폭 (그림 px, 배율 1), narrow = ≤700.
   * 보조 줄은 최근 활동(없으면 맡은 작업·역할) · 상태 단어, 선은 실제 작업 관계가 있을 때만 (아래로 가는 선)
   */
  status?: { availW: number; narrow: boolean };
}

/** dev2-60: the tasks in pending merge-main gates (undefined while the gate list isn't loaded) */
export function pendingMergeTaskIds(gates: readonly Gate[] | undefined): string[] | undefined {
  return gates ? gates.filter((g) => g.kind === 'merge-main' && g.status === 'pending').flatMap((g) => g.taskIds) : undefined;
}

export function buildBlocks(input: BlockInput): BlockGraph {
  const order = new Map((input.firstSeen ?? []).map((id, i) => [id, i]));
  const live = Object.values(input.agents)
    .filter((a) => a.status !== 'offline')
    .sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9) || a.name.localeCompare(b.name));
  const ids = new Set(live.map((a) => a.id));
  const lead = input.mainId && ids.has(input.mainId) ? input.mainId : undefined;
  const owner = (task: Task | undefined) => (task?.assignee && ids.has(task.assignee) ? task.assignee : undefined);
  const byId = new Map(input.tasks.map((x) => [x.id, x]));

  // 선: (출발, 도착) 한 쌍에 하나. 리더 → 담당은 열린 작업 이름을 단다 (실행 중이 먼저)
  const pairs = new Map<string, { from: string; to: string; label?: string; rank: number }>();
  const add = (from: string, to: string, label?: string, rank = 0) => {
    if (from === to) return;
    const key = `${from}->${to}`;
    const have = pairs.get(key);
    if (!have || rank > have.rank) pairs.set(key, { from, to, ...(label ? { label } : {}), rank });
  };
  for (const task of input.tasks) {
    const to = owner(task);
    if (!to) continue;
    // 앞 작업을 다른 팀원이 맡았으면 그 팀원이 넘겨준다 (리더 선은 리더가 바로 맡긴 작업에만)
    const handedBy = task.deps.map((d) => owner(byId.get(d))).filter((f): f is string => !!f && f !== lead && f !== to);
    for (const from of handedBy) add(from, to);
    if (lead && to !== lead && handedBy.length === 0 && (OPEN_TASK.has(task.status) || task.deps.length > 0)) add(lead, to, OPEN_TASK.has(task.status) ? task.title : undefined, task.status === 'running' ? 2 : OPEN_TASK.has(task.status) ? 1 : 0);
  }

  // 깊이: 리더 = 0, 선을 따라 가장 긴 경로 (순환은 닫는 선을 무시). 선이 없는 팀원은 리더 옆 열
  const out = new Map<string, string[]>();
  for (const p of pairs.values()) out.set(p.from, [...(out.get(p.from) ?? []), p.to]);
  const incoming = new Map<string, string[]>();
  for (const p of pairs.values()) incoming.set(p.to, [...(incoming.get(p.to) ?? []), p.from]);
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const visit = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (id === lead) return 0;
    if (visiting.has(id)) return -1;
    visiting.add(id);
    const froms = incoming.get(id) ?? [];
    let d = froms.length ? 0 : lead ? 1 : 0;
    for (const f of froms) d = Math.max(d, visit(f) + 1);
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  if (lead) depth.set(lead, 0);
  for (const a of live) visit(a.id);

  // 합치기 블록: 나가는 선이 없는 담당(작업이 있는 팀원)에서 들어온다. 없으면 리더에서
  const gate = input.gatesPending > 0;
  if (gate) {
    // dev2-60: only a worker whose work really waits for the merge approval (not every worker that ever had a task)
    const pending = input.mergeTaskIds ? new Set(input.mergeTaskIds) : undefined;
    const waiting = input.tasks.filter((x) => (pending ? pending.has(x.id) : x.status === 'done' && !!x.mergedAs));
    const owners = new Set(waiting.map(owner).filter((x): x is string => !!x && x !== lead));
    const sinks = [...owners].filter((id) => !(out.get(id)?.length));
    const froms = sinks.length ? sinks : owners.size ? [...owners] : lead ? [lead] : [];
    for (const f of froms) add(f, MERGE_ID);
  }

  const maxDepth = Math.max(0, ...depth.values());
  const toneOfId = new Map<string, Tone>(live.map((a) => [a.id, toneOf(a.status)]));
  const blocks: Block[] = live.map((a) => {
    const tone = toneOf(a.status);
    const mine = input.tasks.filter((x) => x.assignee === a.id && OPEN_TASK.has(x.status)).sort((x, y) => Number(y.status === 'running') - Number(x.status === 'running'))[0];
    // 한 줄로 접고 앞뒤 빈칸을 없앤다 — 말줄임 앞에 빈칸이 남지 않게
    const assigned = mine?.title ?? harnessTaskTitle(a.meta?.harnessTask) ?? (typeof a.meta?.role === 'string' ? a.meta.role : undefined);
    // 하네스 없는 오피스: 리더도 팀원도 최근 활동 (예: "Bash: …"), 상태 단어는 그대로 (일 나누기·차례 대기는 하네스 말)
    const word = input.status ? blockWord(a.status) : blockLineWord(a.status, { lead: a.id === lead, queued: !!mine && mine.status !== 'running' });
    const said = (input.status ? (detailText(a.detail) ?? assigned) : a.id === lead ? t('ez.roleLead') : assigned)?.replace(/\s+/g, ' ').trim() || undefined;
    // 활동 글자가 상태 단어와 같으면(예: "생각 중 · 생각 중") 한 번만
    const doing = said && said.toLowerCase() !== word.toLowerCase() ? said : undefined;
    // brief-30 §7: English status word first, then the detail ("waiting · Orders migration")
    const sub = doing ? `${word} · ${doing}` : word;
    return {
      id: a.id,
      kind: 'agent',
      agent: { id: a.id, name: a.name, source: a.source, status: a.status },
      name: a.name,
      tone,
      word,
      ...(doing ? { task: doing } : {}),
      sub,
      tip: `${sourceName(a.source)} · ${sub}`,
      connKind: agentKind(a),
      lead: a.id === lead,
      depth: depth.get(a.id) ?? 0,
      row: 0,
      x: 0,
      y: 0,
    };
  });
  if (input.status) return statusGraph(input, blocks, pairs, toneOfId, lead);
  if (gate) {
    blocks.push({
      id: MERGE_ID,
      kind: 'merge',
      name: t('blk.merge'),
      tone: 'wait',
      word: t('blk.mergeWord', { n: input.gatesPending }),
      sub: t('blk.mergeWord', { n: input.gatesPending }),
      tip: t('blk.mergeWord', { n: input.gatesPending }),
      lead: false,
      depth: maxDepth + 1,
      row: 0,
      x: 0,
      y: 0,
    });
    toneOfId.set(MERGE_ID, 'wait');
  }

  // 열 안 줄 번호 → 좌표. 한 열이 BLOCK_MAX_ROWS를 넘으면 옆으로 작은 열을 더 만든다 (30명이 넘어도 한 화면에 들어오게).
  // 열마다 세로 가운데 맞춤, 뒤 열은 앞 열이 넓어진 만큼 오른쪽으로
  const rows = new Map<number, number>();
  for (const b of blocks) {
    b.row = rows.get(b.depth) ?? 0;
    rows.set(b.depth, b.row + 1);
  }
  const lastDepth = Math.max(0, ...blocks.map((b) => b.depth));
  let width = 0;
  let height = 0;
  if (input.vertical) {
    // 깊이별 줄(위→아래). 한 줄이 BLOCK_V_MAX_COLS를 넘으면 아래에 작은 줄을 더 만든다. 줄마다 가로 가운데 맞춤
    const widest = Math.min(BLOCK_V_MAX_COLS, Math.max(1, ...rows.values()));
    const rowY: number[] = [];
    let y = 0;
    for (let d = 0; d <= lastDepth; d++) {
      rowY[d] = y;
      const subs = Math.max(1, Math.ceil((rows.get(d) ?? 0) / BLOCK_V_MAX_COLS));
      y += (subs - 1) * BLOCK_V_SUB_H + BLOCK_V_ROW_H;
    }
    for (const b of blocks) {
      const n = rows.get(b.depth) ?? 1;
      const sub = Math.floor(b.row / BLOCK_V_MAX_COLS);
      const inRow = Math.min(BLOCK_V_MAX_COLS, n - sub * BLOCK_V_MAX_COLS);
      const c = b.row % BLOCK_V_MAX_COLS;
      // 아래 작은 줄은 반 칸 비켜 칸 사이에 둔다 (위 줄에서 곧게 내려가는 선이 블록을 지나지 않게). 꽉 찬 줄은 그대로
      const half = sub > 0 && inRow < widest;
      b.x = half ? c * BLOCK_V_COL_W + BLOCK_V_COL_W / 2 : c * BLOCK_V_COL_W + ((widest - inRow) * BLOCK_V_COL_W) / 2;
      b.y = rowY[b.depth]! + sub * BLOCK_V_SUB_H;
    }
    width = blocks.length ? (widest - 1) * BLOCK_V_COL_W + BLOCK_SIZE : 0;
    height = blocks.length ? Math.max(0, ...blocks.map((b) => b.y)) + BLOCK_SIZE : 0;
  } else {
    const tallest = Math.min(BLOCK_MAX_ROWS, Math.max(1, ...rows.values()));
    const colX: number[] = [];
    let x = 0;
    for (let d = 0; d <= lastDepth; d++) {
      colX[d] = x;
      const subs = Math.max(1, Math.ceil((rows.get(d) ?? 0) / BLOCK_MAX_ROWS));
      x += (subs - 1) * BLOCK_SUB_W + BLOCK_COL_W;
    }
    for (const b of blocks) {
      const n = rows.get(b.depth) ?? 1;
      const sub = Math.floor(b.row / BLOCK_MAX_ROWS);
      const inCol = Math.min(BLOCK_MAX_ROWS, n - sub * BLOCK_MAX_ROWS);
      const r = b.row % BLOCK_MAX_ROWS;
      b.x = colX[b.depth]! + sub * BLOCK_SUB_W;
      b.y = r * BLOCK_ROW_H + ((tallest - inCol) * BLOCK_ROW_H) / 2;
    }
    width = blocks.length ? Math.max(0, ...blocks.map((b) => b.x)) + BLOCK_SIZE : 0;
    height = blocks.length ? (tallest - 1) * BLOCK_ROW_H + BLOCK_SIZE : 0;
  }

  const wires = toWires([...pairs.values()], toneOfId, lead);

  const goal = blockGoal(input.tasks);
  return {
    blocks,
    wires,
    ...(goal ? { goal } : {}),
    width,
    height,
  };
}

type Pair = { from: string; to: string; label?: string };

function toWires(pairs: readonly Pair[], toneOfId: ReadonlyMap<string, Tone>, lead: string | undefined): Wire[] {
  return pairs.map((p) => {
    const tone = toneOfId.get(p.from) ?? 'rest';
    const wire: Wire = { id: `${p.from}->${p.to}`, from: p.from, to: p.to, tone, live: LIVE_TONES.has(tone), blocked: tone === 'err', toErr: toneOfId.get(p.to) === 'err' };
    if (p.label && p.from === lead) wire.label = ellipsize(p.label);
    return wire;
  });
}

/** 하네스 없는 오피스 그래프: 상태별 줄 배치 + 실제 관계 선만 (위 줄 → 아래 줄; 같은 줄·위로 가는 선은 위→아래 경로로 못 그려 뺀다) */
function statusGraph(input: BlockInput, blocks: Block[], pairs: ReadonlyMap<string, Pair>, toneOfId: ReadonlyMap<string, Tone>, lead: string | undefined): BlockGraph {
  const { availW, narrow } = input.status!;
  const placed = layoutByStatus(blocks, statusCols(availW, narrow), narrow);
  const at = new Map(placed.blocks.map((b) => [b.id, b]));
  const down = [...pairs.values()].filter((p) => {
    const a = at.get(p.from);
    const b = at.get(p.to);
    return !!a && !!b && b.y > a.y;
  });
  const goal = blockGoal(input.tasks);
  return { blocks: placed.blocks, wires: toWires(down, toneOfId, lead), sections: placed.sections, ...(goal ? { goal } : {}), width: placed.width, height: placed.height };
}

/**
 * 선 경로: 출발 블록 오른쪽 연결점 → 도착 블록 왼쪽 연결점, 3차 베지어 (좌→우).
 * vertical이면 출발 블록 이름 줄 아래 → 도착 블록 위 (위→아래), 끝 = 아래를 향한 화살표 자리
 */
export function wirePath(from: Pick<Block, 'x' | 'y'>, to: Pick<Block, 'x' | 'y'>, vertical = false): { d: string; start: { x: number; y: number }; mid: { x: number; y: number }; end: { x: number; y: number } } {
  if (vertical) {
    const x1 = from.x + BLOCK_SIZE / 2;
    const y1 = from.y + BLOCK_SIZE + BLOCK_V_TEXT_H;
    const x2 = to.x + BLOCK_SIZE / 2;
    const y2 = to.y - 8;
    const dy = Math.max(40, (y2 - y1) / 2);
    // 긴 선(작은 줄을 건너는 선)은 곧게 내려가다 도착 블록 100px 위에서만 휜다 — 칸 사이 작은 줄 블록·글자를 지나지 않게
    const long = y2 - y1 > BLOCK_V_ROW_H;
    return {
      d: long ? `M${x1} ${y1} V ${y2 - 100} C ${x1} ${y2 - 50}, ${x2} ${y2 - 50}, ${x2} ${y2}` : `M${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`,
      start: { x: x1, y: y1 },
      // 글자는 도착 블록 바로 위 (같은 줄에서 나란한 선들의 글자가 겹치지 않게)
      mid: { x: x2, y: y2 - 22 },
      end: { x: x2, y: y2 },
    };
  }
  const x1 = from.x + BLOCK_SIZE + 6;
  const y1 = from.y + BLOCK_SIZE / 2;
  const x2 = to.x - 8;
  const y2 = to.y + BLOCK_SIZE / 2;
  const dx = Math.max(40, Math.abs(x2 - x1) / 2);
  return {
    d: `M${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
    start: { x: x1, y: y1 },
    mid: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 },
    end: { x: x2, y: y2 },
  };
}

// ─── 하네스 없는 오피스 (dev3-34): 같은 블록, 리더 위 + 상태별 줄 ───

export type StatusGroupKey = 'attention' | 'working' | 'resting';

/** 상태 묶음 순서: 확인 필요(대기·막힘·오류) → 일하는 중 → 쉬는 중 */
export const STATUS_GROUPS: readonly { key: StatusGroupKey; tone: Tone; tones: readonly Tone[] }[] = [
  { key: 'attention', tone: 'wait', tones: ['wait', 'err'] },
  { key: 'working', tone: 'work', tones: ['work', 'think'] },
  { key: 'resting', tone: 'rest', tones: ['rest', 'done'] },
];

export const statusGroupOf = (tone: Tone): StatusGroupKey => STATUS_GROUPS.find((g) => g.tones.includes(tone))?.key ?? 'resting';

/**
 * 상태별 배치 치수. 칸 폭 = 블록 + 이름 줄 (넓은 화면 170px 이름, 좁은 화면 128px — .slim),
 * 줄 높이 = 블록 + 이름·보조 두 줄 + 여백. 묶음 라벨은 줄 위 작은 글자 한 줄.
 */
export const STATUS = {
  colW: 190,
  colWNarrow: 140,
  /** 넓은 화면 한 줄 최대 칸 수 · 좁은 화면 */
  maxCols: 8,
  maxColsNarrow: 3,
  rowH: 156,
  labelH: 30,
  /** 묶음 사이 (앞 묶음 마지막 줄 글자 아래 ~ 다음 라벨) */
  sectionGap: 10,
  /** 리더 블록 아래 ~ 첫 라벨 (리더 이름 줄 + 선 자리) */
  leadGap: 64,
  /** 이름 줄이 블록 밖으로 나가는 폭 (넓게 170 − 96 / 2, 좁게 128 − 96 / 2) — 그림 왼쪽 여백 */
  textOut: 37,
  textOutNarrow: 16,
  /** 라벨이 들어갈 최소 폭 */
  minW: 300,
} as const;

export interface StatusSection {
  key: StatusGroupKey;
  tone: Tone;
  count: number;
  /** 라벨 왼쪽 위 · 폭 (그림 좌표) */
  x: number;
  y: number;
  w: number;
}

/** 칸 수: 쓸 수 있는 폭(그림 px, 배율 1)에 맞게, 1 ~ 최대 */
export function statusCols(availW: number, narrow: boolean): number {
  const colW = narrow ? STATUS.colWNarrow : STATUS.colW;
  const out = 2 * (narrow ? STATUS.textOutNarrow : STATUS.textOut);
  const fit = Math.floor((Math.max(0, availW) - out - BLOCK_SIZE) / colW) + 1;
  return Math.max(1, Math.min(narrow ? STATUS.maxColsNarrow : STATUS.maxCols, fit));
}

/**
 * 블록을 상태별 줄로 놓는다 (제자리 수정): 리더는 맨 위 가운데, 그 아래 빈 묶음은 빼고 확인 필요 → 일하는 중 → 쉬는 중.
 * 묶음마다 cols칸씩 줄을 채우고 줄은 가운데 맞춤. 블록 배열 순서도 화면 순서(키보드 Tab 순서)로 바꾼다.
 */
function layoutByStatus(blocks: Block[], cols: number, narrow: boolean): { blocks: Block[]; sections: StatusSection[]; width: number; height: number } {
  const colW = narrow ? STATUS.colWNarrow : STATUS.colW;
  const pad = narrow ? STATUS.textOutNarrow : STATUS.textOut;
  const lead = blocks.find((b) => b.lead);
  const groups = STATUS_GROUPS.map((g) => ({ ...g, list: blocks.filter((b) => !b.lead && statusGroupOf(b.tone) === g.key) })).filter((g) => g.list.length > 0);
  const used = Math.max(1, ...groups.map((g) => Math.min(cols, g.list.length)));
  // 라벨 자리(minW)는 남기되 쓸 수 있는 칸 폭보다 넓히지 않는다
  const inner = Math.max((used - 1) * colW + BLOCK_SIZE, Math.min(STATUS.minW - pad * 2, (cols - 1) * colW + BLOCK_SIZE));
  const ordered: Block[] = [];
  const sections: StatusSection[] = [];
  let y = 0;
  if (lead) {
    lead.x = pad + (inner - BLOCK_SIZE) / 2;
    lead.y = 0;
    ordered.push(lead);
    y = BLOCK_SIZE + STATUS.leadGap;
  }
  for (const g of groups) {
    sections.push({ key: g.key, tone: g.tone, count: g.list.length, x: pad, y, w: inner });
    y += STATUS.labelH;
    g.list.forEach((b, i) => {
      const r = Math.floor(i / cols);
      const inRow = Math.min(cols, g.list.length - r * cols);
      b.row = r;
      b.x = pad + (inner - ((inRow - 1) * colW + BLOCK_SIZE)) / 2 + (i % cols) * colW;
      b.y = y + r * STATUS.rowH;
      ordered.push(b);
    });
    y += Math.ceil(g.list.length / cols) * STATUS.rowH + STATUS.sectionGap;
  }
  const height = groups.length ? y - STATUS.sectionGap - (STATUS.rowH - BLOCK_SIZE) : lead ? BLOCK_SIZE : 0;
  return { blocks: ordered, sections, width: ordered.length ? inner + pad * 2 : 0, height };
}
