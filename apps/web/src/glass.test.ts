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

describe('surfaces (brief-9 tokens, brief-20 station hardware)', () => {
  it('defines the glass tokens', () => {
    const root = block(':root');
    for (const t of ['--glass:', '--glass-strong:', '--glass-blur:', '--glass-edge:', '--glass-hi:', '--glass-card:', '--glass-card-edge:', '--radius-panel: 20px', '--radius-modal: 22px', '--panel-gap: 12px']) expect(root).toContain(t);
  });

  it('station hardware (brief-20): opaque surfaces, no blur, no rainbow rim, no nebula, stepped corners', () => {
    // 블러는 어디에도 없다 → 투명도 줄이기·블러 미지원 대체 블록도 필요 없다
    expect(css).not.toMatch(/backdrop-filter\s*:/);
    expect(css).not.toContain('prefers-reduced-transparency');
    const space = block('/* ─── 앱 셸 · 우주 다크 테마');
    expect(space).toMatch(/--glass:\s*#10131c/);
    expect(space).toMatch(/--glass-strong:\s*#10131c/);
    expect(space).toMatch(/--glass-blur:\s*none/);
    for (const t of ['--hw-edge: #262b3b', '--hw-hi: #323850', '--hw-lo: #0a0b11', '--hw-step: polygon(4px 0', '--hw-step-sm: polygon(2px 0', '--bg: #05060b']) expect(space).toContain(t);
    // 무지개 테두리(::before 마스크)·성운 없음, 판은 ::after 한 겹 (계단 모서리 + bevel)
    expect(css).not.toContain('.glass-rim::before');
    expect(css).not.toContain('office-nebula');
    expect(block('.glass-rim::after')).toContain('clip-path: var(--hw-step)');
    expect(block('.cosmos-bg {')).not.toContain('radial-gradient');
    expect(block('.twinkle {')).not.toContain('box-shadow');
  });

  it('every stepped-corner control draws its focus ring inside (clip-path cuts outlines)', () => {
    expect(block('.icon-btn:focus-visible')).toContain('box-shadow: var(--hw-focus-ring)');
    for (const head of ['.rail-item:focus-visible', '.head-tabs button:focus-visible', '.log-filters .chip:focus-visible', '.zoombar .icon-btn:focus-visible', '.side .close:focus-visible', '.toast-close:focus-visible']) {
      const b = block(head);
      expect(b, head).toContain('outline: none');
      expect(b, head).toContain('var(--hw-focus-ring)');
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
