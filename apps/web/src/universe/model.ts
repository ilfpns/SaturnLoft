import { dayKey, type AgentState, type Task, type TaskPhase } from '@oma/shared';
import { masterSel, type OfficeSummary } from '../offices.ts';
import { hashString } from '../office/palette.ts';
import { toneOf, type Tone } from '../components/ui.tsx';
import { buildBlocks, blockGoal, droppedNote, goalWork, MERGE_ID, type BlockGoal } from '../views/blockModel.ts';
import { detailText, t } from '../i18n/index.ts';
import { durationKo } from '../time.ts';
import { agentsEn, chipOf, chipSr, chipSrCount, chipWord, type ChipKey } from './chips.ts';

/**
 * Universe view (brief-25, pure): one zoomable picture for Lobby + Office + Block.
 * galaxy = one small star system per office · system = one office (lead = sun, agents = planets) ·
 * close-up = one planet (work ring, file trail, subtask moons).
 * Coordinates here are logical px (1 logical = 2 CSS px, the pixel buffer); the renderer scales and projects them.
 */

/** Zoom levels: 0 galaxy · 1 system · 2 close-up */
export type Level = 0 | 1 | 2;

/** Status glyph shown in the tag's glyph cell (status is colour + glyph + word, never colour alone) */
export const GLYPH: Record<Tone, string> = { work: '▶', think: '…', wait: '?', err: '!', rest: 'z', done: '✓' };

/** Status colours (same as --st-*) */
export const TONE_HEX: Record<Tone, string> = { work: '#6fcf6a', think: '#5b8cff', wait: '#f2c14e', err: '#e0533f', rest: '#8a91a8', done: '#9cb89f' };

/**
 * Planet colours: 8 desaturated palettes (dark → light, 4 tones), picked by agent id hash.
 * Kept away from the status hues (no saturated green / yellow / red) — status lives in the ring and tag.
 * teal, violet, sand, rose, ice, slate, copper, moss
 */
export const PLANET_PALETTES: readonly (readonly [string, string, string, string])[] = [
  ['#13302a', '#1f5a4b', '#3f9a7e', '#9fe0c6'],
  ['#2b1f3a', '#4f3a6e', '#8a6cc0', '#d6c4ff'],
  ['#3a3020', '#6b5a3c', '#a89070', '#e8d8b8'],
  ['#3a1a26', '#6a3346', '#a86078', '#ecbccb'],
  ['#162a3a', '#2c4e68', '#5f8eb0', '#c4e0f2'],
  ['#1b1f2b', '#2f3546', '#5a6278', '#b8c0d4'],
  ['#33190f', '#5e3320', '#a0644a', '#eab79e'],
  ['#1d2a18', '#36482c', '#66805a', '#c0d2b0'],
];

/** Orbit speed by status (× the base speed). Waiting planets stop on their orbit */
export const SPEED: Record<Tone, number> = { work: 1, think: 0.6, wait: 0, err: 0.5, rest: 0.25, done: 0.25 };

/** More planets than this → dense mode (smaller planets, tags only for waiting / stuck / focus / hover) */
export const DENSE_AT = 30;
export const DENSE_SHRINK = 0.7;
/** Planet radius range (logical px) by today's tokens */
export const PLANET_R_MIN = 8;
export const PLANET_R_MAX = 11;
/** Close-up planet radius, work ring segments, max file dots and moons */
export const FOCUS_R = 28;
export const FOCUS_SEGMENTS = 10;
export const FOCUS_FILES = 5;
export const FOCUS_MOONS = 5;

/** status chip group of a tone (brief-27 §3-5) */
export const groupOf = (tone: Tone): 'work' | 'wait' | 'err' | 'rest' => (tone === 'work' || tone === 'think' ? 'work' : tone === 'wait' ? 'wait' : tone === 'err' ? 'err' : 'rest');

/** Tab order rank: needs you (waiting) → stuck → working → resting */
const RANK: Record<Tone, number> = { wait: 0, err: 1, work: 2, think: 2, rest: 3, done: 3 };

// ─── galaxy ─────────────────────────────────────────────

export interface GalaxyStar {
  id: string;
  name: string;
  /** position on the spiral (logical px from the galaxy centre, already squashed by the disc tilt) */
  x: number;
  y: number;
  total: number;
  working: number;
  waiting: number;
  errors: number;
  /** headline status: waiting beats stuck beats working beats resting */
  tone: Tone;
  /** 0..1 brightness from the working count */
  bright: number;
  /** tag second line ("? 2 waiting · 6 agents") */
  summary: string;
  label: string;
}

