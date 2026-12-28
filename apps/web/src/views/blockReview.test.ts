import { describe, expect, it, vi } from 'vitest';
import type { AgentKind, AgentState, HarnessRuntimeState, Task } from '@oma/shared';
import { BLOCK_SIZE, BLOCK_V_COL_W, BLOCK_V_MAX_COLS, BLOCK_V_ROW_H, BLOCK_V_TEXT_H, buildBlocks, wirePath } from './blockModel.ts';
import { cropCell, iconBounds } from '../components/StarIcon.tsx';
import { starIconPixels } from '../office/starIcon.ts';
import { nextPanelTab, PANEL_TABS } from '../components/panel/PanelTabs.tsx';
import { selectHasHarness } from '../store.ts';
import { LOG_OPEN_KEY } from '../components/shell/ActivityLog.tsx';
import { isBool, readPref } from '../prefs.ts';

/** brief-13 리뷰 후속 (P1·P2): 블록 별 그림, 좁은 화면 위→아래, 기록 바 기본 접힘, 일 맡기기 기준, 패널 탭 */

const agent = (id: string, status: AgentKind): AgentState => ({ id, name: id, source: 'webhook', status, lastTs: 1000, tokens: { in: 0, out: 0 }, log: [] });
const task = (id: string, assignee: string, status: Task['status'], deps: string[] = []): Task => ({ id, title: `T ${id}`, deps, assignee, status, office: 'o' });

describe('block star sprite (P1-1)', () => {
  it('crops to the drawn cells and picks an integer cell that keeps the body near 44px', () => {
    const px = starIconPixels('claude-code', 'cc:abc', 'tool', false);
    const box = iconBounds(px);
    expect(box.w).toBeLessThanOrEqual(15);
    for (const p of px) {
      expect(p.x).toBeGreaterThanOrEqual(box.x0);
      expect(p.x).toBeLessThan(box.x0 + box.w);
    }
    const cell = cropCell(Math.max(box.w, box.h), { cell: 6, max: 80 });
    expect(Number.isInteger(cell)).toBe(true);
    expect(Math.max(box.w, box.h) * cell).toBeLessThanOrEqual(80);
    // 몸통(오라 7칸)이 약 44px: 칸 5~6
    expect(cell * 7).toBeGreaterThanOrEqual(35);
  });
  it('shrinks the cell for a wide sprite, never below 1', () => {
    expect(cropCell(15, { cell: 6, max: 80 })).toBe(5);
    expect(cropCell(13, { cell: 6, max: 80 })).toBe(6);
    expect(cropCell(500, { cell: 6, max: 80 })).toBe(1);
  });
});

