import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { manifestProblems, publishManifest } from './manifest.mjs';

const source = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const shipped = ['package.json', 'README.md', 'dist/cli.js', 'dist/server.js'];

describe('publish manifest (qa-22 N5)', () => {
  it('the source manifest is flagged (workspace: devDependency, scripts pointing at unshipped files)', () => {
    const p = manifestProblems(source, shipped);
    expect(p).toContain('devDependencies.@oma/web is "workspace:*"');
    expect(p).toContain('devDependencies present');
    expect(p.some((x) => x.startsWith('scripts.build references missing scripts/'))).toBe(true);
  });
  it('drops devDependencies and scripts, keeps the rest', () => {
    const m = publishManifest(source);
    expect(m.devDependencies).toBeUndefined();
    expect(m.scripts).toBeUndefined();
    for (const k of ['name', 'version', 'bin', 'files', 'engines', 'license', 'repository']) expect(m[k]).toEqual(source[k]);
    expect(manifestProblems(m, shipped)).toEqual([]);
  });
  it('flags workspace:/file: runtime deps and a missing bin target', () => {
    expect(manifestProblems({ name: 'x', bin: { x: 'dist/x.js' }, dependencies: { a: 'workspace:^', b: 'file:../b' } }, [])).toEqual([
      'dependencies.a is "workspace:^"',
      'dependencies.b is "file:../b"',
      'bin.x → missing dist/x.js',
    ]);
  });
});