/** Galaxy disc: arm radius range and tilt (y squash) */
export const GALAXY = { rMin: 34, rMax: 146, tilt: 0.42, arms: 3, minGap: 30 } as const;

/** Spiral arm position for an office id (stable across reloads) */
export function galaxySpot(id: string): { x: number; y: number } {
  const h = hashString(id);
  const arm = h % GALAXY.arms;
  const r = GALAXY.rMin + ((h >>> 4) % 1000) / 1000 * (GALAXY.rMax - GALAXY.rMin);
  const a = r / 34 + arm * ((2 * Math.PI) / GALAXY.arms) + (((h >>> 14) % 100) / 100) * 0.5;
  return { x: Math.cos(a) * r, y: Math.sin(a) * r * GALAXY.tilt };
}

export function galaxyModel(offices: readonly OfficeSummary[]): GalaxyStar[] {
  const stars = offices.map((o): GalaxyStar => {
    const tone: Tone = o.waiting > 0 ? 'wait' : o.errors > 0 ? 'err' : o.working > 0 ? 'work' : 'rest';
    // brief-30 §7 correction: "<most urgent status> · N agents", English on every screen, no glyph (the tile shows the icon)
    const chip: ChipKey = o.waiting > 0 ? 'waiting' : o.errors > 0 ? 'failing' : o.working > 0 ? 'working' : 'sleeping';
    const n = o.waiting > 0 ? o.waiting : o.errors > 0 ? o.errors : o.working > 0 ? o.working : o.total;
    const summary = `${chipWord(chip)}\u00a0· ${agentsEn(o.total)}`;
    return { id: o.id, name: o.name, ...galaxySpot(o.id), total: o.total, working: o.working, waiting: o.waiting, errors: o.errors, tone, bright: Math.min(1, o.working / 4), summary, label: `${o.name}, ${chipSrCount(chip, n)}, ${t('u.gAgents', { n: o.total })}` };
  });
  // push apart offices that hashed too close (deterministic: same input → same picture)
  const sorted = [...stars].sort((a, b) => a.id.localeCompare(b.id));
  for (let it = 0; it < 40; it++) {
    let moved = false;
    for (let i = 0; i < sorted.length; i++)
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i]!;
        const b = sorted[j]!;
        const dx = b.x - a.x;
        const dy = (b.y - a.y) / GALAXY.tilt;
        const d = Math.hypot(dx, dy);
        if (d >= GALAXY.minGap) continue;
        const ux = d > 0.01 ? dx / d : 1;
        const uy = d > 0.01 ? dy / d : 0;
        const push = (GALAXY.minGap - d) / 2 + 0.5;
        a.x -= ux * push;
        a.y -= uy * push * GALAXY.tilt;
        b.x += ux * push;
        b.y += uy * push * GALAXY.tilt;
        moved = true;
      }
    if (!moved) break;
  }
  return stars;
}

// ─── system ─────────────────────────────────────────────

export interface OrbitDef {
  key: string;
  label: string;
  /** radius (logical px, before fitting) */
  r: number;
  /** outermost harness orbit = merge gate (amber dust) */
  gate?: boolean;
}

export interface Planet {
  id: string;
  name: string;
  tone: Tone;
  glyph: string;
  /** orbit index into SystemModel.orbits */
  orbit: number;
  palette: number;
  /** body radius (logical px) */
  r: number;
  speed: number;
  /** 0..1 work progress (ring); undefined = no progress known (dashed ring) */
  progress?: number;
  /** tag second line: "task · status word" (brief-13 rule) */
  sub: string;
  word: string;
  /** brief-30 §40-2: the tag's chip (line 2 starts with its word) and the short detail after it */
  chip: ChipKey;
  detail?: string;
  /** latest activity sentence — shown only when the tag is hovered / focused (§40-3) */
  latest?: string;
  task?: string;
  /** screen reader line ("checkout-api, Working, Apply coupon 62%") */
  label: string;
  /** stable seat order (initial phase spread) */
  seat: number;
  /** added from a Master proposal and its first task isn't done yet: green border, flies in when it appears (brief-34) */
  fresh?: boolean;
}

export interface Sun {
  id: string;
  name: string;
  tone: Tone;
  glyph: string;
  sub: string;
  /** brief-30 §40-4: line 1 "Master" + goal progress ("1/6 done"), line 2 chip word + goal title */
  word: ChipKey;
  detail?: string;
  progress?: string;
  latest?: string;
  /** "Leader" (harness) / "Main" (no harness) chip */
  chip: string;
  label: string;
}

