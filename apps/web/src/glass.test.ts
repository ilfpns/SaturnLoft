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

describe('surfaces (brief-9 tokens, brief-20 station hardware, brief-26 corners)', () => {
  it('defines the glass tokens', () => {
    const root = block(':root');
    for (const t of ['--glass:', '--glass-strong:', '--glass-blur:', '--glass-edge:', '--glass-hi:', '--glass-card:', '--glass-card-edge:', '--radius-panel: 20px', '--radius-modal: 22px', '--panel-gap: 12px']) expect(root).toContain(t);
  });

  it('station hardware (brief-20 + brief-26): opaque surfaces, no blur, no rainbow rim, no nebula, rounded corners with continuous borders', () => {
    // 블러는 어디에도 없다 → 투명도 줄이기·블러 미지원 대체 블록도 필요 없다
    expect(css).not.toMatch(/backdrop-filter\s*:/);
    expect(css).not.toContain('prefers-reduced-transparency');
    const space = block('/* ─── 앱 셸 · 우주 다크 테마');
    expect(space).toMatch(/--glass:\s*#10131c/);
    expect(space).toMatch(/--glass-strong:\s*#10131c/);
    expect(space).toMatch(/--glass-blur:\s*none/);
    for (const t of ['--hw-edge: #262c3d', '--bg: #05060b', '--r-xl: 16px', '--r-lg: 14px', '--r-md: 12px', '--r-sm: 10px', '--r-xs: 8px', '--r-tile: 6px', '--r-pill: 999px']) expect(space).toContain(t);
    // 1px 테두리 + 위 안쪽 1px 빛, 2px bevel 없음
    expect(space).toContain('--hw-bevel: inset 0 0 0 1px var(--hw-edge), inset 0 1px 0 rgb(255 255 255 / 5%)');
    // 무지개 테두리·성운 없음. 판은 요소 자체에 그린다 (::before/::after 판 없음)
    expect(css).not.toContain('.glass-rim::before');
    expect(css).not.toContain('.glass-rim::after');
    expect(css).not.toMatch(/\.side::before\s*\{/);
    const rim = block('.glass-rim {');
    expect(rim).toContain('background: var(--glass)');
    expect(rim).toContain('box-shadow: var(--hw-bevel)');
    expect(rim).toContain('border-radius: var(--r-lg)');
    expect(block('.cosmos-bg {')).not.toContain('radial-gradient');
    expect(block('.twinkle {')).not.toContain('box-shadow');
  });

  it('no stepped corners anywhere (brief-26): no clip-path polygons, no 2px bevels', () => {
    for (const file of ['./styles.css', './responsive.css', './remote/remote.css', './tokens.css']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(src, file).not.toMatch(/clip-path\s*:\s*(polygon|var\(--hw-step)/);
      expect(src, file).not.toContain('--hw-step');
      expect(src, file).not.toMatch(/inset -?2px -?2px 0/);
    }
  });

  it('corner scale and indicators (brief-26)', () => {
    expect(block('.rail.glass-rim')).toContain('border-radius: var(--r-xl)');
    expect(block('.side {\n  top: var(--panel-gap)')).toContain('border-radius: var(--r-xl)');
    expect(block('.modal {\n  --p-card')).toContain('border-radius: 14px');
    expect(block('.pop-panel {')).toContain('border-radius: 14px');
    expect(block('.log-filters .chip {')).toContain('border-radius: 999px');
    expect(block('.head {\n  --hb-corner')).toContain('--hb-corner: 10px');
    // 메뉴 선택 = 둥근 3px 초록 막대 (inset 왼쪽 막대 없음), 탭 선택 = 바탕만
    const on = block('.rail-item.on::before');
    expect(on).toContain('width: 3px');
    expect(on).toContain('border-radius: 3px');
    expect(block('.rail-item.on {')).not.toContain('box-shadow');
    expect(block('.head-tabs button.on {')).not.toContain('box-shadow');
    // 주 버튼은 평평한 흰 판
    expect(block('.head .btn.head-primary {')).toContain('box-shadow: none');
    expect(block('.btn.primary {')).toContain('background: #eef0f6');
  });

  it('every control draws its focus ring inside', () => {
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
