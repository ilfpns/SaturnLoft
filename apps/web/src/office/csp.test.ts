import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The CLI serves the build with `script-src 'self'` (no unsafe-eval). Pixi v8 then needs its no-eval shader/uniform path,
// which is installed by this side-effect import before any Application is created.
describe('CSP compatibility', () => {
  it('OfficeScene loads pixi.js/unsafe-eval before using pixi', () => {
    const src = readFileSync(new URL('./OfficeScene.ts', import.meta.url), 'utf8');
    const first = src.indexOf("from 'pixi.js'");
    const shim = src.indexOf("import 'pixi.js/unsafe-eval'");
    expect(shim).toBeGreaterThanOrEqual(0);
    expect(shim).toBeLessThan(first);
  });
});
