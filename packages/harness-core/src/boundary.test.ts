import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 하네스 패키지의 import 경계 (docs/harness/README.md).
 * - harness-core: fs·네트워크·프로세스·서버·런타임·스캐너를 import하지 않는다 (허용 목록만)
 * - harness-runtime: 코어에만 의존 (서버·스캐너 금지)
 * - conflict-scanner: 코어·런타임에 의존 (서버 금지)
 * 어느 패키지도 상대 경로로 자기 src/ 밖을 가리키지 않는다. 테스트 파일(*.test.ts)은 검사하지 않는다.
 */

const packagesDir = join(import.meta.dirname, '..', '..');

const IMPORT_RE = /(?:^|\s)(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|\s)import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

function specifiers(source: string): string[] {
  return [...source.matchAll(IMPORT_RE)].map((m) => m[1] ?? m[2] ?? m[3]!).filter(Boolean);
}

function sources(pkg: string): { file: string; text: string }[] {
  const src = join(packagesDir, pkg, 'src');
  return readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => ({ file: `${pkg}/src/${f}`, text: readFileSync(join(src, f), 'utf8') }));
}

/** 규칙을 어긴 `파일: 지정자` 목록 */
function violations(pkg: string, bad: (spec: string) => boolean): string[] {
  return sources(pkg).flatMap(({ file, text }) => specifiers(text).filter((s) => s.startsWith('../') || bad(s)).map((s) => `${file}: ${s}`));
}

const CORE_ALLOWED = new Set(['@oma/shared', 'yaml', 'node:path']);

describe('import boundaries', () => {
  it('finds static, re-export, side-effect and dynamic imports', () => {
    const text = [
      "import { a } from './a.ts';",
      "import type { B } from '@oma/shared';",
      "export * from './c.ts';",
      "export { d } from 'node:fs';",
      "import 'chokidar';",
      "const e = await import('@oma/server');",
      "import {\n  f,\n  g,\n} from 'node:child_process';",
    ].join('\n');
    expect(specifiers(text)).toEqual(['./a.ts', '@oma/shared', './c.ts', 'node:fs', 'chokidar', '@oma/server', 'node:child_process']);
  });

  it('harness-core: only @oma/shared, yaml, node:path and its own files', () => {
    expect(sources('harness-core').length).toBeGreaterThan(5);
    expect(violations('harness-core', (s) => !s.startsWith('./') && !CORE_ALLOWED.has(s))).toEqual([]);
  });

  it('harness-runtime: no server, no conflict-scanner', () => {
    expect(violations('harness-runtime', (s) => /^@oma\/(server|conflict-scanner|ee)(\/|$)/.test(s))).toEqual([]);
  });

  it('conflict-scanner: no server', () => {
    expect(violations('conflict-scanner', (s) => /^@oma\/(server|ee)(\/|$)/.test(s))).toEqual([]);
  });

  it('package.json dependencies follow the same direction', () => {
    const deps = (pkg: string) => {
      const j = JSON.parse(readFileSync(join(packagesDir, pkg, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
      return Object.keys({ ...j.dependencies, ...j.devDependencies, ...j.peerDependencies });
    };
    expect(deps('harness-core').filter((d) => d.startsWith('@oma/'))).toEqual(['@oma/shared']);
    expect(deps('harness-runtime').filter((d) => d.startsWith('@oma/')).sort()).toEqual(['@oma/harness-core', '@oma/shared']);
    expect(deps('conflict-scanner').filter((d) => d.startsWith('@oma/')).sort()).toEqual(['@oma/harness-core', '@oma/harness-runtime', '@oma/shared']);
  });
});
