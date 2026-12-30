import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { CATALOG_ROLE_NAMES, catalogFileText, catalogRoles } from './catalog.ts';
import { CATALOG_FILES, ROUTING_YAML } from './catalogFiles.ts';
import { expandBraces, globMatch, globsMatch, globsOverlap, ownsOutside, sampleOf } from './glob.ts';
import { parseRole, serializeRole } from './roleFile.ts';
import { route, ROUTING_RULES } from './routing.ts';

const catalogDir = join(import.meta.dirname, '..', 'catalog');

describe('glob', () => {
  it('matches **, *, ?, [], {} and plain paths (a plain path also covers its subtree)', () => {
    expect(globMatch('packages/db/migrations/**', 'packages/db/migrations/001.sql')).toBe(true);
    expect(globMatch('**/migrations/**', 'packages/db/migrations/a/b.sql')).toBe(true);
    expect(globMatch('**/*.{tsx,css}', 'apps/web/src/App.tsx')).toBe(true);
    expect(globMatch('**/*.{tsx,css}', 'App.css')).toBe(true);
    expect(globMatch('packages/api/test/items*', 'packages/api/test/items.dueDate.test.ts')).toBe(true);
    expect(globMatch('packages/api/test/items*', 'packages/api/test/other.ts')).toBe(false);
    expect(globMatch('src/?.ts', 'src/a.ts')).toBe(true);
    expect(globMatch('src/[ab].ts', 'src/c.ts')).toBe(false);
    expect(globMatch('./docs/', 'docs/guide/x.md')).toBe(true);
    expect(globMatch('e2e/due-date.spec.ts', 'e2e/due-date.spec.ts')).toBe(true);
    expect(globMatch('*.md', 'docs/a.md')).toBe(false);
    expect(expandBraces('{src/server,api}/**')).toEqual(['src/server/**', 'api/**']);
  });

  it('negations exclude', () => {
    const docs = ['docs/**', '**/*.md', '!**/CLAUDE.md'];
    expect(globsMatch(docs, 'README.md')).toBe(true);
    expect(globsMatch(docs, 'CLAUDE.md')).toBe(false);
    expect(globsMatch(docs, 'sub/CLAUDE.md')).toBe(false);
    expect(ownsOutside(['apps/web/src/items/**', 'e2e/due-date.spec.ts'], ['apps/web/src/items/List.tsx', 'e2e/due-date.spec.ts', 'apps/web/src/App.tsx'])).toEqual(['apps/web/src/App.tsx']);
    expect(ownsOutside([], ['anything'])).toEqual([]);
  });

  it('overlap is conservative: false only when the globs clearly diverge', () => {
    expect(globsOverlap('packages/api/src/items/**', 'packages/api/test/items*')).toBe(false);
    expect(globsOverlap('apps/web/src/items/**', 'e2e/due-date.spec.ts')).toBe(false);
    expect(globsOverlap('packages/api/src/items/**', 'packages/api/src/itemsView.ts')).toBe(false);
    expect(globsOverlap('src/**/*.ts', 'src/**/*.md')).toBe(false);
    expect(globsOverlap('packages/**', 'packages/api/x.ts')).toBe(true);
    expect(globsOverlap('**/*.md', 'docs/**')).toBe(true);
    expect(globsOverlap('src/a*', 'src/*b')).toBe(true);
    expect(globsOverlap('packages/db', 'packages/db/migrations/**')).toBe(true);
    expect(globsOverlap('{a,b}/**', 'b/x.ts')).toBe(true);
  });

  it('sampleOf gives one representative path', () => {
    expect(sampleOf('packages/api/src/**')).toBe('packages/api/src/x');
    expect(sampleOf('src/ui/*.tsx')).toBe('src/ui/x.tsx');
    expect(sampleOf('{prisma,db}/**')).toBe('prisma/x');
  });
});

describe('role file: typed plan-12 keys', () => {
  const head = (extra: string) => `---\nname: sec\nkind: claude\n${extra}---\nbody\n`;

  it('parses description/produces/tier/retireAfterIdleMin/audience as typed fields, not extra', () => {
    const { role, issues } = parseRole(head('tier: specialist\ndescription: "Use for audits."\nproduces: findings table\nretireAfterIdleMin: 20\naudience: lead\n'));
    expect(issues).toEqual([]);
    expect(role).toMatchObject({ tier: 'specialist', description: 'Use for audits.', produces: 'findings table', retireAfterIdleMin: 20, audience: 'lead', extra: {} });
    expect(parseRole(serializeRole(role!)).role).toEqual(role);
  });

  it('rejects bad values with field errors', () => {
    const fields = (t: string) => parseRole(head(t)).issues.filter((i) => i.severity === 'error').map((i) => i.field);
    expect(fields('tier: boss\n')).toEqual(['tier']);
    expect(fields('audience: everyone\n')).toEqual(['audience']);
    expect(fields('retireAfterIdleMin: 0\n')).toEqual(['retireAfterIdleMin']);
    expect(fields('retireAfterIdleMin: 2.5\n')).toEqual(['retireAfterIdleMin']);
    expect(fields('description: 3\n')).toEqual(['description']);
  });

  it('roles without the keys are unchanged', () => {
    const { role } = parseRole(head(''));
    expect(role && ['description', 'produces', 'tier', 'retireAfterIdleMin', 'audience'].filter((k) => k in role)).toEqual([]);
  });
});

