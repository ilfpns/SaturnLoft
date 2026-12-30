import { describe, expect, it } from 'vitest';
import {
  ARROW_INSET,
  cutout,
  holeOfPart,
  morphHoles,
  tweenHole,
  GAP,
  MARGIN,
  markTip,
  nextShown,
  pickTip,
  placeBubble,
  placeTip,
  bubbleBox,
  PRIOR_USE_KEYS,
  readTour,
  resumeStep,
  shouldAutoTour,
  sideOrder,
  tipSeen,
  TOUR_KEY,
  union,
  visibleRect,
  writeTour,
  type Rect,
} from './engine.ts';
import { TOUR_STEPS, tourSteps } from './steps.ts';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { TIP_IDS } from './Tips.tsx';

const VP = { w: 1440, h: 900 };
const BUBBLE = { w: 300, h: 180 };
const mem = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('onb-4 tour engine: placement (tour-notes §3)', () => {
  it('right first, 12 px from the 6 px-padded cut-out, arrow pointing at the target center', () => {
    const t = { x: 200, y: 300, w: 100, h: 40 };
    const p = placeBubble(t, BUBBLE, VP);
    expect(p.kind).toBe('right');
    const cut = cutout(t);
    expect(p.x).toBe(cut.x + cut.w + GAP);
    expect(p.arrow).toEqual({ edge: 'left', at: Math.round(t.y + t.h / 2 - p.y) });
  });
  it('falls back right → bottom → left → top, stays inside the viewport and never covers the target', () => {
    const cases: [Rect, string][] = [
      [{ x: 1300, y: 100, w: 120, h: 40 }, 'bottom'],
      [{ x: 1200, y: 800, w: 200, h: 60 }, 'left'],
      [{ x: 20, y: 820, w: 1400, h: 40 }, 'top'],
    ];
    for (const [t, side] of cases) {
      const p = placeBubble(t, BUBBLE, VP);
      expect(p.kind, JSON.stringify(t)).toBe(side);
      const box = { x: p.x, y: p.y, w: BUBBLE.w, h: BUBBLE.h };
      expect(overlaps(box, cutout(t))).toBe(false);
      expect(p.x).toBeGreaterThanOrEqual(MARGIN);
      expect(p.y).toBeGreaterThanOrEqual(MARGIN);
      expect(p.x + BUBBLE.w).toBeLessThanOrEqual(VP.w - MARGIN);
      expect(p.y + BUBBLE.h).toBeLessThanOrEqual(VP.h - MARGIN);
    }
  });
  it('the arrow keeps 16 px from the bubble corners', () => {
    const p = placeBubble({ x: 100, y: 15, w: 40, h: 20 }, BUBBLE, VP);
    expect(p.arrow!.at).toBeGreaterThanOrEqual(ARROW_INSET);
    expect(p.arrow!.at).toBeLessThanOrEqual((p.arrow!.edge === 'left' || p.arrow!.edge === 'right' ? BUBBLE.h : BUBBLE.w) - ARROW_INSET);
  });
  it('a planet: the side away from the sun comes first', () => {
    const planet = { x: 500, y: 400, w: 40, h: 40 };
    expect(sideOrder(planet, { x: 700, y: 420 })[0]).toBe('left');
    expect(sideOrder(planet, { x: 520, y: 200 })[0]).toBe('bottom');
    expect(placeBubble(planet, BUBBLE, VP, { avoid: { x: 700, y: 420 } }).kind).toBe('left');
  });
  it('nothing fits without covering the target → a docked sheet even on desktop', () => {
    const huge = { x: 20, y: 20, w: 1400, h: 860 };
    expect(placeBubble(huge, BUBBLE, VP).kind).toMatch(/^sheet-/);
  });
  it('≤ 720 px: a sheet; at the bottom, or at the top when the target center is in the lower half; arrow clamped', () => {
    const vp = { w: 390, h: 844 };
    const high = placeBubble({ x: 300, y: 10, w: 40, h: 40 }, { w: 366, h: 200 }, vp, { narrow: true });
    expect(high.kind).toBe('sheet-bottom');
    expect(high.w).toBe(390 - MARGIN * 2);
    expect(high.arrow!.edge).toBe('top');
    const low = placeBubble({ x: 0, y: 500, w: 20, h: 50 }, { w: 366, h: 200 }, vp, { narrow: true });
    expect(low.kind).toBe('sheet-top');
    expect(low.arrow).toEqual({ edge: 'bottom', at: ARROW_INSET });
  });
  it('the arrow aims at the first element (a planet), the bubble keeps clear of all of them', () => {
    const planet = { x: 400, y: 400, w: 30, h: 30 };
    const all = { x: 400, y: 380, w: 160, h: 50 }; // planet + its tag
    const p = placeBubble(all, BUBBLE, VP, { aim: planet });
    expect(p.kind).toBe('right');
    expect(p.arrow!.at).toBe(Math.round(planet.y + planet.h / 2 - p.y));
    expect(overlaps({ x: p.x, y: p.y, w: BUBBLE.w, h: BUBBLE.h }, cutout(all))).toBe(false);
  });
  it('prototype: no arrow when the sheet would cover the target', () => {
    const vp = { w: 390, h: 844 };
    // a tall panel: wherever the sheet docks it overlaps the target
    const p = placeBubble({ x: 20, y: 60, w: 350, h: 760 }, { w: 366, h: 220 }, vp, { narrow: true });
    expect(p.kind).toMatch(/^sheet-/);
    expect(p.arrow).toBeUndefined();
  });
  it('holes hug each element: its own radius + pad; round elements stay pills / circles; circles for planets', () => {
    const btn = { rect: { x: 100, y: 100, w: 80, h: 32 }, radius: 10 };
    expect(holeOfPart(btn, 4)).toEqual({ x: 96, y: 96, w: 88, h: 40, r: 14 });
    // a chip (radius 999) → a pill
    expect(holeOfPart({ rect: { x: 0, y: 0, w: 60, h: 20 }, radius: 999 }, 3).r).toBe(13);
    // a panel, pad 0, keeps its 16 px
    expect(holeOfPart({ rect: { x: 0, y: 0, w: 320, h: 600 }, radius: 16 }, 0)).toEqual({ x: 0, y: 0, w: 320, h: 600, r: 16 });
    const c = holeOfPart({ rect: { x: 100, y: 100, w: 40, h: 40 }, circle: true }, 4);
    expect(c).toEqual({ x: 96, y: 96, w: 48, h: 48, r: 24 });
  });
  it('holes morph index to index; extra ones grow from / shrink into the first one’s center; ease-out', () => {
    const a = [holeOfPart({ rect: { x: 0, y: 0, w: 10, h: 10 }, radius: 0 }, 0)];
    const b = [holeOfPart({ rect: { x: 100, y: 0, w: 10, h: 10 }, radius: 0 }, 0), holeOfPart({ rect: { x: 200, y: 0, w: 20, h: 10 }, radius: 0 }, 0)];
    expect(morphHoles(a, b, 1)).toEqual(b);
    const start = morphHoles(a, b, 0);
    // at k = 0 the extra hole is still a point (dropped); only the first is drawn, where it was
    expect(start).toEqual(a);
    const mid = morphHoles(a, b, 0.5);
    expect(mid).toHaveLength(2);
    expect(mid[0]!.x).toBeGreaterThan(50); // ease-out: past the middle at half time
    // shrinking back: the second hole collapses into the first one's center
    expect(morphHoles(b, a, 1)).toEqual(a);
    expect(tweenHole(a[0]!, b[0]!, 1)).toEqual(b[0]);
  });
  it('missing target: centered, no arrow', () => {
    const p = placeBubble(null, BUBBLE, VP);
    expect(p.kind).toBe('center');
    expect(p.arrow).toBeUndefined();
    expect(p.x).toBe((VP.w - BUBBLE.w) / 2);
  });
  it('rect helpers: union of two nav buttons; off-screen / zero-size targets don’t count', () => {
    expect(union([{ x: 0, y: 10, w: 10, h: 10 }, { x: 0, y: 40, w: 20, h: 10 }])).toEqual({ x: 0, y: 10, w: 20, h: 40 });
    expect(union([])).toBeNull();
    expect(visibleRect({ x: -300, y: 0, w: 200, h: 40 }, VP)).toBe(false); // a closed drawer
    expect(visibleRect({ x: 10, y: 10, w: 0, h: 40 }, VP)).toBe(false);
    expect(visibleRect({ x: 10, y: 10, w: 20, h: 20 }, VP)).toBe(true);
  });
});

