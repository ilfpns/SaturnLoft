import { describe, expect, it } from 'vitest';
import { AGENT_KINDS } from '@oma/shared';
import { HAIR_COLORS, hashString, lookFor, SHIRT_COLORS, SKIN_TONES, SOURCE_PROPS, STATUS_COLORS, STATUS_LABELS } from './palette.ts';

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
      expect([0, 1, 2]).toContain(l.hairStyle);
    }
  });

  it('spreads different ids across the palette', () => {
    const looks = Array.from({ length: 200 }, (_, i) => lookFor(`cc:session-${i}`, 'claude-code'));
    expect(new Set(looks.map((l) => l.skin)).size).toBe(SKIN_TONES.length);
    expect(new Set(looks.map((l) => l.hair)).size).toBe(HAIR_COLORS.length);
    expect(new Set(looks.map((l) => l.shirt)).size).toBe(SHIRT_COLORS.length);
    expect(new Set(looks.map((l) => `${l.skin}-${l.hair}-${l.shirt}-${l.hairStyle}`)).size).toBeGreaterThan(120);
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