describe('vertical block layout (P1-2)', () => {
  const agents = { lead: agent('lead', 'thinking'), a: agent('a', 'tool'), b: agent('b', 'tool'), c: agent('c', 'idle'), d: agent('d', 'error') };
  const tasks = [task('1', 'a', 'running'), task('2', 'b', 'running'), task('3', 'c', 'queued'), task('4', 'd', 'running', ['1', '2', '3'])];
  it('depth runs top to bottom and a row wraps after the column limit', () => {
    const g = buildBlocks({ agents, tasks, mainId: 'lead', gatesPending: 0, vertical: true });
    const by = Object.fromEntries(g.blocks.map((b) => [b.id, b]));
    expect(by.lead!.y).toBe(0);
    expect(by.a!.y).toBe(BLOCK_V_ROW_H);
    // 깊이 1은 3명 → 한 줄에 3칸
    expect(BLOCK_V_MAX_COLS).toBe(3);
    expect([by.a!.y, by.b!.y, by.c!.y]).toEqual([BLOCK_V_ROW_H, BLOCK_V_ROW_H, BLOCK_V_ROW_H]);
    expect([by.a!.x, by.b!.x, by.c!.x]).toEqual([0, BLOCK_V_COL_W, 2 * BLOCK_V_COL_W]);
    // 리더는 가운데
    expect(by.lead!.x).toBe(BLOCK_V_COL_W);
    expect(by.d!.y).toBeGreaterThan(by.c!.y);
    expect(g.width).toBe((BLOCK_V_MAX_COLS - 1) * BLOCK_V_COL_W + BLOCK_SIZE);
    expect(g.height).toBe(by.d!.y + BLOCK_SIZE);
  });
  it('wraps a wide row into a sub-row below', () => {
    const many: Record<string, AgentState> = { lead: agent('lead', 'thinking') };
    for (let i = 0; i < 5; i++) many[`m${i}`] = agent(`m${i}`, 'idle');
    const g = buildBlocks({ agents: many, tasks: [], mainId: 'lead', gatesPending: 0, vertical: true });
    const row = g.blocks.filter((b) => b.depth === 1);
    expect(new Set(row.map((b) => b.y)).size).toBe(2);
    // 아래 작은 줄(2명)은 칸 사이: 위 줄 블록 가운데(48, 188, 328)를 덮지 않는다
    const lower = row.filter((b) => b.y > row[0]!.y);
    expect(lower.map((b) => b.x)).toEqual([BLOCK_V_COL_W / 2, BLOCK_V_COL_W * 1.5]);
    for (const b of lower) for (const cx of [48, 188, 328]) expect(cx < b.x || cx > b.x + BLOCK_SIZE).toBe(true);
  });
  it('keeps the horizontal layout by default', () => {
    const g = buildBlocks({ agents, tasks, mainId: 'lead', gatesPending: 0 });
    expect(g.blocks.find((b) => b.id === 'lead')!.x).toBe(0);
    expect(g.blocks.find((b) => b.id === 'a')!.x).toBeGreaterThan(0);
  });
  it('vertical wires leave below the name lines and enter the top', () => {
    const p = wirePath({ x: 0, y: 0 }, { x: 140, y: 230 }, true);
    expect(p.start).toEqual({ x: BLOCK_SIZE / 2, y: BLOCK_SIZE + BLOCK_V_TEXT_H });
    expect(p.end).toEqual({ x: 140 + BLOCK_SIZE / 2, y: 222 });
    expect(p.mid).toEqual({ x: 140 + BLOCK_SIZE / 2, y: 200 });
    expect(p.d.startsWith(`M48 ${BLOCK_SIZE + BLOCK_V_TEXT_H} C 48 `)).toBe(true);
  });
});

describe('activity bar (P1-3)', () => {
  it('starts collapsed when nothing is stored', () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    expect(readPref(LOG_OPEN_KEY, false, isBool)).toBe(false);
    localStorage.setItem(LOG_OPEN_KEY, 'true');
    expect(readPref(LOG_OPEN_KEY, false, isBool)).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe('assign work (P1-5)', () => {
  it('one harness check for Office view and Block view: the office has a runtime', () => {
    const runtime = { officeId: 'o', state: 'running', prefix: 'x', planner: 'noop' } as HarnessRuntimeState;
    expect(selectHasHarness({ officeId: 'o', runtimes: { o: runtime } })).toBe(true);
    expect(selectHasHarness({ officeId: 'p', runtimes: { o: runtime } })).toBe(false);
    expect(selectHasHarness({ officeId: null, runtimes: { o: runtime } })).toBe(false);
  });
});

describe('panel tabs (P2-6)', () => {
  it('Overview · Activity · Settings, arrows wrap, Home/End jump', () => {
    expect(PANEL_TABS).toEqual(['overview', 'activity', 'settings']);
    expect(nextPanelTab('overview', 'ArrowRight')).toBe('activity');
    expect(nextPanelTab('overview', 'ArrowLeft')).toBe('settings');
    expect(nextPanelTab('settings', 'ArrowRight')).toBe('overview');
    expect(nextPanelTab('activity', 'Home')).toBe('overview');
    expect(nextPanelTab('activity', 'End')).toBe('settings');
    expect(nextPanelTab('activity', 'a')).toBeUndefined();
  });
});
