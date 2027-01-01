import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// qa-33 M2: the Tasks page must scroll on narrow / short windows (layout itself is checked live — jsdom has none)
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const tsx = readFileSync(new URL('./TaskGraph.tsx', import.meta.url), 'utf8');
const flat = css.replace(/\s+/g, ' ');

describe('qa-33 M2: Tasks page scrolls', () => {
  it('the Tasks view is a page scroller like Dashboard / Connections', () => {
    expect(tsx).toContain('<section className={`view view-scroll view-graph tasks${');
    expect(flat).toMatch(/\.view-scroll \{ overflow-y: auto; \}/);
  });
  it('the board keeps a usable height; at ≤ 1100 the columns grow and nothing clips them', () => {
    expect(flat).toContain('.tasks .graph-wrap { min-height: 420px; }');
    const narrow = flat.slice(flat.indexOf('@media (max-width: 1100px) { .tb {'));
    expect(narrow).toMatch(/^@media \(max-width: 1100px\) \{ \.tb \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); height: auto; overflow: visible; \} \.tasks \.graph-wrap \{ flex: 1 0 auto; \} \.tasks \.graph-area:has\(> \.tb\) \{ overflow: visible; \} \.tb-list \{ overflow: visible; \}/);
  });
});
