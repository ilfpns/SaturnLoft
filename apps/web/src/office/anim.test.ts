import { describe, expect, it } from 'vitest';
import { AGENT_KINDS } from '@oma/shared';
import { DONE_FLASH_MS, visualFor } from './anim.ts';

describe('visualFor', () => {
  it('handles every status', () => {
    for (const k of AGENT_KINDS) expect(visualFor(k, 1000, 0, 0)).toBeTruthy();
  });

  it('offline: no character, monitor off', () => {
    expect(visualFor('offline', 5000, 0, 0)).toMatchObject({ present: false, screen: 'off' });
  });

  it('waiting-user stands up with a question bubble', () => {
    const v = visualFor('waiting-user', 5000, 0, 0);
    expect(v.rise).toBeGreaterThan(0);
    expect(v.bubble).toBe('question');
    expect(['raise', 'wave']).toContain(v.pose.arms);
  });

  it('tool alternates typing arms', () => {
    const arms = new Set([0, 150, 300, 450].map((t) => visualFor('tool', t, 0, 0).pose.arms));
    expect(arms).toEqual(new Set(['typeA', 'typeB']));
  });

  it('thinking cycles dots', () => {
    const bubbles = new Set([0, 350, 700, 1050].map((t) => visualFor('thinking', t, 0, 0).bubble));
    expect(bubbles).toEqual(new Set(['dots0', 'dots1', 'dots2', 'dots3']));
  });

  it('error shakes with a bang bubble', () => {
    const xs = new Set([0, 90, 180, 270].map((t) => visualFor('error', t, 0, 0).shakeX));
    expect(xs).toEqual(new Set([0, 1, -1]));
    expect(visualFor('error', 0, 0, 0).bubble).toBe('bang');
  });

  it('done flashes a check, then looks idle', () => {
    expect(visualFor('done', 500, 0, 0).bubble).toMatch(/^check/);
    const later = visualFor('done', DONE_FLASH_MS + 10, 0, 0);
    expect(later.bubble).toBe('none');
    expect(later.screen).toBe('idle');
  });

  it('idle breathes and sometimes yawns', () => {
    const bobs = new Set([0, 900].map((t) => visualFor('idle', t + 2000, 0, 0).pose.bob));
    expect(bobs).toEqual(new Set([0, 1]));
    expect(visualFor('idle', 100, 0, 0).pose.yawn).toBe(true);
    expect(visualFor('idle', 5000, 0, 0).pose.yawn).toBe(false);
  });
});