describe('onb-4 tour engine: steps, resume, first launch', () => {
  it('steps: a missing target is shown centered unless the step asks to be skipped; ends return null', () => {
    const steps = [{ id: 'a' }, { id: 'b', skipIfMissing: true }, { id: 'c' }];
    expect(nextShown(steps, 0, 1, () => false)).toBe(2);
    expect(nextShown(steps, 0, 1, () => true)).toBe(1);
    expect(nextShown(steps, 2, -1, (i) => i !== 1)).toBe(0);
    expect(nextShown(steps, 2, 1, () => true)).toBeNull();
    expect(nextShown(steps, 0, -1, () => true)).toBeNull();
  });
  it('resumes an unfinished tour after a reload, not a finished or skipped one', () => {
    const s = mem();
    writeTour(s, { step: 3 });
    expect(resumeStep(s, 8)).toBe(3);
    writeTour(s, { step: 5, closed: 'skipped' });
    expect(resumeStep(s, 8)).toBeNull();
    expect(readTour(mem({ [TOUR_KEY]: JSON.stringify({ step: 99 }) }), 8)).toEqual({ step: 7 });
    expect(readTour(mem({ [TOUR_KEY]: '{nope' }), 8)).toBeNull();
  });
  it('starts by itself only on a real first launch on the laptop (onb-1 rules)', () => {
    expect(shouldAutoTour(mem(), '', false)).toBe(true);
    expect(shouldAutoTour(mem(), '#/office', false)).toBe(true);
    expect(shouldAutoTour(mem(), '', true)).toBe(false);
    expect(shouldAutoTour(mem(), '#/graph', false)).toBe(false);
    expect(shouldAutoTour(mem({ [TOUR_KEY]: JSON.stringify({ step: 0, closed: 'done' }) }), '', false)).toBe(false);
    for (const k of PRIOR_USE_KEYS) expect(shouldAutoTour(mem({ [k]: 'x' }), '', false), k).toBe(false);
    expect(shouldAutoTour(mem({ 'oma.lang': 'ko' }), '', false)).toBe(true);
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(shouldAutoTour(broken, '', false)).toBe(false);
  });
});

