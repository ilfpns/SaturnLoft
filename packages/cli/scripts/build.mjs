// saturnloft 패키지 빌드: 웹(vite build) → dist/web, 서버(+shared, 의존성 전부)와 CLI → dist/*.js 한 파일씩 (ESM, Node 20+).
// 네이티브 의존성은 없다 (ws의 선택 모듈 bufferutil/utf-8-validate는 없으면 순수 JS로 돈다).
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { canReuseWebDist } from './web-dist.mjs';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(pkg, '..', '..');
const dist = join(pkg, 'dist');
const version = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version;

rmSync(dist, { recursive: true, force: true });

// 1. 웹 앱. `pnpm -r build`이면 @oma/web(개발 의존성이라 먼저 빌드된다)이 방금 만든 dist를 그대로 쓴다 —
// 여기서 또 vite build를 띄우면 겹쳐 돌아 "Found another Vite build process"로 깨진다. 입력이 dist보다 새로우면 다시 빌드한다
const webDir = join(root, 'apps', 'web');
const newest = (p) => {
  if (!existsSync(p)) return 0;
  const st = statSync(p);
  if (!st.isDirectory()) return st.mtimeMs;
  return Math.max(st.mtimeMs, ...readdirSync(p).map((n) => (n === 'node_modules' || n === 'dist' ? 0 : newest(join(p, n)))));
};
const webIndex = join(webDir, 'dist', 'index.html');
const webInputs = [webDir, join(root, 'packages', 'shared'), join(root, 'pnpm-lock.yaml')];
// 배포 경로(scripts/pack.mjs → lifecycle 없이 이 파일 실행)와 직접 실행은 늘 새로 빌드한다 (sec-21 S21-1: 오래되거나 심어 둔 dist를 싣지 않는다)
const reuse = canReuseWebDist({
  lifecycle: process.env.npm_lifecycle_event,
  indexMtime: existsSync(webIndex) ? statSync(webIndex).mtimeMs : null,
  inputsMtime: Math.max(...webInputs.map(newest)),
});
if (reuse) {
  console.log('saturnloft: apps/web/dist is up to date, reusing it');
} else {
  execFileSync('pnpm', ['--filter', '@oma/web', 'build'], { cwd: root, stdio: 'inherit' });
}
cpSync(join(root, 'apps', 'web', 'dist'), join(dist, 'web'), { recursive: true });
cpSync(join(root, 'packages', 'oma-skill', 'oma-agent', 'SKILL.md'), join(dist, 'skill', 'oma-agent', 'SKILL.md'));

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
  // /api/info·시작 배너는 CLI 패키지 버전을 그대로 쓴다 (server/src/version.ts)
  // /oma-agent 스킬 원본(packages/oma-skill)은 번들 옆 dist/skill/ (server/src/harness/oma/skill.ts)
  define: { __OMA_VERSION__: JSON.stringify(version), __OMA_SKILL_REL__: JSON.stringify('./skill/oma-agent/SKILL.md') },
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
// ee/ 코드(라이선스 키 어댑터)는 server.js에 번들되지만 Elastic License 2.0이라 원문을 따로 싣는다
cpSync(join(root, 'ee', 'LICENSE.txt'), join(dist, 'LICENSE-ee.txt'));
const prod = JSON.parse(
  // 서버가 쓰는 워크스페이스 패키지(하네스)의 의존성은 pnpm이 따라 내려가지 않으므로 패키지마다 넣는다 (yaml 등)
  execFileSync(
    'pnpm',
    ['licenses', 'list', '--prod', '--json', ...['@oma/web', '@oma/server', '@oma/harness-core', '@oma/harness-runtime', '@oma/conflict-scanner'].flatMap((p) => ['--filter', p])],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 },
  ),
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
  'SaturnLoft is AGPL-3.0-only (LICENSE), except the code from its ee/ directory bundled into dist/server.js (license-key adapters for team features), which is under the Elastic License 2.0 (LICENSE-ee.txt).',
  'Silkscreen font: SIL Open Font License 1.1, Copyright 2001 The Silkscreen Project Authors (https://github.com/googlefonts/silkscreen).',
  'JetBrains Mono font (Latin subset): SIL Open Font License 1.1, Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono).',
  'Lucide icons (16 icon paths in the web app): ISC License, Copyright (c) Lucide Contributors 2022; portions MIT, Copyright (c) 2013-2023 Cole Bemis (https://github.com/lucide-icons/lucide).',
];
// MIT packages that ship no license file: the standard MIT text with the copyright from package.json `author`
// (or the first `Copyright` line in their sources, e.g. react-compiler-runtime's Meta header)
const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
const copyrightOf = (dir, name) => {
  const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const author = typeof meta.author === 'string' ? meta.author : meta.author?.name;
  if (author) return `Copyright (c) ${author}`;
  for (const f of ['index.js', 'src/index.ts', 'src/index.js', 'dist/index.js']) {
    const line = existsSync(join(dir, f)) && readFileSync(join(dir, f), 'utf8').match(/Copyright \(c\)[^\n*]*/i)?.[0];
    if (line) return line.trim();
  }
  return `Copyright (c) the ${name} authors`;
};
for (const e of entries) {
  const text =
    e.paths.map(licenseText).find(Boolean) ??
    (e.license === 'MIT' && e.paths[0] ? `MIT License\n\n${copyrightOf(e.paths[0], e.name)}\n\n${MIT}` : undefined);
  parts.push(`${'='.repeat(72)}\n${e.name} ${e.versions.join(', ')} — ${e.license}${e.homepage ? `\n${e.homepage}` : ''}\n\n${text ?? `(no license file shipped; license: ${e.license})`}`);
}
const ofl = join(root, 'apps', 'web', 'src', 'assets', 'fonts', 'OFL.txt');
if (existsSync(ofl)) parts.push(`${'='.repeat(72)}\nSilkscreen font — OFL-1.1\n\n${readFileSync(ofl, 'utf8').trim()}`);
const oflMono = join(root, 'apps', 'web', 'src', 'assets', 'fonts', 'OFL-JetBrainsMono.txt');
if (existsSync(oflMono)) parts.push(`${'='.repeat(72)}\nJetBrains Mono font — OFL-1.1\n\n${readFileSync(oflMono, 'utf8').trim()}`);
const lucide = join(root, 'apps', 'web', 'src', 'universe', 'LICENSE-lucide.txt');
if (existsSync(lucide)) parts.push(`${'='.repeat(72)}\nLucide icons — ISC (portions MIT)\n\n${readFileSync(lucide, 'utf8').trim()}`);
writeFileSync(join(dist, 'THIRD_PARTY_LICENSES.txt'), `${parts.join('\n\n')}\n`);

const size = (f) => `${(statSync(join(dist, f)).size / 1024).toFixed(0)} KB`;
console.log(`saturnloft ${version}: dist/server.js ${size('server.js')}, dist/cli.js ${size('cli.js')}`);
