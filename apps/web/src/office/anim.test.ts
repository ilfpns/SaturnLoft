import { describe, expect, it } from 'vitest';
import type { AgentKind } from '@oma/shared';
import { DONE_FLASH_MS, glowLevel, screenFor } from './anim.ts';

const ALL: AgentKind[] = ['online', 'offline', 'idle', 'thinking', 'tool', 'writing', 'waiting-user', 'error', 'done'];

describe('screenFor', () => {
  it('keeps the monitor pattern per status; offline is off', () => {
    for (const s of ALL) expect(screenFor(s, 1000, 0, 0).screen).toBe(s === 'offline' ? 'off' : s);
  });

  it('done shows the check screen briefly, then the idle screen', () => {
    expect(screenFor('done', 1000, 0, 0).screen).toBe('done');
    expect(screenFor('done', DONE_FLASH_MS + 1, 0, 0).screen).toBe('idle');
  });

  it('frames advance with time unless reduced motion', () => {
    expect(screenFor('tool', 0, 0, 0).frame).not.toBe(screenFor('tool', 900, 0, 0).frame);
    expect(screenFor('tool', 0, 0, 0, true).frame).toBe(screenFor('tool', 900, 0, 0, true).frame);
  });

  it('glow is brightest when working and off when vacant', () => {
    expect(glowLevel('tool')).toBe(1);
    expect(glowLevel('idle')).toBeLessThan(glowLevel('thinking'));
    expect(glowLevel('off')).toBe(0);
  });
});