describe('onb-4 first-time tips', () => {
  it('a tip never covers its target or the card’s primary button; nowhere → it waits', () => {
    const vp = { w: 390, h: 844 };
    const tip = { w: 366, h: 160 };
    const target = { x: 20, y: 90, w: 350, h: 24 }; // the wizard's step bar, near the top
    const footer = { x: 200, y: 760, w: 170, h: 44 }; // its primary button, at the bottom
    const p = placeTip(target, tip, vp, [footer], true);
    // the bottom sheet would cover the footer, the top one the target → nowhere right now
    expect(p).toBeNull();
    const free = placeTip(target, tip, vp, [], true)!;
    expect(free.kind).toBe('sheet-bottom');
    const desk = placeTip({ x: 300, y: 300, w: 120, h: 36 }, { w: 260, h: 140 }, VP, [{ x: 440, y: 290, w: 120, h: 40 }], false)!;
    expect(overlaps(bubbleBox(desk, { w: 260, h: 140 }), { x: 440, y: 290, w: 120, h: 40 })).toBe(false);
  });
  it('once per id (u.tips.<id>), one at a time, none during the tour', () => {
    const s = mem();
    expect(tipSeen(s, 'git-init')).toBe(false);
    expect(pickTip(['git-init', 'merge'], (id) => tipSeen(s, id), false)).toBe('git-init');
    markTip(s, 'git-init');
    expect(s.m.get('u.tips.git-init')).toBe('1');
    expect(pickTip(['git-init', 'merge'], (id) => tipSeen(s, id), false)).toBe('merge');
    expect(pickTip(['git-init', 'merge'], (id) => tipSeen(s, id), true)).toBeNull();
    markTip(s, 'merge');
    expect(pickTip(['git-init', 'merge'], (id) => tipSeen(s, id), false)).toBeNull();
  });
  it('blocked storage: a tip counts as seen (never nags every visit)', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(tipSeen(broken, 'merge')).toBe(true);
  });
});

