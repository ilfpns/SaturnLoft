import { describe, expect, it } from 'vitest';
import { AGENT_KINDS } from '@oma/shared';
import { canTakeBreak, DONE_FLASH_MS, TRANSITION_MS, visualFor } from './anim.ts';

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

  it('tool moves typing hands through A → C → B → C', () => {
    const arms = [1000, 1120, 1240, 1360].map((t) => visualFor('tool', t, 0, 0).pose.arms);
    expect(new Set(arms)).toEqual(new Set(['typeA', 'typeB', 'typeC']));
  });

  it('thinking rests the chin, error clutches the head, done stretches', () => {
    expect(visualFor('thinking', 5000, 0, 0).pose.arms).toBe('chin');
    expect(visualFor('error', 5000, 0, 0).pose).toMatchObject({ arms: 'clutch', face: 'worried' });
    expect(visualFor('done', 500, 0, 0).pose).toMatchObject({ arms: 'stretch', face: 'happy' });
  });

  it('shows a short transition frame right after a status change', () => {
    const v = visualFor('waiting-user', 1000 + TRANSITION_MS / 2, 1000, 0);
    expect(v.pose).toMatchObject({ arms: 'rest', face: 'blink' });
    expect(v.rise).toBe(2); // 반쯤 일어남
    expect(v.bubble).toBe('none');
    expect(visualFor('waiting-user', 1000 + TRANSITION_MS, 1000, 0).rise).toBe(4);
  });

  it('blinks now and then', () => {
    const faces = new Set(Array.from({ length: 100 }, (_, i) => visualFor('online', 20_000 + i * 50, 0, 0).pose.face));
    expect(faces).toEqual(new Set(['neutral', 'blink']));
  });

  it('thinking cycles dots', () => {
    const bubbles = new Set([1400, 1750, 2100, 2450].map((t) => visualFor('thinking', t, 0, 0).bubble));
    expect(bubbles).toEqual(new Set(['dots0', 'dots1', 'dots2', 'dots3']));
  });

  it('error shakes in bursts with a bang bubble', () => {
    const xs = new Set([10_000, 10_090, 10_180, 10_270].map((t) => visualFor('error', t, 0, 0).shakeX));
    expect(xs).toEqual(new Set([0, 1, -1]));
    expect(visualFor('error', 10_000, 0, 0).bubble).toBe('bang');
    expect(visualFor('error', 11_000, 0, 0).shakeX).toBe(0); // 쉬는 구간
  });

  it('done flashes a check, then looks idle', () => {
    expect(visualFor('done', 500, 0, 0).bubble).toMatch(/^check/);
    const later = visualFor('done', DONE_FLASH_MS + 10, 0, 0);
    expect(later.bubble).toBe('none');
    expect(later.screen).toBe('idle');
  });

  it('idle breathes and sometimes yawns behind a hand', () => {
    const bobs = new Set([0, 900].map((t) => visualFor('idle', t + 2000, 0, 0).pose.bob));
    expect(bobs).toEqual(new Set([0, 1]));
    expect(visualFor('idle', 12_100, 0, 0).pose).toMatchObject({ arms: 'yawn', face: 'yawn' });
    expect(visualFor('idle', 5000, 0, 0).pose.arms).toBe('rest');
  });

  it('reduced motion: static poses, no shake, no wave, no blink', () => {
    for (const k of ['idle', 'online', 'thinking', 'tool', 'writing', 'waiting-user', 'error'] as const) {
      const frames = Array.from({ length: 60 }, (_, i) => visualFor(k, 20_000 + i * 97, 0, 0, true));
      const keys = new Set(frames.map((v) => JSON.stringify([v.pose, v.shakeX, v.bubble, v.bubbleBob, v.rise, v.screenFrame])));
      expect(keys.size, k).toBe(1);
    }
    expect(visualFor('waiting-user', 20_000, 0, 0, true).pose.arms).toBe('raise');
    expect(visualFor('error', 20_000, 0, 0, true).shakeX).toBe(0);
    // 전환 프레임도 없다
    expect(visualFor('tool', 1050, 1000, 0, true).pose.arms).toBe('typeC');
  });

  it('only idle (or a finished done) may take a coffee break', () => {
    expect(canTakeBreak('idle', 0, 0)).toBe(true);
    expect(canTakeBreak('done', 100, 0)).toBe(false);
    expect(canTakeBreak('done', DONE_FLASH_MS, 0)).toBe(true);
    for (const k of ['tool', 'thinking', 'writing', 'waiting-user', 'error', 'offline', 'online'] as const) expect(canTakeBreak(k, 99_999, 0)).toBe(false);
  });
});
