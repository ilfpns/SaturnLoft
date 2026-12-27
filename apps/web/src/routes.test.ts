import { describe, expect, it, vi } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isChunkLoadError, retryableLazy, RouteBoundary } from './routes.tsx';

const View = () => createElement('div', null, 'view');

describe('retryableLazy', () => {
  it('keeps the same lazy component until a load fails, then reset() makes a new one', async () => {
    let fail = true;
    const load = vi.fn(async () => {
      if (fail) throw new TypeError('Failed to fetch dynamically imported module: /assets/Lobby-x.js');
      return { default: View };
    });
    const r = retryableLazy(load);
    const first = r.get();
    expect(r.reset()).toBe(false); // 아직 실패한 적 없음 → 그대로
    expect(r.get()).toBe(first);

    await r.preload(); // 서버가 꺼져 있어 실패 (preload는 오류를 삼킨다)
    expect(load).toHaveBeenCalledTimes(1);
    expect(r.reset()).toBe(true);
    const second = r.get();
    expect(second).not.toBe(first);

    fail = false;
    await r.preload();
    expect(r.reset()).toBe(false);
    expect(r.get()).toBe(second);
  });
});

describe('isChunkLoadError', () => {
  it.each([
    [new TypeError('Failed to fetch dynamically imported module: http://127.0.0.1:4317/assets/Connections-a1.js'), true],
    [new TypeError('Importing a module script failed.'), true],
    [new Error('error loading dynamically imported module'), true],
    [Object.assign(new Error('x'), { name: 'ChunkLoadError' }), true],
    [new Error('Cannot read properties of undefined'), false],
    ['Failed to fetch', false],
  ])('%s → %s', (err, expected) => expect(isChunkLoadError(err)).toBe(expected));
});

describe('RouteBoundary', () => {
  const boundary = (connected: boolean, error: Error | null) => {
    const b = new RouteBoundary({ connected, onRetry: () => {}, resetKey: 'dashboard', children: createElement('p', null, 'child') });
    b.state = { error };
    return b;
  };
  const chunkErr = new TypeError('Failed to fetch dynamically imported module: /assets/Dashboard-x.js');

  it('renders children without an error', () => {
    expect(renderToStaticMarkup(boundary(true, null).render() as ReactElement)).toBe('<p>child</p>');
  });
  it('shows an in-place notice (no app-wide error screen) while disconnected', () => {
    const html = renderToStaticMarkup(boundary(false, chunkErr).render() as ReactElement);
    expect(html).toContain('route-offline');
    expect(html).not.toContain('error-fallback');
    expect(html).not.toContain('<button');
  });
  it('offers retry/reload when the chunk fails while connected', () => {
    const html = renderToStaticMarkup(boundary(true, chunkErr).render() as ReactElement);
    expect(html.match(/<button/g)).toHaveLength(2);
  });
  it('rethrows other errors to the app-wide boundary', () => {
    expect(() => boundary(true, new Error('boom')).render()).toThrow('boom');
  });
  it('retries when the connection comes back or the view changes', () => {
    const onRetry = vi.fn();
    const b = new RouteBoundary({ connected: true, onRetry, resetKey: 'dashboard', children: null });
    b.state = { error: chunkErr };
    b.setState = vi.fn() as typeof b.setState;
    b.componentDidUpdate({ connected: false, onRetry, resetKey: 'dashboard', children: null });
    expect(onRetry).toHaveBeenCalledTimes(1);
    b.componentDidUpdate({ connected: true, onRetry, resetKey: 'graph', children: null });
    expect(onRetry).toHaveBeenCalledTimes(2);
    b.componentDidUpdate({ connected: true, onRetry, resetKey: 'dashboard', children: null });
    expect(onRetry).toHaveBeenCalledTimes(2);
  });
});
