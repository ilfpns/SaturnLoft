// app-6: the Dashboard's live bars (hour tokens, tool/cost bars) change with every agent event; easing their height or
// width re-laid out the whole page on every frame (WebKit: up to 100% CPU while agents worked). They ease a transform.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '..', '..', 'styles.css'), 'utf8');
const tsx = readFileSync(join(here, 'DashHome.tsx'), 'utf8');
const rule = (sel: string) => {
  const i = css.indexOf(`${sel} {`);
  return i < 0 ? '' : css.slice(i, css.indexOf('}', i));
};

describe('dashboard live bars', () => {
  it('hour and tool bars ease a transform, never height or width', () => {
    const live = css.match(/\.dh-bar i,\s*\.dh-hours i \{[^}]*\}/)?.[0] ?? '';
    expect(live).toMatch(/transition:\s*transform/);
    expect(css).not.toMatch(/\.dh-hours i[^{]*\{[^}]*transition:\s*height/);
    expect(css).not.toMatch(/\.dh-bar i[^{]*\{[^}]*transition:\s*width/);
  });

  it('their size comes from --v as a scale', () => {
    expect(rule('.dh-hours i')).toMatch(/transform:\s*scaleY\(var\(--v/);
    expect(rule('.dh-bar i')).toMatch(/transform:\s*scaleX\(var\(--v/);
    expect(tsx).not.toMatch(/dh-hours[\s\S]{0,400}style=\{\{ height:/);
    expect(tsx).toMatch(/'--v': Math\.max\(0\.02, r\.v \/ top\)/);
  });
});
