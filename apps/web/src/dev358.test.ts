import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clampPanelWidth, defaultPanelWidth, panelWidthFor } from './panel.ts';
import { TOUR_STEPS } from './tour/steps.ts';
import { en } from './i18n/en.ts';
import { ko } from './i18n/ko.ts';

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
/** the body of the first `sel {…}` rule after `from` (a media block's text when `from` names it) */
const rule = (sel: string, from = ''): string => {
  const start = from ? css.indexOf(from) : 0;
  expect(start, from).toBeGreaterThanOrEqual(0);
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\n)\\s*${esc} \\{([^}]*)\\}`).exec(css.slice(start))?.[1] ?? '';
};

describe('dev3-58 responsive fixes (app-1 audit, qa-38)', () => {
  it('qa-38 A5: the panel width comes back after the window was narrower for a while', () => {
    const wanted = 360;
    expect(panelWidthFor(wanted, 'control', 1440)).toBe(360);
    const narrow = panelWidthFor(wanted, 'control', 400);
    expect(narrow).toBeLessThan(360);
    expect(narrow).toBe(clampPanelWidth(360, 400, 'control'));
    // the old code clamped the already-narrow width again → it stayed narrow; now it's from the wanted width each time
    expect(panelWidthFor(wanted, 'control', 1440)).toBe(360);
    expect(panelWidthFor(null, 'control', 1920)).toBe(defaultPanelWidth('control', 1920));
  });

  it('R1: on a phone a Connections row puts its action under the text (the text keeps the width)', () => {
    const at = '@media (max-width: 720px)';
    expect(rule('.cx2-on-row .cx2-acts', at)).toMatch(/flex-basis:\s*100%/);
    expect(rule('.cx2-on-row .cx2-acts:empty', at)).toMatch(/display:\s*none/);
  });

  it('R3: Graph mode on a phone gives the graph the screen (one-line goal card, no roster)', () => {
    const at = '@media (max-width: 640px) {\n  .tb {';
    expect(rule('.tasks.tasks-graph .roster', at)).toMatch(/display:\s*none/);
    expect(rule('.tasks.tasks-graph .graph-wrap', at)).toMatch(/flex:\s*1 1 0/);
    expect(rule('.tasks.tasks-graph .tgp-title', at)).toMatch(/white-space:\s*nowrap/);
    const src = readFileSync(new URL('./views/TaskGraph.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/viewMode === 'graph' && !noHarness && tasks\.length > 0 \? ' tasks-graph'/);
  });

  it('R4 / qa-38 A5: below 760 px a side panel or sheet ends above the tab bar', () => {
    expect(rule('.shell.u-mode .side', '@media (max-width: 759px)')).toMatch(/bottom:\s*var\(--tabbar-h\) !important/);
  });

  it('R5: Tasks says "loading" until the first data is in (not "no tasks" or "connect your team")', () => {
    const src = readFileSync(new URL('./views/TaskGraph.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/loadingView = tasks\.length === 0 && \(!storeLoaded \|\| mode === 'loading'\)/);
    expect(src.indexOf('{loadingView ? (')).toBeLessThan(src.indexOf(') : noHarness ? ('));
  });

  it('R6: ≤ 900 px the floating task panel dims the board behind it', () => {
    expect(rule('.task-scrim')).toMatch(/display:\s*none/);
    expect(rule('.tasks .task-scrim', '@media (max-width: 900px) {\n  .tasks .task-side')).toMatch(/display:\s*block/);
  });

  it('R7: the chat footer is one line (the key hint gives way, the counts never split); no key hint on a phone', () => {
    expect(rule('.mc-hint > span:first-child')).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule('.mc-hint-r')).toMatch(/white-space:\s*nowrap/);
    expect(rule('.mc-hint-r')).toMatch(/flex:\s*none/);
  });

  it('R8: the sidebar project line ends with "…" instead of running past its box', () => {
    expect(rule('.office-btn-text small')).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule('.rail .office-btn .caret')).toMatch(/flex:\s*none/);
  });

  it('R9 / qa-38 A8: Activity rows keep a readable width; the team roster wraps instead of running off the edge', () => {
    expect(rule('.log-full .log-row')).toMatch(/max-width:\s*1200px/);
    const roster = rule('.roster-list');
    expect(roster).toMatch(/repeat\(auto-fill/);
    expect(roster).not.toMatch(/overflow-x|grid-auto-flow:\s*column/);
  });

  it('R10: the phone tour names the "+" button for handing off (KO / EN, no dash)', () => {
    const step = TOUR_STEPS.find((s) => s.id === 'handoff')!;
    expect(step.phoneBody).toBe('tour.handoff.phone');
    expect(step.phoneMissing).toBe('tour.handoff.phoneLater');
    for (const d of [ko, en] as Record<string, string>[]) {
      for (const k of ['tour.handoff.phone', 'tour.handoff.phoneLater']) {
        expect(d[k], k).toContain('**+**');
        expect(d[k], k).not.toMatch(/—| - /);
      }
    }
  });
});

describe('dev3-58: shell icons draw real circles (user screenshot: the Tasks icon looked broken)', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { Icon } = await import('./components/shell/icons.tsx');
  const d = (name: 'graph' | 'git') => /<path d="([^"]+)"/.exec(renderToStaticMarkup(createElement(Icon, { name })))![1]!;
  it('no "start at the node, almost closed arc" circles anywhere in the shell icons', () => {
    const src = readFileSync(new URL('./components/shell/icons.tsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/0-\.01|0 -\.01/);
  });
  it('Tasks (graph): three r-2 circles around (6,7) (18,7) (12,18); each line starts and ends on a circle edge', () => {
    const path = d('graph');
    for (const [x, y] of [[6, 7], [18, 7], [12, 18]] as const) expect(path).toContain(`M${x - 2} ${y}a2 2 0 1 0 4 0a2 2 0 1 0 -4 0`);
    const lines = [...path.matchAll(/M(-?[\d.]+) (-?[\d.]+)L(-?[\d.]+) (-?[\d.]+)/g)].map((m) => m.slice(1).map(Number));
    expect(lines).toHaveLength(3);
    const nodes = [[6, 7], [18, 7], [12, 18]];
    const onEdge = (x: number, y: number) => nodes.some(([cx, cy]) => Math.abs(Math.hypot(x - cx!, y - cy!) - 2) < 0.02);
    for (const [x1, y1, x2, y2] of lines) {
      expect(onEdge(x1!, y1!)).toBe(true);
      expect(onEdge(x2!, y2!)).toBe(true);
    }
  });
  it('git: two r-3 circles around (6,18) and (18,9); the trunk and the branch end on their edges', () => {
    const path = d('git');
    expect(path).toContain('M3 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0');
    expect(path).toContain('M15 9a3 3 0 1 0 6 0a3 3 0 1 0 -6 0');
    expect(path).toMatch(/^M6 3v12/); // (6,15) = top of the (6,18) circle
    const end = /c0 3\.5-4\.5 4-9\.32 4\.66$/.test(path);
    expect(end).toBe(true);
    expect(Math.abs(Math.hypot(18 - 9.32 - 6, 12 + 4.66 - 18) - 3)).toBeLessThan(0.02);
  });
});

describe('dev3-58 R4: the question card keeps its answer buttons in view on a phone', () => {
  it('sticky at the bottom of the sheet', () => {
    const body = rule('.qc > .mc-btns', '@media (max-width: 599px) {\n  .qc > .mc-btns');
    expect(body).toMatch(/position:\s*sticky/);
    expect(body).toMatch(/bottom:\s*0/);
  });
});