/** link end at the merge station */
export const GATE_END = 'gate';

export interface Link {
  id: string;
  from: string;
  to: string;
  /** sending side's status (line colour) */
  tone: Tone;
  /** sending side is working / planning / waiting → pulse rings travel along the line */
  live: boolean;
  /** screen-reader line ("checkout-api가 test-runner에게 작업을 넘기는 중") */
  label: string;
}

export interface SystemModel {
  officeId: string;
  harness: boolean;
  orbits: OrbitDef[];
  sun?: Sun;
  planets: Planet[];
  goal?: BlockGoal;
  /** harness: merge gate station on the outer orbit (lit when pending > 0) */
  gate?: { pending: number; label: string; sub: string };
  /** agent connections (brief-31): sun/planet ids, or GATE_END for the merge station */
  links: Link[];
  dense: boolean;
  /** Tab order: needs you first (sun included in its status group) */
  order: string[];
}

export interface SystemInput {
  officeId: string;
  agents: Record<string, AgentState>;
  tasks: readonly Task[];
  mainId: string | undefined;
  gatesPending: number;
  /** dev2-60: task ids in pending merge-main gates (only their workers draw the merge wire) */
  mergeTaskIds?: readonly string[] | undefined;
  harness: boolean;
  firstSeen?: readonly string[];
  now?: number;
  /** dense mode forced on ("···" menu) */
  dense?: boolean;
  /** dev3-47: the agent's role word for its tag (only when it adds something to the name) */
  roleOf?: (a: AgentState) => string | undefined;
  /** qa-28 M1: an agent added from a Master proposal whose first task isn't done yet */
  isNew?: (a: AgentState) => boolean;
}

/** Orbit radii (logical px): inner → outer */
const ORBIT_R = [78, 132, 186, 236];

export function orbitsFor(harness: boolean): OrbitDef[] {
  if (harness)
    return [
      { key: 'build', label: t('u.oBuild'), r: ORBIT_R[0]! },
      { key: 'test', label: t('u.oTest'), r: ORBIT_R[1]! },
      { key: 'review', label: t('u.oReview'), r: ORBIT_R[2]! },
      { key: 'merge', label: t('blk.merge'), r: ORBIT_R[3]!, gate: true },
    ];
  return [
    { key: 'working', label: t('u.oWorking'), r: ORBIT_R[0]! },
    { key: 'attention', label: t('u.oAttention'), r: ORBIT_R[1]! },
    { key: 'resting', label: t('u.oResting'), r: ORBIT_R[2]! },
  ];
}

/** Tokens used today (all kinds) */
export function tokensToday(a: AgentState, now: number): number {
  const d = a.usage?.daily?.[dayKey(now)];
  if (!d) return 0;
  return d.input + d.output + d.cacheRead + d.cacheWrite5m + d.cacheWrite1h;
}

/** Planet radius: 8..11 logical px by today's tokens (log scale, 10M = max) */
export function planetRadius(tokens: number): number {
  const f = Math.min(1, Math.log10(1 + Math.max(0, tokens)) / 7);
  return PLANET_R_MIN + (PLANET_R_MAX - PLANET_R_MIN) * f;
}

const OPEN = new Set<Task['status']>(['pending', 'queued', 'running']);
const PHASE_FRAC: Record<TaskPhase, number> = { work: 0.25, test: 0.5, review: 0.75, merge: 0.9 };
const PHASE_ORBIT: Record<TaskPhase, number> = { work: 0, test: 1, review: 2, merge: 2 };
const roleOf = (a: AgentState, mine: readonly Task[]): string => {
  const r = typeof a.meta?.role === 'string' ? a.meta.role : mine.find((x) => x.role)?.role;
  return (r ?? '').toLowerCase();
};

/**
 * Harness stage orbit: the running task's phase (build → test → review), a review task → review,
 * else the role name (test / qa → test, review → review), else build.
 */
export function stageOrbit(a: AgentState, mine: readonly Task[]): number {
  const running = mine.find((x) => x.status === 'running');
  if (running?.reviewOf) return 2;
  if (running?.phase) return PHASE_ORBIT[running.phase];
  const role = roleOf(a, mine);
  if (/review/.test(role)) return 2;
  if (/test|qa/.test(role)) return 1;
  return 0;
}

