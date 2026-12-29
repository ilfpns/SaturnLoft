import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Brand, ConnStatus } from './components/Brand.tsx';

describe('header brand', () => {
  it('renders the 16px Saturn mark (currentColor) before the uppercase name', () => {
    const html = renderToStaticMarkup(createElement(Brand));
    expect(html).toContain('viewBox="0 0 16 16"');
    expect(html).toContain('fill="currentColor"');
    expect(html.indexOf('brand-mark')).toBeLessThan(html.indexOf('SATURNLOFT'));
  });

  it('shows "다시 연결하는 중" text only when disconnected and keeps the title', () => {
    const off = renderToStaticMarkup(createElement(ConnStatus, { connected: false }));
    expect(off).toContain('다시 연결하는 중</span>');
    expect(off).toContain('title="서버와 연결이 끊겼어요\u00a0· 다시 연결하는 중"');
    const on = renderToStaticMarkup(createElement(ConnStatus, { connected: true }));
    expect(on).not.toContain('conn-text');
    expect(on).toContain('title="서버와 연결됐어요"');
  });
});
