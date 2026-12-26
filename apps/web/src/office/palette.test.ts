import { describe, expect, it } from 'vitest';
import { AGENT_KINDS } from '@oma/shared';
import { BODY_TYPES, HAIR_COLORS, HAIR_STYLES, hashString, lookFor, OFFICE, OUTFITS, PANTS_COLORS, SHIRT_COLORS, SKIN_TONES, SOURCE_PROPS, STATUS_COLORS, STATUS_LABELS } from './palette.ts';

describe('lookFor', () => {
  it('is deterministic for the same agentId', () => {
    const a = lookFor('cc:7852beb6-9368-4f09-89b7-b9c71b7ffc6a', 'claude-code');
    const b = lookFor('cc:7852beb6-9368-4f09-89b7-b9c71b7ffc6a', 'claude-code');
    expect(a).toEqual(b);
    expect(hashString('abc')).toBe(hashString('abc'));
  });

  it('only uses palette colors', () => {
    for (let i = 0; i < 200; i++) {
      const l = lookFor(`agent-${i}`, 'codex');
      expect(SKIN_TONES).toContain(l.skin);
      expect(HAIR_COLORS).toContain(l.hair);
      expect(SHIRT_COLORS).toContain(l.shirt);
      expect(PANTS_COLORS).toContain(l.pants);
      expect(HAIR_STYLES).toContain(l.hairStyle);
      expect(BODY_TYPES).toContain(l.body);
      expect(OUTFITS).toContain(l.outfit);
      expect(l.rug).toBeGreaterThanOrEqual(0);
      expect(l.rug).toBeLessThan(OFFICE.rugs.length);
    }
  });

  it('has 6+ hair styles, 3 body types and 4 outfits, each fairly common', () => {
    expect(HAIR_STYLES.length).toBeGreaterThanOrEqual(6);
    expect(BODY_TYPES.length).toBe(3);
    expect(OUTFITS).toEqual(['plain', 'stripe', 'hoodie', 'shirt']);
    const n = 2000;
    const looks = Array.from({ length: n }, (_, i) => lookFor(`cc:${i.toString(16)}-session`, 'claude-code'));
    const share = <K extends string>(key: (l: (typeof looks)[number]) => K, values: readonly K[]) => {
      for (const v of values) {
        const k = looks.filter((l) => key(l) === v).length;
        // 고르게: 기대치의 절반 ~ 1.6배
        expect(k, String(v)).toBeGreaterThan(n / values.length / 2);
        expect(k, String(v)).toBeLessThan((n / values.length) * 1.6);
      }
    };
    share((l) => l.hairStyle, HAIR_STYLES);
    share((l) => l.body, BODY_TYPES);
    share((l) => l.outfit, OUTFITS);
  });

  it('no gold hair (a crown should only ever mean the main agent)', () => {
    for (const c of HAIR_COLORS) {
      const r = (c >> 16) & 0xff;
      const g = (c >> 8) & 0xff;
      const b = c & 0xff;
      expect(r > 180 && g > 140 && b < 130, c.toString(16)).toBe(false);
    }
  });

  it('spreads different ids across the palette', () => {
    const looks = Array.from({ length: 200 }, (_, i) => lookFor(`cc:session-${i}`, 'claude-code'));
    expect(new Set(looks.map((l) => l.skin)).size).toBe(SKIN_TONES.length);
    expect(new Set(looks.map((l) => l.hair)).size).toBe(HAIR_COLORS.length);
    expect(new Set(looks.map((l) => l.shirt)).size).toBe(SHIRT_COLORS.length);
    expect(new Set(looks.map((l) => `${l.skin}-${l.hair}-${l.shirt}-${l.hairStyle}-${l.body}-${l.outfit}`)).size).toBeGreaterThan(180);
  });

  it('prop follows the source', () => {
    expect(lookFor('x', 'claude-code').prop).toBe('headset');
    expect(lookFor('x', 'codex').prop).toBe('cap');
    expect(lookFor('x', 'api').prop).toBe('tie');
    expect(lookFor('x', 'ollama').prop).toBe('glasses');
    expect(lookFor('x', 'webhook').prop).toBe(SOURCE_PROPS.webhook);
  });

  it('every status has a color and a label', () => {
    for (const k of AGENT_KINDS) {
      expect(STATUS_COLORS[k]).toBeTypeOf('number');
      expect(STATUS_LABELS[k]).toBeTruthy();
    }
  });
});
