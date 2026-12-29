import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PRESENCE_TIMEOUT_MS, PresenceController, type PresencePhase } from './presence.ts';
import { Presence, usePresenceProps } from './components/Presence.tsx';
import { GLYPH_PIXELS, Glyph, StatusPill } from './components/ui.tsx';

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
const MOTION = css.slice(css.indexOf('/* ─── 열고 닫기 움직임 (brief-12)'));

/** 블록 본문 (중괄호 짝 맞춤) — 머리 뒤 첫 { … } */
function block(src: string, head: string): string {
  const at = src.indexOf(head);
  expect(at, head).toBeGreaterThanOrEqual(0);
  let depth = 0;
  const start = src.indexOf('{', at);
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start + 1, i);
  }
  throw new Error(`unclosed ${head}`);
}

/** @keyframes 이름 → 본문 */
function keyframes(src: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of src.matchAll(/@keyframes ([\w-]+)/g)) out.set(m[1]!, block(src, m[0]));
  return out;
}

describe('PresenceController (close animation before unmount)', () => {
  let changes: PresencePhase[];
  let ctl: PresenceController;
  beforeEach(() => {
    vi.useFakeTimers();
    changes = [];
    ctl = new PresenceController(true, (p) => changes.push(p));
  });
  afterEach(() => {
    ctl.dispose();
    vi.useRealTimers();
  });

  it('stays mounted as "closing" until animationend, then unmounts', () => {
    ctl.hide();
    expect(ctl.phase).toBe('closing');
    vi.advanceTimersByTime(PRESENCE_TIMEOUT_MS - 1);
    expect(ctl.phase).toBe('closing');
    ctl.done();
    expect(ctl.phase).toBe('gone');
    expect(changes).toEqual(['closing', 'gone']);
    // 늦게 오는 안전 타임아웃은 아무것도 하지 않는다
    vi.advanceTimersByTime(PRESENCE_TIMEOUT_MS);
    expect(changes).toEqual(['closing', 'gone']);
  });

  it('unmounts after the 400ms safety timeout when animationend never fires', () => {
    ctl.hide();
    vi.advanceTimersByTime(399);
    expect(ctl.phase).toBe('closing');
    vi.advanceTimersByTime(1);
    expect(ctl.phase).toBe('gone');
  });

  it('reopening while closing snaps back to open without unmounting', () => {
    ctl.hide();
    vi.advanceTimersByTime(100);
    ctl.show();
    expect(ctl.phase).toBe('open');
    vi.advanceTimersByTime(1000);
    expect(ctl.phase).toBe('open');
    expect(changes).toEqual(['closing', 'open']);
  });

  it('ignores the enter animation end while open and repeated hides while closing', () => {
    ctl.done();
    expect(ctl.phase).toBe('open');
    ctl.hide();
    vi.advanceTimersByTime(300);
    ctl.hide(); // 다시 닫아도 타이머가 늘어나지 않는다
    vi.advanceTimersByTime(100);
    expect(ctl.phase).toBe('gone');
  });

  it('hide(false) unmounts at once (switching to another view)', () => {
    ctl.hide(false);
    expect(ctl.phase).toBe('gone');
    expect(changes).toEqual(['gone']);
  });

  it('starts gone when first rendered hidden', () => {
    const c = new PresenceController(false, () => {});
    expect(c.phase).toBe('gone');
    c.done();
    expect(c.phase).toBe('gone');
  });
});

describe('<Presence>', () => {
  function Box({ text }: { text: string }) {
    return createElement('div', { className: 'toast', ...usePresenceProps() }, text);
  }
  it('renders the child with data-state="open" while there is a value', () => {
    const out = renderToStaticMarkup(createElement(Presence<string>, { value: 'hi', children: (v: string) => createElement(Box, { text: v }) }));
    expect(out).toBe('<div class="toast" data-state="open">hi</div>');
  });
  it('renders nothing without a value', () => {
    expect(renderToStaticMarkup(createElement(Presence<string>, { value: null, children: (v: string) => createElement(Box, { text: v }) }))).toBe('');
  });
  it('outside a Presence the element is simply open (enter motion still plays)', () => {
    expect(renderToStaticMarkup(createElement(Box, { text: 'x' }))).toContain('data-state="open"');
  });
});

