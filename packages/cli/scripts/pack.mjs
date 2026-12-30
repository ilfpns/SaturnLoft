// Packs the `saturnloft` tarball with a clean manifest (qa-22 N5): fresh build (scripts/build.mjs) → staging dir with
// dist/, README.md and publishManifest(package.json) → `npm pack <staging>`. Extra args go to npm pack
// (`--json`, `--dry-run`, `--pack-destination <dir>`; default destination = current dir). Publish the resulting .tgz
// (`npm publish saturnloft-<version>.tgz`): publishing a tarball runs no scripts and takes the registry metadata from
// the clean package.json inside it. Build output goes to stderr so `--json` stays parseable on stdout.
// As the package's "prepack" script it refuses: a plain `npm pack` / `npm publish` in packages/cli would ship the source manifest.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { manifestProblems, publishManifest } from './manifest.mjs';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');

if (process.env.npm_lifecycle_event === 'prepack') {
  console.error(
    'saturnloft: do not run npm pack / npm publish in packages/cli — it would ship the monorepo package.json.\n' +
      '  Pack:    pnpm --filter saturnloft release:pack   (or: node packages/cli/scripts/pack.mjs)\n' +
      '  Publish: npm publish packages/cli/saturnloft-<version>.tgz   (see docs/release.md)',
  );
  process.exit(1);
}

// always a fresh build (no npm lifecycle → build.mjs never reuses apps/web/dist, sec-21 S21-1)
const env = { ...process.env };
delete env.npm_lifecycle_event;
execFileSync(process.execPath, [join(pkg, 'scripts', 'build.mjs')], { cwd: pkg, env, stdio: ['ignore', 2, 2] });

const stage = mkdtempSync(join(tmpdir(), 'saturnloft-pack-'));
try {
  const manifest = publishManifest(JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')));
  writeFileSync(join(stage, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  cpSync(join(pkg, 'README.md'), join(stage, 'README.md'));
  cpSync(join(pkg, 'dist'), join(stage, 'dist'), { recursive: true });
  // same check as scripts/release-check.mjs, before anything is packed
  const problems = manifestProblems(manifest, ['package.json', 'dist/cli.js', 'dist/server.js']);
  if (problems.length) throw new Error(`publish manifest is not clean: ${problems.join('; ')}`);
  execFileSync('npm', ['pack', stage, ...process.argv.slice(2)], { cwd: process.cwd(), stdio: 'inherit' });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
