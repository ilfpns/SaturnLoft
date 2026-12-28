import type { AgentKind, AgentState, Task } from '@oma/shared';
import { toneOf, type Tone } from '../components/ui.tsx';
import { STATUS_LABELS } from '../office/palette.ts';
import { harnessTaskTitle } from '../meta.ts';
import { t } from '../i18n/index.ts';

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

export interface Block {
  id: string;
  kind: 'agent' | 'merge';
  /** kind = agent */
  agent?: Pick<AgentState, 'id' | 'name' | 'source' | 'status'>;
  name: string;
  tone: Tone;
  /** 상태 단어 (블록 aria-label·보조 줄) */
  word: string;
  /** 보조 줄: "역할/작업 · 상태 단어" */
  sub: string;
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
  /** 출발 블록 상태 */
  tone: Tone;
  /** 일이 오가는 중 (출발 블록이 작업·생각·대기) → 점선 + 흐름 */
  live: boolean;
  /** 막힌 블록으로 이어진다 → 빨강 실선 */
  blocked: boolean;
  /** 리더 → 팀원 선에만: 지금 맡긴 작업 이름 (말줄임) */
  label?: string;
}

export interface BlockGoal {
  title: string;
  done: number;
  total: number;
}

export interface BlockGraph {
  blocks: Block[];
  wires: Wire[];
  goal?: BlockGoal;
  /** 블록 전체 크기 (캔버스 좌표, 맞춤용) */
  width: number;
  height: number;
}

const LIVE_TONES = new Set<Tone>(['work', 'think', 'wait']);
const OPEN_TASK = new Set<Task['status']>(['pending', 'queued', 'running']);

export const ellipsize = (s: string, max = WIRE_LABEL_MAX): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** 블록 상태 단어: 기다림은 "내 답 기다림" (블록은 사람 중심) */
export function blockWord(status: AgentKind): string {
  return status === 'waiting-user' ? t('blk.waitMe') : STATUS_LABELS[status];
}

/** 작업이 끝난 것으로 보나 (진행률) */
const finished = (task: Task) => task.status === 'done' || task.status === 'skipped';

/** 목표 칩: 가장 최근 작업의 목표(없으면 제목) · 끝난 수 / 전체. 리뷰 작업은 세지 않는다 */
export function blockGoal(tasks: readonly Task[]): BlockGoal | undefined {
  const main = tasks.filter((x) => !x.reviewOf);
  if (main.length === 0) return undefined;
  const newest = (list: readonly Task[]) => list.reduce((a, b) => ((b.createdAt ?? 0) >= (a.createdAt ?? 0) ? b : a));
  // 목표 문장이 있는 가장 최근 작업 (나눠진 작업들은 같은 목표를 단다), 없으면 가장 최근 작업 제목
  const withGoal = main.filter((x) => x.goal);
  const latest = newest(withGoal.length ? withGoal : main);
  return { title: latest.goal ?? latest.title, done: main.filter(finished).length, total: main.length };
}

