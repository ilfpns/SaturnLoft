#!/usr/bin/env node
// Pre-publish check for the `saturnloft` npm package. Run from anywhere: `node scripts/release-check.mjs`.
// Builds and packs packages/cli (packages/cli/scripts/pack.mjs: fresh build + clean package.json), installs the tarball into a temp dir, starts it with
// --no-open on a free port (config/logs in the temp dir), and checks the served app, /api/info and the WS Origin gate.
// Exits non-zero on any failure. Nothing is published and nothing outside the temp dir is written.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { manifestProblems } from '../packages/cli/scripts/manifest.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cliDir = join(root, 'packages', 'cli');
const pkg = JSON.parse(readFileSync(join(cliDir, 'package.json'), 'utf8'));
const HOST = '127.0.0.1';

const failures = [];
const warnings = [];
const ok = (msg) => console.log(`  ✓ ${msg}`);
const fail = (msg) => {
  failures.push(msg);
  console.log(`  ✗ ${msg}`);
};
const warn = (msg) => {
  warnings.push(msg);
  console.log(`  ! ${msg}`);
};
const check = (cond, msg, detail) => (cond ? ok(msg) : fail(detail ? `${msg} — ${detail}` : msg));
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, HOST, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: HOST, port, path, method: 'GET', headers, agent: false, timeout: 5000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/** Raw WS handshake on /ws → HTTP status (101 = upgraded). */
function wsHandshake(port, origin) {
  return new Promise((resolve, reject) => {
    const headers = {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      Host: `${HOST}:${port}`,
    };
    if (origin) headers.Origin = origin;
    const req = request({ host: HOST, port, path: '/ws', headers, agent: false, timeout: 5000 });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function waitForServer(port, child, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error(`server exited early (code ${child.exitCode})`);
    try {
      const r = await get(port, '/api/health');
      if (r.status === 200) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server did not answer on port ${port} within ${ms / 1000}s`);
}

function gitTags() {
  try {
    return execFileSync('git', ['tag', '--list', '--sort=-v:refname'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

const tmp = mkdtempSync(join(tmpdir(), 'saturnloft-release-'));
let child;
try {
  console.log(`\n${pkg.name}@${pkg.version} release check\n`);

  // 1. version vs git tags (warn only)
  console.log('Version');
  const tags = gitTags();
  if (!tags.length) ok('no git tags — nothing to compare');
  else if (tags.includes(`v${pkg.version}`) || tags.includes(pkg.version)) {
    ok(`git tag v${pkg.version} exists`);
    if (tags[0] !== `v${pkg.version}` && tags[0] !== pkg.version) warn(`newer git tag ${tags[0]} than package version ${pkg.version}`);
  } else warn(`package version ${pkg.version} has no matching git tag (latest tag: ${tags[0]})`);
  for (const k of ['repository', 'homepage', 'bugs', 'license']) check(pkg[k] !== undefined, `package.json has "${k}"`);

  // 2. build + pack (pack.mjs: fresh build, staging copy with the publish manifest, npm pack)
  console.log('\nPack');
  const packOut = execFileSync(process.execPath, [join(cliDir, 'scripts', 'pack.mjs'), '--json', '--pack-destination', tmp], {
    cwd: cliDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 << 20,
  });
  // npm may print lifecycle output before the JSON; the JSON array is the last thing on stdout
  const packed = JSON.parse(packOut.slice(packOut.lastIndexOf('\n[') + 1 || packOut.indexOf('[')))[0];
  const tarball = join(tmp, packed.filename);
  check(existsSync(tarball), `packed ${packed.filename}`);
  const files = packed.files.map((f) => f.path).sort();
  console.log(`\n  Files (${files.length}):`);
  for (const f of packed.files.sort((a, b) => a.path.localeCompare(b.path))) console.log(`    ${kb(f.size).padStart(10)}  ${f.path}`);
  console.log(`\n  Tarball size: ${kb(packed.size)}   Unpacked: ${kb(packed.unpackedSize)}\n`);
  check(files.some((f) => /^(dist\/)?LICENSE$/.test(f)), 'LICENSE in tarball');
  check(files.includes('dist/THIRD_PARTY_LICENSES.txt'), 'THIRD_PARTY_LICENSES.txt in tarball');
  for (const f of ['package.json', 'dist/cli.js', 'dist/server.js', 'dist/web/index.html', 'dist/skill/oma-agent/SKILL.md']) check(files.includes(f), `${f} in tarball`);
  const stray = files.filter((f) => /(^|\/)(src|node_modules|\.env[^/]*)(\/|$)|\.map$|\.tsx?$/.test(f));
  check(!stray.length, 'no sources, maps, .env or node_modules in tarball', stray.join(', '));
  // qa-22 N5: the packed manifest (what npm installs and what `npm publish <tgz>` sends to the registry) is clean
  const packedPkg = JSON.parse(execFileSync('tar', ['-xzOf', tarball, 'package/package.json'], { encoding: 'utf8' }));
  check(packedPkg.name === pkg.name && packedPkg.version === pkg.version, `packed package.json is ${pkg.name}@${pkg.version}`);
  const manifestIssues = manifestProblems(packedPkg, files);
  check(!manifestIssues.length, 'packed package.json has no workspace: specs, devDependencies or scripts referencing missing files', manifestIssues.join('; '));

  // 3. install from the tarball into a clean dir
  console.log('\nInstall');
  const app = join(tmp, 'app');
  execFileSync('mkdir', ['-p', app]);
  writeFileSync(join(app, 'package.json'), '{ "name": "release-check", "private": true }\n');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', tarball], { cwd: app, stdio: ['ignore', 'ignore', 'inherit'] });
  const installed = join(app, 'node_modules', pkg.name);
  const bin = join(app, 'node_modules', '.bin', pkg.name);
  check(existsSync(bin), `bin "${pkg.name}" linked`);
  const third = readFileSync(join(installed, 'dist', 'THIRD_PARTY_LICENSES.txt'), 'utf8');
  const noLicense = third.split('\n').filter((l) => /no license/i.test(l));
  check(!noLicense.length, 'THIRD_PARTY_LICENSES.txt has no "no license" entries', noLicense.slice(0, 5).join(' | '));
  const version = execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' }).trim();
  check(version === pkg.version, `--version prints ${pkg.version}`, `got "${version}"`);

  // 4. run it
  console.log('\nRun');
  const port = await freePort();
  const env = {
    ...process.env,
    OMA_CONFIG: join(tmp, 'config.json'),
    OMA_GIT_ACTIONS_LOG: join(tmp, 'git-actions.log'),
  };
  delete env.OMA_PORT;
  delete env.OMA_WEB_ORIGIN; // only the CLI's own origin may be allowed
  let out = '';
  child = spawn(process.execPath, [bin, '--no-open', '--port', String(port)], { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (out += c));
  await waitForServer(port, child);
  ok(`started on ${HOST}:${port}`);
  check(out.includes(`http://${HOST}:${port}`), 'prints its URL');

  const index = await get(port, '/');
  check(index.status === 200, 'GET / → 200', `status ${index.status}`);
  const csp = index.headers['content-security-policy'] ?? '';
  check(/default-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp), 'GET / has CSP header', csp || 'missing');
  check(index.headers['x-frame-options'] === 'DENY', 'GET / has X-Frame-Options: DENY');
  const title = index.body.match(/<title>([^<]*)<\/title>/)?.[1];
  check(title === 'SaturnLoft', 'title is SaturnLoft', `got "${title}"`);

  const info = await get(port, '/api/info');
  let infoJson;
  try {
    infoJson = JSON.parse(info.body);
  } catch {
    /* checked below */
  }
  check(info.status === 200 && infoJson?.port === port, '/api/info → 200 with the actual port', `status ${info.status}, body ${info.body.slice(0, 120)}`);

  // the bundled server must find the /oma-agent skill source shipped in dist/skill (read-only status, nothing installed)
  const skill = await get(port, '/api/skills/oma-agent');
  check(skill.status === 200, '/api/skills/oma-agent → 200 (skill source shipped)', `status ${skill.status}, body ${skill.body.slice(0, 120)}`);

  const self = await wsHandshake(port, `http://${HOST}:${port}`);
  check(self === 101, 'WS handshake from self origin → 101', `status ${self}`);
  const foreign = await wsHandshake(port, 'https://evil.example');
  check(foreign === 403, 'WS handshake from foreign Origin → 403', `status ${foreign}`);
  const rebind = await get(port, '/', { Host: `evil.example:${port}` });
  check(rebind.status === 403, 'GET / with a foreign Host (DNS rebinding) → 403', `status ${rebind.status}`);
} catch (e) {
  fail(`aborted: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGINT');
    await new Promise((r) => {
      const t = setTimeout(() => {
        child.kill('SIGKILL');
        r();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(t);
        r();
      });
    });
  }
  rmSync(tmp, { recursive: true, force: true });
}

console.log(
  failures.length
    ? `\nFAILED: ${failures.length} check(s) failed${warnings.length ? `, ${warnings.length} warning(s)` : ''}.`
    : `\nOK: ready to publish ${pkg.name}@${pkg.version}${warnings.length ? ` (${warnings.length} warning(s))` : ''}.`,
);
process.exit(failures.length ? 1 : 0);