describe('onb-4 copy', () => {
  it('every stop and tip has KO and EN text; 해요체 without template particles; at most 2 sentences per body', () => {
    const keys: (keyof typeof en)[] = ['tour.skip', 'tour.back', 'tour.next', 'tour.finish', 'tour.again', 'tour.count', 'tip1.ok'];
    for (const s of TOUR_STEPS) keys.push(s.title, s.body, s.missing, ...(s.empty ? [s.empty.title, s.empty.body] : []), ...(s.when ? [s.when.body] : []), ...(s.phoneBody ? [s.phoneBody] : []));
    for (const id of TIP_IDS) keys.push(`tip1.${id}.title` as keyof typeof en, `tip1.${id}.body` as keyof typeof en);
    for (const k of keys) {
      expect(en[k], k).toBeTruthy();
      expect(ko[k], k).toBeTruthy();
      expect(ko[k], k).not.toMatch(/이\(가\)|을\(를\)|은\(는\)|와\(과\)/);
    }
    for (const s of TOUR_STEPS) for (const k of [s.body, s.missing]) expect((ko[k].match(/[.?!](\s|$)/g) ?? []).length, k).toBeLessThanOrEqual(2);
    // design §7: a missing target says it shows up later
    for (const s of TOUR_STEPS.filter((x) => x.missing !== x.body && x.missing !== x.empty?.body)) expect(ko[s.missing], s.id).toMatch(/^나중에/);
    // generic verbs alone never label the tour buttons (onb-2 rule)
    expect(ko['tour.finish']).not.toBe('끝');
  });
  it('the main tour has the stops from the task, in order', () => {
    expect(TOUR_STEPS.map((s) => s.id)).toEqual(['sun', 'chips', 'planet', 'panel', 'handoff', 'tasks', 'waiting', 'help']);
    // prototype "empty app": the stops that need an agent are dropped, the sun stop swaps to its empty copy
    expect(tourSteps(true).map((s) => s.id)).toEqual(['sun', 'chips', 'handoff', 'waiting', 'help']);
    expect(TOUR_STEPS[0]!.empty).toEqual({ title: 'tour.sun.emptyTitle', body: 'tour.sun.emptyBody' });
    // shapes and padding from the prototype: circle sun, circle planet (pad 14), pill badge (pad 8)
    // the spotlight hugs each element (design update): each chip its own pill, the planet + its tag, the panel pad 0
    expect(TOUR_STEPS.find((s) => s.id === 'chips')!.targets[0]).toMatchObject({ parts: '.hx-chip', pad: 3 });
    expect(TOUR_STEPS.find((s) => s.id === 'planet')!.targets[0]).toMatchObject({ find: '@planet', pad: 4 });
    expect(TOUR_STEPS.find((s) => s.id === 'panel')!.targets[0]).toMatchObject({ pad: 0 });
    expect(TOUR_STEPS.find((s) => s.id === 'waiting')!.targets[0]).toMatchObject({ pad: 3 });
  });
  it('onb-6: the panel stop names "Master에게 말하기" only when the panel has that button (dev3-46); the planet names the real rows', () => {
    const panel = TOUR_STEPS.find((s) => s.id === 'panel')!;
    expect(panel.when).toEqual({ has: 'aside.side .ez-talk-btn', body: 'tour.panel.talk' });
    // qa-29 N8: the button the copy names comes first (the arrow aims at it; a phone sheet docks away from it)
    expect(panel.targets[0]).toMatchObject({ find: 'aside.side', pad: 0, first: { sel: '.ez-talk-btn' } });
    expect(ko['tour.panel.talk']).toContain(`**${ko['mc.talk']}**`);
    expect(en['tour.panel.talk']).toContain(`**${en['mc.talk']}**`);
    expect(ko['tour.panel.body']).not.toContain(ko['mc.talk']);
    expect(ko['tour.planet.body']).toContain(ko['af.files']);
    expect(en['tour.planet.body'].toLowerCase()).toContain(en['af.files'].toLowerCase());
  });
});