describe('catalogue', () => {
  it('ships the 13 kit roles; TS copy equals catalog/*.md', () => {
    const files = readdirSync(catalogDir).filter((f) => f.endsWith('.md')).sort();
    expect(files).toHaveLength(13);
    expect(Object.keys(CATALOG_FILES).sort()).toEqual(files);
    for (const f of files) expect(CATALOG_FILES[f]).toBe(readFileSync(join(catalogDir, f), 'utf8'));
    expect(ROUTING_YAML).toBe(readFileSync(join(catalogDir, 'routing.yaml'), 'utf8'));
  });

  it('every catalogue file parses with 0 issues and is a lead-facing specialist', () => {
    for (const [file, text] of Object.entries(CATALOG_FILES)) {
      const { role, issues } = parseRole(text, { file });
      expect(issues, file).toEqual([]);
      expect(role?.tier, file).toBe('specialist');
      expect(role?.description, file).toBeTruthy();
      expect(role?.audience, file).toBe('lead');
      expect(role?.extra, file).toEqual({});
    }
    const roles = catalogRoles('ko');
    expect(roles.map((r) => r.name)).toEqual(CATALOG_ROLE_NAMES);
    expect(roles.every((r) => r.lang === 'ko')).toBe(true);
    expect(roles.find((r) => r.name === 'reviewer')?.permissions.write).toBe(false);
    expect(catalogFileText('security')).toContain('name: security');
    expect(catalogFileText('nope')).toBeUndefined();
  });
});

describe('route', () => {
  const office = ['master', 'dev', 'git', 'frontend'];

  it('loads the shipped rules', () => {
    const y = parse(ROUTING_YAML) as { byPath: unknown[] };
    expect(ROUTING_RULES.byPath).toEqual(y.byPath);
    expect(Object.keys(ROUTING_RULES.byKeyword)).toContain('security');
  });

  it('stage 1: an office role on the task wins', () => {
    expect(route({ role: 'frontend', owns: ['packages/db/migrations/**'] }, office)).toEqual({ role: 'frontend', stage: 'task', inOffice: true });
  });

  it('stage 2: owns paths, first rule wins; roles missing from the office are flagged', () => {
    expect(route({ role: 'db-migration', owns: ['packages/db/migrations/**'] }, office)).toEqual({ role: 'db-migration', stage: 'path', inOffice: false, matched: '**/migrations/**' });
    expect(route({ owns: ['apps/web/src/items/**'] }, office)).toMatchObject({ role: 'frontend', stage: 'path', inOffice: true });
    expect(route({ owns: ['packages/api/src/items/**'] }, office)).toMatchObject({ role: 'backend', stage: 'path', inOffice: false });
    expect(route({ owns: ['src/ui/*.tsx'] }, office)).toMatchObject({ role: 'frontend', matched: '**/*.{tsx,jsx,css,scss,vue,svelte}' });
    expect(route({ owns: ['docs/**'] }, office)).toMatchObject({ role: 'docs', stage: 'path' });
    expect(route({ owns: ['CHANGELOG.md'] }, office)).toMatchObject({ role: 'release', stage: 'path', matched: 'CHANGELOG.md' });
    expect(route({ owns: ['README.md'] }, office)).toMatchObject({ role: 'docs', stage: 'path' });
  });

  it('stage 3: keywords (English whole words, Korean substrings)', () => {
    expect(route({ title: 'Fix login redirect' }, office)).toMatchObject({ role: 'security', stage: 'keyword', matched: 'login' });
    expect(route({ title: 'Blogin page' }, office).stage).toBe('fallback');
    expect(route({ goal: '목록이 느림 — 원인 찾기' }, office)).toMatchObject({ role: 'perf', matched: '느림' });
    expect(route({ goal: '인증을 추가' }, office)).toMatchObject({ role: 'security', matched: '인증' });
    expect(route({ title: 'Check the bundle  size' }, office)).toMatchObject({ role: 'perf', matched: 'bundle size' });
  });

  it('fallback: dev', () => {
    expect(route({ title: 'Rename a variable' }, office)).toEqual({ role: 'dev', stage: 'fallback', inOffice: true });
    expect(route({ title: 'x' }, ['master'])).toEqual({ role: 'dev', stage: 'fallback', inOffice: false });
  });
});
