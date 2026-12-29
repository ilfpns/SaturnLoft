import { describe, expect, it } from 'vitest';
import { canReuseWebDist } from './web-dist.mjs';

describe('canReuseWebDist (sec-21 S21-1)', () => {
  it('reuses a fresh dist only inside pnpm build', () => {
    expect(canReuseWebDist({ lifecycle: 'build', indexMtime: 200, inputsMtime: 100 })).toBe(true);
    expect(canReuseWebDist({ lifecycle: 'build', indexMtime: 100, inputsMtime: 100 })).toBe(true);
  });
  it('rebuilds when an input is newer or there is no dist', () => {
    expect(canReuseWebDist({ lifecycle: 'build', indexMtime: 99, inputsMtime: 100 })).toBe(false);
    expect(canReuseWebDist({ lifecycle: 'build', indexMtime: null, inputsMtime: 0 })).toBe(false);
  });
  it('never reuses on the publish path (npm pack / npm publish → prepack) or a direct node run', () => {
    for (const lifecycle of ['prepack', 'prepublishOnly', 'pack', 'publish', undefined]) {
      expect(canReuseWebDist({ lifecycle, indexMtime: 10_000, inputsMtime: 1 })).toBe(false);
    }
  });
});