/** No harness: status orbit — working / thinking inside, waiting / stuck in the middle, resting / done outside */
export function statusOrbit(tone: Tone): number {
  return tone === 'work' || tone === 'think' ? 0 : tone === 'wait' || tone === 'err' ? 1 : 2;
}

/**
 * Work progress (harness): finished share of this agent's tasks in the current goal, the running task counted by its phase.
 * dev-90 (qa-40 M1): `goal` = the ids of the current goal's tasks (`goalWork`); tasks of older goals never count. Dropped tasks
 * are neither done nor left to do. undefined when there is nothing to measure (dashed ring): no work in this goal, or only
 * dropped work. No `goal` (nothing planned yet) = all of the agent's tasks
 */
export function planetProgress(mine: readonly Task[], goal: ReadonlySet<string> | undefined): number | undefined {
  const list = mine.filter((x) => !x.reviewOf && x.status !== 'skipped' && (!goal || goal.has(x.id)));
  if (list.length === 0) return undefined;
  let done = 0;
  for (const x of list) {
    if (x.status === 'done') done += 1;
    else if (x.status === 'running') done += x.phase ? PHASE_FRAC[x.phase] : 0.25;
  }
  return Math.max(0, Math.min(1, done / list.length));
}

/** the ids of the current goal's tasks (the rings' scope), undefined when there is no goal */
export function goalScope(tasks: readonly Task[]): ReadonlySet<string> | undefined {
  const w = goalWork(tasks);
  return w ? new Set(w.list.map((x) => x.id)) : undefined;
}

/** newest activity sentence of an agent (its latest log line with text, else its current detail) */
function latestOf(a: AgentState): { latest?: string } {
  for (let i = a.log.length - 1; i >= 0; i--) {
    const s = detailText(a.log[i]!.detail);
    if (s) return { latest: s };
  }
  const s = detailText(a.detail);
  return s ? { latest: s } : {};
}

