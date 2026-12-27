import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatusBadge } from './components/panel/parts.tsx';

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');

/** 블록 본문 (중괄호 짝 맞춤) — 셀렉터/at-rule 머리 뒤 첫 { … } */
function block(head: string): string {
  const at = css.indexOf(head);
  expect(at, head).toBeGreaterThanOrEqual(0);
  let depth = 0;
  const start = css.indexOf('{', at);
  for (let i = start; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(start + 1, i);
  }
  throw new Error(`unclosed ${head}`);
}

describe('glass surfaces (brief-9)', () => {
  it('defines the glass tokens', () => {
    const root = block(':root');
    for (const t of ['--glass:', '--glass-strong:', '--glass-blur:', '--glass-edge:', '--glass-hi:', '--glass-card:', '--glass-card-edge:', '--radius-panel: 20px', '--radius-modal: 22px', '--panel-gap: 12px']) expect(root).toContain(t);
  });

  it('falls back to opaque surfaces without blur for reduced transparency and missing backdrop-filter', () => {
    for (const head of ['@media (prefers-reduced-transparency: reduce)', '@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))']) {
      const b = block(head);
      expect(b).toMatch(/--glass:\s*#10141f/);
      expect(b).toMatch(/--glass-strong:\s*#10141f/);
      expect(b).toMatch(/--glass-blur:\s*none/);
    }
  });

  it('keeps blur off the station canvas and inner cards', () => {
    expect(block('.office canvas')).not.toContain('backdrop-filter');
    expect(css).not.toMatch(/\.psec\s*\{[^}]*backdrop-filter/);
  });

  it('status badge exposes its colour as --c (pill tint on glass; brief-10 status tone)', () => {
    const html = renderToStaticMarkup(createElement(StatusBadge, { status: 'error' }));
    expect(html).toContain('style="--c:var(--st-err)"');
  });
});
