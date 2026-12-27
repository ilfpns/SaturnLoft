import { describe, expect, it } from 'vitest';
import { STATUS_COLORS } from './palette.ts';
import { ICON_GRID, starIconPixels } from './starIcon.ts';
import { STAR_WHITE } from './star.ts';

const key = (px: ReturnType<typeof starIconPixels>) => px.map((p) => `${p.x},${p.y},${p.color},${p.alpha.toFixed(2)}`).join('|');

describe('starIconPixels', () => {
  it('is deterministic and stays inside the grid', () => {
    const a = starIconPixels('claude-code', 'cc:abc', 'tool', false);
    expect(key(a)).toBe(key(starIconPixels('claude-code', 'cc:abc', 'tool', false)));
    for (const p of a) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThan(ICON_GRID);
      expect(p.y).toBeLessThan(ICON_GRID);
      expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
    }
  });

  it('has a white core with the status color cross', () => {
    const px = starIconPixels('codex', 'cx:1', 'waiting-user', false);
    const at = (x: number, y: number) => px.filter((p) => p.x === x && p.y === y).at(-1);
    expect(at(7, 7)?.color).toBe(0xffffff);
    expect(at(6, 7)?.color).toBe(STATUS_COLORS['waiting-user']);
    expect(at(7, 8)?.color).toBe(STATUS_COLORS['waiting-user']);
  });

  it('idle uses the star white like the office sprite', () => {
    const px = starIconPixels('api', 'a:1', 'idle', false);
    expect(px.some((p) => p.x === 8 && p.y === 7 && p.color === STAR_WHITE)).toBe(true);
  });

  it('seed and provider change the satellites', () => {
    const sats = (src: 'claude-code' | 'ollama', id: string) =>
      starIconPixels(src, id, 'tool', false)
        .filter((p) => p.color === STAR_WHITE)
        .map((p) => `${p.x},${p.y}`)
        .sort()
        .join(' ');
    expect(sats('claude-code', 'cc:1')).not.toBe(sats('claude-code', 'cc:2'));
    expect(sats('claude-code', 'x')).not.toBe(sats('ollama', 'x'));
    expect(sats('claude-code', 'cc:1').split(' ').length).toBeGreaterThanOrEqual(3);
  });

  it('master gets the gold ring, others do not', () => {
    const gold = (m: boolean) => starIconPixels('claude-code', 'cc:m', 'thinking', m).filter((p) => p.color === 0xf5c542).length;
    expect(gold(true)).toBeGreaterThan(4);
    expect(gold(false)).toBe(0);
  });

  it('offline is dim: grey core, no aura or links', () => {
    const px = starIconPixels('codex', 'cx:off', 'offline', false);
    expect(px.find((p) => p.x === 7 && p.y === 7 && p.alpha === 1)?.color).toBe(0x8a8fa4);
    for (const p of px.filter((q) => q.color === STAR_WHITE)) expect(p.alpha).toBeLessThan(0.5);
  });
});