export function systemModel(input: SystemInput): SystemModel {
  const now = input.now ?? Date.now();
  const orbits = orbitsFor(input.harness);
  // block view rules for the text: lead, task text (brief-13), harness / no-harness wording
  const graph = buildBlocks({
    agents: input.agents,
    tasks: input.tasks,
    mainId: input.mainId,
    gatesPending: input.harness ? input.gatesPending : 0,
    mergeTaskIds: input.mergeTaskIds,
    ...(input.firstSeen ? { firstSeen: input.firstSeen } : {}),
    ...(input.harness ? {} : { status: { availW: 1000, narrow: false } }),
  });
  // links (brief-31): the real hand-off relations — Master → worker, dependsOn owner → owner, last → merge.
  // The no-harness block layout drops wires it can't route; the Universe draws straight lines, so take them all
  const wires = input.harness ? graph.wires : buildBlocks({ agents: input.agents, tasks: input.tasks, mainId: input.mainId, gatesPending: 0, ...(input.firstSeen ? { firstSeen: input.firstSeen } : {}) }).wires;
  const goal = blockGoal(input.tasks);
  const scope = goalScope(input.tasks);
  const blocks = graph.blocks.filter((b) => b.kind === 'agent');
  const seatOf = new Map((input.firstSeen ?? []).map((id, i) => [id, i]));
  const live = blocks.filter((b) => !b.lead);
  const dense = !!input.dense || live.length > DENSE_AT;
  // tag status line (brief-30 §7): English chip word first, then the detail in the UI language ("waiting · 2분", "queued")
  const statusLine = (a: AgentState, lead: boolean, task: string | undefined, pct: string): { chip: ChipKey; sub: string; detail?: string } => {
    const open = input.tasks.filter((x) => x.assignee === a.id && (x.status === 'pending' || x.status === 'queued' || x.status === 'running'));
    const planTask = input.harness && open.some((x) => x.status === 'running' && (x.kind === 'plan' || x.kind === 'replan'));
    const chip = chipOf(a.status, { lead: lead && input.harness, queued: input.harness && open.length > 0 && !open.some((x) => x.status === 'running'), planTask });
    const detail = chip === 'waiting' ? durationKo(now - (a.statusSince ?? a.lastTs)) : chip === 'queued' || (lead && input.harness) ? undefined : task ? `${task}${pct}` : undefined;
    return { chip, sub: detail ? `${chipWord(chip)}\u00a0· ${detail}` : chipWord(chip), ...(detail ? { detail } : {}) };
  };
  const planets: Planet[] = live.map((b, i) => {
    const a = input.agents[b.id]!;
    const tone = toneOf(a.status);
    const mine = input.tasks.filter((x) => x.assignee === a.id);
    const progress = input.harness ? planetProgress(mine, scope) : undefined;
    const r = planetRadius(tokensToday(a, now)) * (dense ? DENSE_SHRINK : 1);
    const pct = progress !== undefined ? ` ${Math.round(progress * 100)}%` : '';
    const running = progress !== undefined && mine.some((x) => x.status === 'running');
    const line = statusLine(a, false, b.task, running ? `\u00a0· ${Math.round(progress * 100)}%` : '');
    return {
      id: a.id,
      // dev3-47: "oma-dev · developer" — the role as a short second word when it isn't already in the name
      name: input.roleOf?.(a) ? `${a.name} · ${input.roleOf(a)}` : a.name,
      tone,
      glyph: GLYPH[tone],
      orbit: input.harness ? stageOrbit(a, mine) : statusOrbit(tone),
      palette: hashString(a.id) % PLANET_PALETTES.length,
      r,
      speed: SPEED[tone],
      ...(progress !== undefined ? { progress } : {}),
      sub: line.sub,
      word: chipWord(line.chip),
      chip: line.chip,
      ...(line.detail ? { detail: line.detail } : {}),
      ...latestOf(a),
      ...(b.task ? { task: b.task } : {}),
      label: [a.name, input.isNew?.(a) ? t('u.newAgent') : '', chipSr(line.chip), b.task ? `${b.task}${pct}` : pct.trim()].filter(Boolean).join(', '),
      seat: seatOf.get(a.id) ?? 1e6 + i,
      ...(input.isNew?.(a) ? { fresh: true } : {}),
    };
  });
  const leadBlock = blocks.find((b) => b.lead);
  const leadAgent = leadBlock ? input.agents[leadBlock.id] : undefined;
  // brief-27: one word for the lead everywhere ("Main" is gone); brief-30: Master
  const chip = t('u.lead');
  const sun: Sun =
    leadBlock && leadAgent
      ? (() => {
          const tone = toneOf(leadAgent.status);
          const line = statusLine(leadAgent, true, leadBlock.task, '');
          // brief-30 §25-4: the sun's tag reads "Master · 1 of 6 done" over the goal (no separate role chip)
          // §40-4: the name is just "Master"; the goal progress sits beside it (progress) and the goal title on line 2
          const name = chip;
          const sub = input.harness && goal ? goal.title : line.sub;
          // dev2-55: a goal the user stopped reads "Master · 내가 멈췄어요", not "2/2 끝"
          const prog = goal?.stopped ? t('goal.stopped') : goal ? t('u.sunProg', { done: goal.done, total: goal.total }) + droppedNote(goal.dropped) : '';
          const extra = { word: line.chip, ...(input.harness && goal ? { detail: goal.title, progress: prog } : line.detail ? { detail: line.detail } : {}), ...latestOf(leadAgent) };
          return { id: leadBlock.id, name, tone, glyph: GLYPH[tone], sub, chip: '', ...extra, label: [leadBlock.name, chip, chipSr(line.chip), input.harness && goal ? (goal.stopped ? t('goal.stopped') : t('u.sunGoal', { done: goal.done, total: goal.total }) + droppedNote(goal.dropped)) : leadBlock.task].filter(Boolean).join(', ') };
        })()
      : // dev3-46: no lead agent here — the center planet is still Master (selectable: its panel explains and offers chat / setup)
        { id: masterSel(input.officeId), name: chip, tone: 'rest', glyph: GLYPH.rest, sub: chipWord('sleeping'), word: 'sleeping', chip: '', label: [chip, t('u.masterIdle')].join(', ') };
  const ids = new Set([...planets.map((p) => p.id), ...(sun ? [sun.id] : [])]);
  const names = new Map([...planets.map((p) => [p.id, p.name] as const), ...(sun ? [[sun.id, chip] as const] : [])]);
  const links: Link[] = wires
    .map((w) => ({ ...w, to: w.to === MERGE_ID ? GATE_END : w.to }))
    .filter((w) => ids.has(w.from) && (ids.has(w.to) || (w.to === GATE_END && input.harness)))
    .map((w) => {
      const from = names.get(w.from)!;
      // brief-31 §3-4: the pulse travels only while the sending side is working / planning / waiting
      // qa-28 C1: the merge gate is a step, not an agent — its wire reads "sends work for merge approval"
      const label = w.to === GATE_END ? t(w.live ? 'u.linkGateLive' : 'u.linkGate', { a: from }) : t(w.live ? 'u.linkLive' : 'u.link', { a: from, b: names.get(w.to)! });
      return { id: `${w.from}->${w.to}`, from: w.from, to: w.to, tone: w.tone, live: w.live, label };
    });
  const ranked = [...(sun ? [{ id: sun.id, tone: sun.tone, seat: -1 }] : []), ...planets.map((p) => ({ id: p.id, tone: p.tone, seat: p.seat }))];
  ranked.sort((a, b) => RANK[a.tone] - RANK[b.tone] || a.seat - b.seat);
  const model: SystemModel = { officeId: input.officeId, harness: input.harness, orbits, planets, links, dense, order: ranked.map((x) => x.id) };
  if (sun) model.sun = sun;
  if (goal) model.goal = goal;
  if (input.harness) model.gate = { pending: input.gatesPending, label: t('u.gate'), sub: input.gatesPending > 0 ? t('u.gateCountN', { n: input.gatesPending }) : t('u.gateNone') }; // dev-88 A6 / qa-40 c5: the chip already says 승인 대기, so the line is only the count
  return model;
}