describe('qa-29 tour fixes', () => {
  it('N8: a phone drops the status-chip stop (its header has no chips); the count follows', () => {
    expect(tourSteps(false, true).map((s) => s.id)).toEqual(['sun', 'planet', 'panel', 'handoff', 'tasks', 'waiting', 'help']);
    expect(tourSteps(true, true).map((s) => s.id)).toEqual(['sun', 'handoff', 'waiting', 'help']);
    expect(tourSteps(false).map((s) => s.id)).toContain('chips');
  });
  it('N8: a part can carry its own padding (the talk button inside the pad-0 panel)', () => {
    const r = { x: 100, y: 100, w: 80, h: 24 };
    expect(holeOfPart({ rect: r, radius: 8, pad: 3 }, 0)).toEqual({ x: 97, y: 97, w: 86, h: 30, r: 11 });
    expect(holeOfPart({ rect: r, radius: 8 }, 0)).toEqual({ x: 100, y: 100, w: 80, h: 24, r: 8 });
  });
  it('N8: a phone sheet docks away from the aimed part (a button near the top → the bottom edge)', () => {
    const panel = { x: 0, y: 60, w: 390, h: 720 };
    const talk = { x: 20, y: 150, w: 130, h: 34 };
    const p = placeBubble(panel, { w: 366, h: 150 }, { w: 390, h: 844 }, { narrow: true, aim: talk });
    expect(p.kind).toBe('sheet-bottom');
    expect(p.y).toBeGreaterThan(talk.y + talk.h);
  });
  it('N9: stop 6 looks for a waiting merge card first (board, chat or gates panel), then the board', () => {
    const tasks = TOUR_STEPS.find((s) => s.id === 'tasks')!;
    expect(tasks.targets[0]!.find).toBe('[data-tip~="merge"]');
    expect(TIP_IDS).toContain('merge');
  });
  it('C1: stop 6 names the real button; stop 8 says sidebar on a laptop and menu on a phone', () => {
    expect(ko['tour.tasks.body']).toContain(`**${ko['tb.approve']}**`);
    expect(en['tour.tasks.body']).toContain(`**${en['tb.approve']}**`);
    expect(ko['tour.tasks.body']).not.toMatch(/merge/);
    const help = TOUR_STEPS.find((s) => s.id === 'help')!;
    expect(help.phoneBody).toBe('tour.help.phone');
    expect(ko['tour.help.body']).toContain('사이드바');
    expect(en['tour.help.body']).toContain('sidebar');
    expect(ko['tour.help.phone']).toContain('메뉴');
    expect(en['tour.help.phone']).toContain('menu');
  });
});
