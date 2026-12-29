import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Breakable } from './breakable.tsx';

describe('breakable (brief-28 §3-6)', () => {
  it('adds <wbr> only after space, slash, underscore, hyphen, dot and arrow', () => {
    const html = renderToStaticMarkup(createElement(Breakable, { text: 'feat/coupon_field-v2.1 → main' }));
    expect(html).toBe('<span class="brk">feat/<wbr/>coupon_<wbr/>field-<wbr/>v2.<wbr/>1 <wbr/>→<wbr/> <wbr/>main</span>');
  });
  it('a plain word stays whole', () => {
    expect(renderToStaticMarkup(createElement(Breakable, { text: 'migration' }))).toBe('<span class="brk">migration</span>');
  });
});