describe('motion CSS (brief-12)', () => {
  it('defines the motion tokens — exits are shorter than entries', () => {
    const root = block(MOTION, ':root');
    expect(root).toContain('--ease-out: cubic-bezier(0.16, 1, 0.3, 1)');
    expect(root).toContain('--ease-in: cubic-bezier(0.4, 0, 0.9, 0.5)');
    const ms = (k: string) => Number(new RegExp(`${k}: (\\d+)ms`).exec(root)?.[1]);
    for (const [inK, outK] of [
      ['--d-panel-in', '--d-panel-out'],
      ['--d-modal-in', '--d-modal-out'],
      ['--d-pop-in', '--d-pop-out'],
    ] as const) {
      expect(ms(inK)).toBeLessThanOrEqual(400);
      expect(ms(outK)).toBeLessThan(ms(inK));
    }
  });

  it('keyframes only move transform / opacity (scrim: background colour) — no layout, no blur', () => {
    const kf = keyframes(MOTION);
    expect(kf.size).toBeGreaterThan(8);
    for (const [name, body] of kf) {
      const props = [...body.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]);
      // stroke-dashoffset: 블록 보기 선 흐름 (brief-13 §3-3, SVG 점선만 — 배치 변화 없음)
      // brief-30 §22: the dashboard cards unroll with clip-path (paint only, no layout)
      for (const p of props) expect(['opacity', 'transform', 'background-color', ...(name === 'wire-flow' ? ['stroke-dashoffset'] : []), ...(name === 'dh-unroll' ? ['clip-path'] : [])], `${name}: ${p}`).toContain(p);
      // 오버슈트·블러 없음. 예외: 확인 필요 숫자 칩이 새 항목 때 한 번 1.15로 커졌다 돌아온다 (brief-19, 400ms·반복 없음)
      // brief-27 §3-6: the universe status chips pop once when a project opens (1.04 · tile 1.15, no repeat)
      if (name === 'hx-drop' || name === 'hx-pop') expect(body, name).not.toMatch(/blur|scale\(1\.[2-9]|scale\([2-9]/);
      else if (name !== 'attn-bump') expect(body, name).not.toMatch(/blur|scale\(1\.[0-9]|scale\([2-9]/);
      else expect(body, name).not.toMatch(/blur|scale\(1\.[2-9]|scale\([2-9]/);
    }
  });

  it('will-change only while animating, never on the resting panel', () => {
    for (const m of MOTION.matchAll(/([^{}]+)\{[^{}]*will-change/g)) expect(m[1]).toMatch(/data-enter='enter'|data-state='closing'/);
  });

  it('reduced motion = opacity only (120ms), no stagger / slide / blinking dots', () => {
    const rm = block(MOTION, '@media (prefers-reduced-motion: reduce)');
    const kf = keyframes(MOTION);
    const used = [...rm.matchAll(/animation:\s*([\w-]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) {
      if (name === 'none') continue;
      expect(['m-fade-in', 'm-fade-out']).toContain(name);
      expect(kf.get(name)).toMatch(/^\s*(from|to) \{\s*opacity: 0;\s*\}\s*$/);
    }
    expect(rm).toMatch(/120ms/);
    expect(rm).toMatch(/\.panel-body > \*[\s\S]*animation: none !important/);
    expect(rm).toContain('.glyph.g-live rect');
    // 들어오기·나가기 모두 덮는다
    // (예전 TopBar 메뉴 `.nav-menu`는 brief-13에서 없어져 CSS도 지웠다)
    for (const sel of ["[data-state='open']", "[data-state='closing']", '.act-toast']) expect(rm).toContain(sel);
  });
});

describe('pixel status glyphs (brief-12 §3-9)', () => {
  it('every glyph is crisp 16×16 SVG, aria-hidden, in the ink colour', () => {
    for (const name of Object.keys(GLYPH_PIXELS) as (keyof typeof GLYPH_PIXELS)[]) {
      const out = renderToStaticMarkup(createElement(Glyph, { name }));
      expect(out).toMatch(/^<svg class="glyph g-\w+" viewBox="0 0 16 16" fill="#07080d" shape-rendering="crispEdges" aria-hidden="true"/);
      for (const [x, y, w, h] of GLYPH_PIXELS[name]) {
        expect(x >= 0 && y >= 0 && x + w <= 16 && y + h <= 16, `${name} in grid`).toBe(true);
      }
    }
  });
  it('"thinking" = three 3×3 dots at mid height (not a baseline dash)', () => {
    const dots = GLYPH_PIXELS.think;
    expect(dots).toHaveLength(3);
    for (const [, y, w, h] of dots) expect([y, w, h]).toEqual([7, 3, 3]);
    expect(dots.map(([x]) => x)).toEqual([2, 6.5, 11]);
  });
  it('"done" is a 2px-thick classic check of 2×2 steps (not a squiggle)', () => {
    expect(GLYPH_PIXELS.done).toEqual([
      [3, 7, 2, 2],
      [4, 8, 2, 2],
      [5, 9, 2, 2],
      [6, 10, 2, 2],
      [7, 9, 2, 2],
      [8, 8, 2, 2],
      [9, 7, 2, 2],
      [10, 6, 2, 2],
      [11, 5, 2, 2],
    ]);
    // 토스트 "ok" 점도 같은 모양
    const ok = block(css.slice(css.lastIndexOf('/* 토스트: 앞에 상태 점')), '.toast.ok::before');
    for (const [x, y] of GLYPH_PIXELS.done) expect(ok).toContain(`x='${x}' y='${y}' width='2' height='2'`);
  });
  it('the timeline "not yet" dot is one centred 3×3 square', () => {
    expect(GLYPH_PIXELS.dot).toEqual([[6.5, 6.5, 3, 3]]);
  });
  it('pills carry an SVG glyph, never a font character', () => {
    const out = renderToStaticMarkup(createElement(StatusPill, { tone: 'think', children: '생각 중' }));
    expect(out).toContain('<svg class="glyph g-think"');
    expect(out).not.toMatch(/<i\b|…/);
    expect(renderToStaticMarkup(createElement(StatusPill, { tone: 'think', live: true, children: 'x' }))).toContain('g-think g-live');
  });
  it('toast dots use the same pixel SVGs (no font glyph content)', () => {
    const toastCss = css.slice(css.lastIndexOf('/* 토스트: 앞에 상태 점'));
    for (const k of ['.toast::before', '.toast.ok::before', '.toast.warn::before', '.toast.err::before']) {
      const b = block(toastCss, k);
      expect(b).toContain('data:image/svg+xml');
      expect(b).toContain("shape-rendering='crispEdges'");
    }
  });
});
