import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { breakable } from './breakable.tsx';

const html = (s: string) => renderToStaticMarkup(createElement('span', null, breakable(s)));

describe('breakable (brief-28 §3-6)', () => {
  it('puts <wbr> after space, slash, underscore, hyphen, dot and arrow only', () => {
    expect(html('pnpm db:migrate --apply 0042_orders')).toBe('<span>pnpm <wbr/>db:migrate <wbr/>-<wbr/>-<wbr/>apply <wbr/>0042_<wbr/>orders</span>');
    expect(html('feat/coupons → main')).toBe('<span>feat/<wbr/>coupons <wbr/>→<wbr/> <wbr/>main</span>');
    expect(html('abc')).toBe('<span>abc</span>');
  });
});
