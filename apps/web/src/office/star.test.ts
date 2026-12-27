import { describe, expect, it } from 'vitest';
import type { AgentKind, AgentSource } from '@oma/shared';
import { STATUS_COLORS } from './palette.ts';
import {
  constellation,
  FADE_MS,
  fadeAlpha,
  familyFor,
  glowLevel,
  isResting,
  poseFor,
  poseFrame,
  satellites,
  starShape,
  breathSpeed,
  SLEEP_AFTER_MS,
  starColor,
  starSeed,
  STAR_WHITE,
  type StarFamily,
} from './star.ts';

const SOURCES: AgentSource[] = ['claude-code', 'codex', 'api', 'ollama', 'webhook', 'mcp'];

/** 두 위성별 배열이 같은 모양인가 */
const same = (a: { x: number; y: number }[], b: { x: number; y: number }[]) => a.length === b.length && a.every((p, i) => p.x === b[i]!.x && p.y === b[i]!.y);

/** 삼각 계열: 별자리의 변이 i→i+1 띠 + i→i+2 대각선으로 이루어지고, 점이 지그재그 (삼각형이 있다) */
function hasTriangle(kind: StarFamily, seed: number): boolean {
  const c = constellation(kind, seed);
  const set = new Set(c.edges.map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`));
  for (let i = 0; i + 2 < c.pts.length; i++) if (set.has(`${i}-${i + 1}`) && set.has(`${i + 1}-${i + 2}`) && set.has(`${i}-${i + 2}`)) return true;
  return false;
}

describe('provider → satellite family', () => {
  it('maps each provider to its layout rule', () => {
    expect(SOURCES.map(familyFor)).toEqual(['tri', 'grid', 'chain', 'ring', 'hub', 'hub']);
  });

  it('ring family closes the loop; hub family has every spoke on the center', () => {
    for (let s = 1; s < 20; s++) {
      const r = constellation('ring', s);
      expect(r.edges.length).toBe(r.pts.length);
      const h = constellation('hub', s);
      expect(h.core).toBe(0);
      expect(h.edges.filter(([a]) => a === 0).length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('session seed', () => {
  it('is deterministic per agentId', () => {
    expect(starSeed('abc')).toBe(starSeed('abc'));
    expect(satellites('tri', starSeed('abc'))).toEqual(satellites('tri', starSeed('abc')));
  });

  it('3 claude-code sessions → 3 distinct shapes, all in the triangle family', () => {
    const ids = ['session-a1', 'session-b2', 'session-c3'];
    const shapes = ids.map((id) => satellites(familyFor('claude-code'), starSeed(id)));
    expect(same(shapes[0]!, shapes[1]!)).toBe(false);
    expect(same(shapes[1]!, shapes[2]!)).toBe(false);
    expect(same(shapes[0]!, shapes[2]!)).toBe(false);
    for (const id of ids) expect(hasTriangle('tri', starSeed(id))).toBe(true);
  });

  it('R1: up to 4 nearest stars, proportions kept (only shrunk to 13 px, ×0.85 vertical), brightness 0.55–1', () => {
    for (const kind of ['tri', 'grid', 'chain', 'ring', 'hub'] as const) {
      for (let s = 1; s < 40; s++) {
        const c = constellation(kind, s);
        const core = c.pts[c.core]!;
        const { sats } = starShape(kind, s);
        expect(sats.length).toBeGreaterThan(0);
        expect(sats.length).toBeLessThanOrEqual(4);
        const ks = new Set<string>();
        for (const q of sats) {
          expect(Math.hypot(q.x, q.y / 0.85)).toBeLessThanOrEqual(13 + 1e-9);
          expect(q.mag).toBeGreaterThanOrEqual(0.55);
          expect(q.mag).toBeLessThanOrEqual(1);
          // 같은 배율 k로 줄였는지: 원래 별자리 점(밝기로 찾는다)과 방향이 같고 비율이 모두 같다
          const i = c.mag.findIndex((m, j) => j !== c.core && m === q.mag);
          const src = c.pts[i]!;
          expect(Math.abs((src[0] - core[0]) * (q.y / 0.85) - (src[1] - core[1]) * q.x)).toBeLessThan(1e-6);
          const d = Math.hypot(src[0] - core[0], src[1] - core[1]);
          if (d > 0) ks.add((Math.hypot(q.x, q.y / 0.85) / d).toFixed(6));
        }
        expect(ks.size).toBeLessThanOrEqual(1);
      }
    }
  });

  it('R1: links follow the family edges; every satellite is linked', () => {
    let triInner = 0;
    for (let s = 1; s < 40; s++) {
      for (const kind of ['tri', 'grid', 'chain', 'ring', 'hub'] as const) {
        const { sats, edges } = starShape(kind, s);
        for (const [a, b] of edges) {
          expect(a).toBeGreaterThanOrEqual(-1);
          expect(b).toBeLessThan(sats.length);
        }
        sats.forEach((_, j) => expect(edges.some((e) => e[0] === j || e[1] === j)).toBe(true));
        // 방사형(webhook/mcp)은 모든 살이 중심별에서 나온다
        if (kind === 'hub') expect(edges.some((e) => e.includes(-1))).toBe(true);
        if (kind === 'tri' && edges.some(([a, b]) => a >= 0 && b >= 0)) triInner++;
      }
    }
    // 삼각 계열은 위성별끼리도 잇는다 (부채꼴이 아니다)
    expect(triInner).toBeGreaterThan(30);
  });

  it('five providers draw different shapes for the same agent id', () => {
    const shapes = (['tri', 'grid', 'chain', 'ring', 'hub'] as const).map((k) => JSON.stringify(starShape(k, starSeed('same-id'))));
    expect(new Set(shapes).size).toBe(5);
  });
});

describe('colors', () => {
  it('uses STATUS_COLORS, except resting stars glow white', () => {
    expect(starColor('thinking')).toBe(STATUS_COLORS.thinking);
    expect(starColor('error')).toBe(STATUS_COLORS.error);
    expect(starColor('idle')).toBe(STAR_WHITE);
  });
});

describe('pose selection', () => {
  it('work → type, waiting → raise, error → error, rest → sit, long rest → sleep', () => {
    const cases: [AgentKind, number, string][] = [
      ['thinking', 0, 'type'],
      ['tool', 0, 'type'],
      ['writing', 0, 'type'],
      ['waiting-user', 0, 'raise'],
      ['error', 0, 'error'],
      ['idle', 0, 'sit'],
      ['online', 0, 'sit'],
      ['done', 0, 'sit'],
      ['idle', SLEEP_AFTER_MS, 'sleep'],
      ['done', SLEEP_AFTER_MS + 1, 'sleep'],
    ];
    for (const [s, ms, pose] of cases) expect(poseFor(s, ms)).toBe(pose);
    expect(isResting('idle') && isResting('online') && isResting('done')).toBe(true);
    expect(isResting('waiting-user') || isResting('error') || isResting('tool')).toBe(false);
  });

  const base = satellites('tri', 12345);

  it('type flattens satellites below the core; raise lifts satellite 1 by 18 px', () => {
    const f = poseFrame(base, 'type', 'tool', 0, 1, true);
    for (const q of f.sats) expect(q.y).toBeGreaterThanOrEqual(-10);
    const r = poseFrame(base, 'raise', 'waiting-user', 0, 1, true);
    expect(r.sats[0]).toMatchObject({ x: 7, y: -18 });
  });

  it('sit/sleep spread sideways and hide the shadow; standing poses keep it', () => {
    const sit = poseFrame(base, 'sit', 'idle', 0, 1, true);
    expect(sit.shadow).toBe(false);
    expect(poseFrame(base, 'type', 'tool', 0, 1, true).shadow).toBe(true);
    expect(poseFrame(base, 'walk', 'idle', 0, 1, true).shadow).toBe(true);
  });

  it('secondary signals: ? for waiting, ! for error, z for sleep (not color only)', () => {
    expect(poseFrame(base, 'raise', 'waiting-user', 0, 1, false).glyph).toBe('?');
    expect(poseFrame(base, 'error', 'error', 0, 1, false).glyph).toBe('!');
    expect(poseFrame(base, 'sleep', 'idle', 0, 1, false).glyph).toBe('z');
    expect(poseFrame(base, 'type', 'tool', 0, 1, false).glyph).toBeNull();
  });

  it('walking drags the satellites behind the direction of travel', () => {
    const right = poseFrame(base, 'walk', 'idle', 0, 1, true, 1);
    const left = poseFrame(base, 'walk', 'idle', 0, 1, true, -1);
    const avg = (f: typeof right) => f.sats.reduce((n, q) => n + q.x, 0) / f.sats.length;
    expect(avg(right)).toBeLessThan(avg(left));
  });
});

describe('reduced motion', () => {
  const base = satellites('grid', 777);

  it('no jitter, no blink, no breathing (fixed 0.6 glow), ? always visible', () => {
    const times = [0, 0.37, 1.1, 2.9, 5.5];
    for (const pose of ['type', 'error', 'sit', 'raise'] as const) {
      const status: AgentKind = pose === 'type' ? 'tool' : pose === 'error' ? 'error' : pose === 'raise' ? 'waiting-user' : 'idle';
      const frames = times.map((t) => poseFrame(base, pose, status, t, 9, true));
      for (const f of frames) {
        expect(f).toEqual(frames[0]);
        expect(f.glow).toBe(0.6);
        expect(f.bob).toBe(0);
        expect(f.sats.some((q) => q.blink)).toBe(false);
      }
      if (pose === 'raise') expect(frames.every((f) => f.glyph === '?')).toBe(true);
      if (pose === 'error') expect(frames.every((f) => f.glyph === '!')).toBe(true);
    }
  });

  it('with motion: breathing follows 0.35 + 0.4·(0.5+0.5·sin), the ? blinks', () => {
    const levels = [0, 0.5, 1, 1.5, 2].map((t) => glowLevel('type', t, 0, false));
    for (const g of levels) {
      expect(g).toBeGreaterThanOrEqual(0.35);
      expect(g).toBeLessThanOrEqual(0.75);
    }
    expect(new Set(levels).size).toBeGreaterThan(1);
    const glyphs = new Set([0, 0.5, 1, 1.5, 2].map((t) => poseFrame(base, 'raise', 'waiting-user', t, 1, false).glyph));
    expect(glyphs).toEqual(new Set(['?', null]));
  });

  it('moving = 150 ms fade: out at the old place, in at the new one', () => {
    expect(fadeAlpha(0)).toEqual({ alpha: 1, atTarget: false });
    expect(fadeAlpha(FADE_MS / 4).alpha).toBeCloseTo(0.5);
    expect(fadeAlpha(FADE_MS / 2)).toEqual({ alpha: 0, atTarget: true });
    expect(fadeAlpha(FADE_MS)).toEqual({ alpha: 1, atTarget: true });
  });
});

describe('dock pose and calm motion (brief-3 §3-5, §3-7)', () => {
  const base = satellites('ring', 7);

  it('dock: satellites circle the core in a flat ring (±10 × ±3), no floor shadow', () => {
    for (const t of [0, 1.3, 7]) {
      const f = poseFrame(base, 'dock', 'idle', t, 3, false);
      expect(f.shadow).toBe(false);
      for (const q of f.sats) {
        expect(Math.abs(q.x)).toBeLessThanOrEqual(10);
        expect(Math.abs(q.y)).toBeLessThanOrEqual(3);
      }
    }
    expect(poseFrame(base, 'dock', 'idle', 0, 3, false).sats).not.toEqual(poseFrame(base, 'dock', 'idle', 4, 3, false).sats);
    expect(poseFrame(base, 'dock', 'idle', 0, 3, true).sats).toEqual(poseFrame(base, 'dock', 'idle', 4, 3, true).sats);
  });

  it('breathing speeds: work 1.8 / rest 0.9 / sleep 0.5', () => {
    expect(breathSpeed('type')).toBe(1.8);
    expect(breathSpeed('dock')).toBe(0.9);
    expect(breathSpeed('sit')).toBe(0.9);
    expect(breathSpeed('sleep')).toBe(0.5);
  });

  it('type keeps satellites inside x ±12, y −10..+6 so they never reach the monitor', () => {
    for (const kind of ['tri', 'grid', 'chain', 'ring', 'hub'] as const)
      for (let s = 1; s < 30; s++)
        for (const t of [0, 0.4, 2.2]) {
          const f = poseFrame(satellites(kind, s), 'type', 'tool', t, s, false);
          for (const q of f.sats) {
            expect(Math.abs(q.x)).toBeLessThanOrEqual(12);
            expect(q.y).toBeGreaterThanOrEqual(-10);
            expect(q.y).toBeLessThanOrEqual(6);
          }
        }
  });
});