// ─── close-up ───────────────────────────────────────────

export interface FocusModel {
  id: string;
  files: { path: string; ago: number }[];
  moons: { title: string; done: boolean }[];
  /** waiting: the question (bubble next to the planet) */
  question?: string;
}

/** a finished task stays a moon this long */
export const RECENT_MOON_MS = 30 * 60_000;

export function focusModel(a: AgentState, tasks: readonly Task[], now: number): FocusModel {
  const files = (a.work?.touchedFiles ?? []).slice(0, FOCUS_FILES).map((f) => ({ path: f.path, ago: Math.max(0, now - f.lastTs) }));
  // dev-88 A15: moons are the agent's open work and what it finished lately; an old done task or a held / failed one
  // that is over no longer hangs around the planet
  const moons = tasks
    .filter((x) => x.assignee === a.id && (OPEN.has(x.status) || (x.status === 'done' && now - (x.endedAt ?? x.createdAt ?? 0) < RECENT_MOON_MS)))
    .sort((x, y) => Number(OPEN.has(y.status)) - Number(OPEN.has(x.status)) || (y.createdAt ?? 0) - (x.createdAt ?? 0))
    .slice(0, FOCUS_MOONS)
    .map((x) => ({ title: x.title, done: x.status === 'done' }));
  const m: FocusModel = { id: a.id, files, moons };
  if (a.status === 'waiting-user') m.question = detailText(a.detail) ?? t('alert.waitingUser');
  return m;
}

// ─── zoom ───────────────────────────────────────────────

/** Seconds per level step: galaxy ⇄ system 2.0 s (brief-25), system ⇄ close-up shorter */
export const STEP_S: readonly [number, number] = [2.0, 0.8];

/**
 * Move the continuous depth d (0 galaxy … 1 system … 2 close-up) toward target by dt seconds.
 * Reversing mid-way just changes direction from where it is (no jump).
 */
export function stepDepth(d: number, target: number, dt: number): number {
  if (d === target) return d;
  const dir = target > d ? 1 : -1;
  let left = dt;
  let x = d;
  while (left > 0 && x !== target) {
    const seg = dir > 0 ? Math.floor(x + 1e-9) : Math.ceil(x - 1e-9) - 1;
    const rate = 1 / STEP_S[Math.max(0, Math.min(1, seg))]!;
    const edge = dir > 0 ? Math.min(target, Math.floor(x + 1e-9) + 1) : Math.max(target, Math.ceil(x - 1e-9) - 1);
    const need = Math.abs(edge - x) / rate;
    if (need <= left) {
      x = edge;
      left -= need;
    } else {
      x += dir * left * rate;
      left = 0;
    }
  }
  return x;
}

/** Cubic in-out easing */
export const ease = (z: number): number => (z < 0.5 ? 4 * z * z * z : 1 - Math.pow(-2 * z + 2, 3) / 2);

/** Tag cross-fade while zooming galaxy → system: galaxy tags out over 0–20 %, system tags in over 60–100 % */
export function tagFade(e: number): { galaxy: number; system: number } {
  const c = (v: number) => Math.max(0, Math.min(1, v));
  return { galaxy: c(1 - e / 0.2), system: c((e - 0.6) / 0.4) };
}

/** Alpha that is always a finite 0..1 (NaN would leave the previous fill colour — the amber ring flash) */
export const alpha01 = (a: number): number => (Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 0);
