// app-4: the Universe draws less while nothing moves, spinning planets redraw per half pixel, the pixel buffer uploads
// only what changed
import { describe, expect, it, vi } from 'vitest';
import { FPS_REDUCED, FPS_STEADY, FPS_UNFOCUSED, frameInterval } from './renderer.ts';
import { boxEmpty, boxUnion, PixBuf, spinQuantum, spinStep } from './pixels.ts';

describe('frameInterval', () => {
  it('draws every frame while something moves', () => {
    expect(frameInterval({ moving: true, focused: true, reduced: false })).toBe(0);
    expect(frameInterval({ moving: true, focused: false, reduced: true })).toBe(0);
  });

  it('steady 30 fps focused, 12 fps unfocused, 4 fps under reduced motion', () => {
    expect(frameInterval({ moving: false, focused: true, reduced: false })).toBeCloseTo(1000 / FPS_STEADY);
    expect(frameInterval({ moving: false, focused: false, reduced: false })).toBeCloseTo(1000 / FPS_UNFOCUSED);
    expect(frameInterval({ moving: false, focused: true, reduced: true })).toBeCloseTo(1000 / FPS_REDUCED);
    expect([FPS_STEADY, FPS_UNFOCUSED, FPS_REDUCED]).toEqual([30, 12, 4]);
  });
});

describe('spin quantization', () => {
  it('steps by half a pixel at the equator', () => {
    expect(spinStep(10)).toBeCloseTo(0.05);
    expect(spinStep(0)).toBe(0.5);
  });

  it('a slow spin keeps the same step for several frames', () => {
    const ri = 12;
    // spin speed in the renderer: 0.2 rad/s; 30 frames = 1 s
    const steps = new Set(Array.from({ length: 30 }, (_, i) => spinQuantum(0.2 * (i / 30), ri)));
    expect(steps.size).toBeGreaterThan(1);
    expect(steps.size).toBeLessThanOrEqual(6);
  });
});

const fakeCtx = () => {
  const put = vi.fn();
  const ctx = {
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: put,
  } as unknown as CanvasRenderingContext2D;
  return { ctx, put };
};

describe('PixBuf dirty rectangle', () => {
  it('box helpers', () => {
    expect(boxEmpty({ x0: Infinity, y0: Infinity, x1: -1, y1: -1 })).toBe(true);
    expect(boxUnion({ x0: 1, y0: 2, x1: 3, y1: 4 }, { x0: 0, y0: 5, x1: 2, y1: 6 })).toEqual({ x0: 0, y0: 2, x1: 3, y1: 6 });
  });

  it('uploads only the touched area, and last frame’s area to erase it', () => {
    const { ctx, put } = fakeCtx();
    const b = new PixBuf(ctx);
    b.resize(100, 50);
    b.clear();
    b.plot(10, 5, [255, 0, 0], 1);
    b.plot(12, 7, [255, 0, 0], 1);
    b.put();
    expect(put).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 10, 5, 3, 3);
    // next frame draws elsewhere: the old pixels are cleared in the buffer and the upload covers both areas
    b.clear();
    expect(b.data[(5 * 100 + 10) * 4 + 3]).toBe(0);
    b.plot(40, 20, [0, 255, 0], 1);
    b.put();
    expect(put).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 10, 5, 31, 16);
    // then nothing drawn: one more upload erases the last pixels, after that none at all
    b.clear();
    b.put();
    expect(put).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 40, 20, 1, 1);
    const n = put.mock.calls.length;
    b.clear();
    b.put();
    expect(put.mock.calls.length).toBe(n);
  });

  it('ignores off-buffer and invisible plots for the box', () => {
    const { ctx, put } = fakeCtx();
    const b = new PixBuf(ctx);
    b.resize(10, 10);
    b.clear();
    b.plot(-1, 3, [1, 2, 3], 1);
    b.plot(3, 3, [1, 2, 3], 0);
    b.plot(3, 3, [1, 2, 3], Number.NaN);
    b.put();
    expect(put).not.toHaveBeenCalled();
  });

  it('blends the same as before (alpha over transparent, then over itself)', () => {
    const { ctx } = fakeCtx();
    const b = new PixBuf(ctx);
    b.resize(4, 4);
    b.clear();
    b.plot(1, 1, [200, 100, 50], 0.5);
    const i = (1 * 4 + 1) * 4;
    expect([...b.data.slice(i, i + 4)]).toEqual([200, 100, 50, 128]);
    b.plot(1, 1, [0, 0, 0], 1);
    expect([...b.data.slice(i, i + 4)]).toEqual([0, 0, 0, 255]);
  });
});