export interface BlockInput {
  /** 이 오피스 에이전트 (offline은 그리지 않는다) */
  agents: Record<string, AgentState>;
  /** 이 오피스 하네스 작업 */
  tasks: readonly Task[];
  mainId: string | undefined;
  /** 승인 대기 게이트 수 (> 0이면 합치기 블록) */
  gatesPending: number;
  /** 블록 순서 (오피스 자리와 같은 순서) */
  firstSeen?: readonly string[];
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
    const handedBy = task.deps.map((d) => owner(byId.get(d))).filter((f): f is string => !!f && f !== lead);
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
    const owners = new Set(input.tasks.map(owner).filter((x): x is string => !!x && x !== lead));
    const sinks = [...owners].filter((id) => !(out.get(id)?.length));
    const froms = sinks.length ? sinks : lead ? [lead] : [];
    for (const f of froms) add(f, MERGE_ID);
  }

  const maxDepth = Math.max(0, ...depth.values());
  const toneOfId = new Map<string, Tone>(live.map((a) => [a.id, toneOf(a.status)]));
  const blocks: Block[] = live.map((a) => {
    const tone = toneOf(a.status);
    const word = blockWord(a.status);
    const mine = input.tasks.filter((x) => x.assignee === a.id && OPEN_TASK.has(x.status)).sort((x, y) => Number(y.status === 'running') - Number(x.status === 'running'))[0];
    const doing = a.id === lead ? t('ez.roleLead') : (mine?.title ?? harnessTaskTitle(a.meta?.harnessTask) ?? (typeof a.meta?.role === 'string' ? a.meta.role : undefined));
    return {
      id: a.id,
      kind: 'agent',
      agent: { id: a.id, name: a.name, source: a.source, status: a.status },
      name: a.name,
      tone,
      word,
      sub: doing ? `${ellipsize(doing, 22)} · ${word}` : word,
      lead: a.id === lead,
      depth: depth.get(a.id) ?? 0,
      row: 0,
      x: 0,
      y: 0,
    };
  });
  if (gate) {
    blocks.push({
      id: MERGE_ID,
      kind: 'merge',
      name: t('blk.merge'),
      tone: 'wait',
      word: t('blk.mergeWord', { n: input.gatesPending }),
      sub: t('blk.mergeWord', { n: input.gatesPending }),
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
  const tallest = Math.min(BLOCK_MAX_ROWS, Math.max(1, ...rows.values()));
  const lastDepth = Math.max(0, ...blocks.map((b) => b.depth));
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
  const right = Math.max(0, ...blocks.map((b) => b.x));

  const wires: Wire[] = [...pairs.values()].map((p) => {
    const tone = toneOfId.get(p.from) ?? 'rest';
    const wire: Wire = { id: `${p.from}->${p.to}`, from: p.from, to: p.to, tone, live: LIVE_TONES.has(tone), blocked: toneOfId.get(p.to) === 'err' };
    if (p.label && p.from === lead) wire.label = ellipsize(p.label);
    return wire;
  });

  const goal = blockGoal(input.tasks);
  return {
    blocks,
    wires,
    ...(goal ? { goal } : {}),
    width: blocks.length ? right + BLOCK_SIZE : 0,
    height: blocks.length ? (tallest - 1) * BLOCK_ROW_H + BLOCK_SIZE : 0,
  };
}

/** 선 경로: 출발 블록 오른쪽 연결점 → 도착 블록 왼쪽 연결점, 3차 베지어 (좌→우) */
export function wirePath(from: Pick<Block, 'x' | 'y'>, to: Pick<Block, 'x' | 'y'>): { d: string; mid: { x: number; y: number }; end: { x: number; y: number } } {
  const x1 = from.x + BLOCK_SIZE + 6;
  const y1 = from.y + BLOCK_SIZE / 2;
  const x2 = to.x - 8;
  const y2 = to.y + BLOCK_SIZE / 2;
  const dx = Math.max(40, Math.abs(x2 - x1) / 2);
  return {
    d: `M${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
    mid: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 },
    end: { x: x2, y: y2 },
  };
}

// ─── 하네스 없는 오피스 (brief-13 §3-5): 메인 + 상태별 묶음 3개 ───

export type TreeGroupKey = 'attention' | 'working' | 'resting';

export interface TreeGroup {
  key: TreeGroupKey;
  tone: Tone;
  agents: AgentState[];
}

/** 메인을 뺀 에이전트를 확인 필요(대기·막힘) · 일하는 중 · 쉬는 중으로 나눈다 (빈 묶음도 둔다) */
export function treeGroups(agents: Record<string, AgentState>, mainId: string | undefined): TreeGroup[] {
  const live = Object.values(agents).filter((a) => a.status !== 'offline' && a.id !== mainId);
  const pick = (tones: Tone[]) => live.filter((a) => tones.includes(toneOf(a.status))).sort((a, b) => b.lastTs - a.lastTs);
  return [
    { key: 'attention', tone: 'wait', agents: pick(['wait', 'err']) },
    { key: 'working', tone: 'work', agents: pick(['work', 'think']) },
    { key: 'resting', tone: 'rest', agents: pick(['rest', 'done']) },
  ];
}
