// saturnloft 패키지 빌드: 웹(vite build) → dist/web, 서버(+shared, 의존성 전부)와 CLI → dist/*.js 한 파일씩 (ESM, Node 20+).
// 네이티브 의존성은 없다 (ws의 선택 모듈 bufferutil/utf-8-validate는 없으면 순수 JS로 돈다).
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(pkg, '..', '..');
const dist = join(pkg, 'dist');

rmSync(dist, { recursive: true, force: true });

// 1. 웹 앱
execFileSync('pnpm', ['--filter', '@oma/web', 'build'], { cwd: root, stdio: 'inherit' });
cpSync(join(root, 'apps', 'web', 'dist'), join(dist, 'web'), { recursive: true });

// 2. 서버·CLI 번들. 번들 안의 CJS 의존성(fastify 등)이 require를 쓰므로 ESM 파일에 require를 만들어 둔다
const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  legalComments: 'none',
  // 공백·문법만 줄인다 (식별자는 그대로라 오류 스택이 읽힌다)
  minifyWhitespace: true,
  minifySyntax: true,
  logLevel: 'warning',
};
await build({
  ...common,
  entryPoints: [join(root, 'packages', 'server', 'src', 'index.ts')],
  outfile: join(dist, 'server.js'),
  external: ['bufferutil', 'utf-8-validate'],
  banner: { js: "import { createRequire as __omaCreateRequire } from 'node:module'; const require = __omaCreateRequire(import.meta.url);" },
});
await build({
  ...common,
  entryPoints: [join(pkg, 'src', 'cli.ts')],
  outfile: join(dist, 'cli.js'),
  banner: { js: '#!/usr/bin/env node' },
});
chmodSync(join(dist, 'cli.js'), 0o755);

// 3. 라이선스: 이 패키지(AGPL) + 번들에 들어간 서드파티 원문 (MIT/ISC/BSD는 사본에 고지 원문을 함께 실어야 한다)
cpSync(join(root, 'LICENSE'), join(dist, 'LICENSE'));
const prod = JSON.parse(
  execFileSync('pnpm', ['licenses', 'list', '--prod', '--json', '--filter', '@oma/web', '--filter', '@oma/server'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }),
);
const entries = Object.values(prod)
  .flat()
  .sort((a, b) => a.name.localeCompare(b.name));
const licenseText = (dir) => {
  const f = readdirSync(dir).find((n) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(n));
  return f ? readFileSync(join(dir, f), 'utf8').trim() : undefined;
};
const parts = [
  'SaturnLoft bundles the third-party components below (web app in dist/web, server in dist/server.js).',
  'Silkscreen font: SIL Open Font License 1.1, Copyright 2001 The Silkscreen Project Authors (https://github.com/googlefonts/silkscreen).',
];
for (const e of entries) {
  const text = e.paths.map(licenseText).find(Boolean);
  parts.push(`${'='.repeat(72)}\n${e.name} ${e.versions.join(', ')} — ${e.license}${e.homepage ? `\n${e.homepage}` : ''}\n\n${text ?? `(no license file shipped; license: ${e.license})`}`);
}
const ofl = join(root, 'apps', 'web', 'src', 'assets', 'fonts', 'OFL.txt');
if (existsSync(ofl)) parts.push(`${'='.repeat(72)}\nSilkscreen font — OFL-1.1\n\n${readFileSync(ofl, 'utf8').trim()}`);
writeFileSync(join(dist, 'THIRD_PARTY_LICENSES.txt'), `${parts.join('\n\n')}\n`);

const size = (f) => `${(statSync(join(dist, f)).size / 1024).toFixed(0)} KB`;
console.log(`saturnloft ${JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version}: dist/server.js ${size('server.js')}, dist/cli.js ${size('cli.js')}`);
