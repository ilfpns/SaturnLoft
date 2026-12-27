#!/usr/bin/env node
// Scripted launch demo: an isolated server + web (fake HOME, no herdr/ollama) driven by a fixed
// ~58 s timeline over POST /api/events and PUT /api/tasks. Fake data only — no real agents, names or paths.
//
//   node scripts/demo/run.mjs [--port 4618] [--web-port 5674] [--speed 1] [--lang en|ko] [--loop] [--start-delay 5] [--attach]
//
// --attach: don't start anything, just drive an already running server on --port.
// Imported by record.mjs (startStack / runTimeline / MARKS).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// ─── fake world ──────────────────────────────────────────

export const OFFICE = 'acme-shop';
const CWD = '/Users/demo/projects/acme-shop';
/** same id the server derives for meta.office (office.ts officeId(`name:<office>`)) */
export const OFFICE_ID = `o-${createHash('sha1').update(`name:${OFFICE}`).digest('hex').slice(0, 10)}`;

const LEAD = 'demo:lead';
/** id → { name, source, model } */
const AGENTS = {
  [LEAD]: { name: 'lead', source: 'claude-code', model: 'claude-opus-5-5' },
  'demo:api': { name: 'checkout-api', source: 'claude-code', model: 'claude-sonnet-5-5' },
  'demo:ui': { name: 'cart-ui', source: 'codex', model: 'gpt-5-codex' },
  'demo:e2e': { name: 'e2e-tests', source: 'claude-code', model: 'claude-sonnet-5-5' },
  'demo:docs': { name: 'docs', source: 'codex', model: 'gpt-5-codex' },
};

/** demo-only price for the fake codex model (the default table has no OpenAI prices) */
const DEMO_PRICING = { 'gpt-5-codex': { input: 1.25, output: 10, cacheRead: 0.125, context: 400_000 } };

/**
 * Named points in the timeline (seconds at speed 1) — record.mjs acts on these.
 * leadOpen/leadClose: click the lead → control panel, then close it. sleep: page clock +6 min (resting stars doze).
 * graphIn/graphOut: optional task-graph detour (record.mjs --graph); the cropped hero stays on the station by default.
 */
export const MARKS = { graphIn: 25.5, graphOut: 39.5, leadOpen: 44.5, leadClose: 48, sleep: 53, end: 58 };
export const TIMELINE_S = MARKS.end;
/** Timeline ranges [from, to] (s) cut together for the 20–30 s social clip */
export const SOCIAL_CUT = [
  [-0.6, 9],
  [11.6, 14.6],
  [40.6, 49],
  [53, 58],
];

/** a string in both UI languages; resolved when sent (runTimeline({ lang })) */
const L = (ko, en) => ({ ko, en });
export const LANGS = ['en', 'ko'];

/** usage for one request: small, deterministic, grows a bit with each step */
let step = 0;
function usage(kind) {
  step++;
  const base = kind === 'writing' ? 2600 : kind === 'tool' ? 1800 : 1200;
  return { input: base + (step % 7) * 150, output: Math.round(base / 3) + (step % 5) * 40, cacheRead: 18_000 + step * 900 };
}

/** one agent event (meta.office decides the office; meta.cwd is shown in the panel) */
function ev(id, kind, detail) {
  const a = AGENTS[id];
  const e = { agentId: id, source: a.source, kind, name: a.name, meta: { office: OFFICE, cwd: CWD, ...(id === LEAD ? {} : { parent: LEAD }) } };
  if (detail) e.detail = detail;
  if (kind === 'thinking' || kind === 'tool' || kind === 'writing') {
    e.model = a.model;
    e.usage = usage(kind);
  } else if (kind === 'online') e.model = a.model;
  return e;
}

const task = (id, title, deps, status, assignee, detail) => ({ id, title, deps, status, ...(assignee ? { assignee } : {}), ...(detail ? { detail } : {}) });

/** Task graph states (PUT /api/tasks upserts by id). The gate is a plain task — the external-harness API has no gates. */
const T = {
  plan: (s) => task('plan', L('결제 흐름 개선 계획', 'Plan the checkout flow update'), [], s, LEAD),
  api: (s, d) => task('checkout-api', L('결제 API: 쿠폰 적용', 'Checkout API: apply coupons'), ['plan'], s, 'demo:api', d),
  ui: (s, d) => task('cart-ui', L('장바구니 UI: 할인 표시', 'Cart UI: show discounts'), ['plan'], s, 'demo:ui', d),
  e2e: (s, d) => task('e2e', L('E2E 테스트 보강', 'Extend E2E tests'), ['checkout-api', 'cart-ui'], s, 'demo:e2e', d),
  docs: (s, d) => task('docs', L('결제 문서 업데이트', 'Update checkout docs'), ['checkout-api'], s, 'demo:docs', d),
  gate: (s, d) => task('gate-main', L('게이트: main 머지 승인', 'Gate: approve merge to main'), ['e2e', 'docs'], s, LEAD, d),
};

const START = L('세션 시작', 'Session started');

/**
 * [seconds, action]. action = event(s) to POST, or { tasks: [...] } to PUT.
 * 0–8 arrivals · 8–25 work (approval, error → recover) · 25–40 tasks + gate · 40–58 rest; near the end
 * the lead asks (?) while e2e fails once more (!), the lead is clicked open, then everything lands and the rest dozes.
 */
export const TIMELINE = [
  // 1. arrivals through the airlock
  [0.0, ev(LEAD, 'online', START)],
  [0.8, ev(LEAD, 'thinking', L('결제 흐름 개선 계획 세우는 중', 'Planning the checkout flow update'))],
  [2.0, ev('demo:api', 'online', START)],
  [3.4, ev('demo:ui', 'online', START)],
  [4.8, ev('demo:e2e', 'online', START)],
  [6.2, ev('demo:docs', 'online', START)],
  // 2. work
  [8.0, [ev(LEAD, 'writing', L('PLAN.md: 작업 5개로 나누기', 'PLAN.md: split into 5 tasks')), ev('demo:api', 'tool', 'Read src/checkout/coupon.ts')]],
  [8.6, ev('demo:ui', 'thinking', L('할인 배지 위치 고민 중', 'Where should the discount badge go?'))],
  [9.2, ev('demo:e2e', 'tool', 'Bash pnpm test checkout')],
  [9.8, ev('demo:docs', 'writing', 'docs/checkout.md')],
  [11.0, [ev(LEAD, 'thinking', L('담당 배정 확인', 'Checking assignments')), ev('demo:api', 'writing', 'src/checkout/coupon.ts')]],
  [12.0, ev('demo:ui', 'waiting-user', L('명령 실행 승인 필요: pnpm add @acme/price-format', 'Approval needed: pnpm add @acme/price-format'))],
  [13.2, ev('demo:e2e', 'error', L('테스트 3개 실패: checkout.spec.ts', '3 tests failed: checkout.spec.ts'))],
  [14.0, [ev('demo:api', 'tool', 'Bash pnpm vitest coupon'), ev('demo:docs', 'tool', 'Read README.md')]],
  [15.5, ev('demo:docs', 'writing', L('docs/checkout.md — 쿠폰 절', 'docs/checkout.md — coupons section'))],
  [16.5, ev('demo:ui', 'tool', 'Bash pnpm add @acme/price-format')],
  [17.5, ev('demo:e2e', 'thinking', L('실패 원인 분석: 쿠폰 금액 반올림', 'Root cause: coupon amount rounding'))],
  [18.5, [ev('demo:ui', 'writing', 'src/cart/DiscountBadge.tsx'), ev(LEAD, 'tool', 'Read src/checkout/coupon.ts')]],
  [19.5, ev('demo:e2e', 'writing', 'tests/checkout.spec.ts')],
  [20.5, ev('demo:api', 'writing', 'src/checkout/total.ts')],
  [21.5, ev('demo:e2e', 'tool', 'Bash pnpm test checkout — 12 passed')],
  [22.5, [ev(LEAD, 'thinking', L('변경 검토 중', 'Reviewing changes')), ev('demo:docs', 'thinking', L('예시 코드 정리', 'Tidying code samples'))]],
  [23.5, ev('demo:ui', 'tool', 'Bash pnpm typecheck')],
  // 3. tasks + gate
  [25.0, { tasks: [T.plan('done'), T.api('running'), T.ui('running'), T.e2e('pending'), T.docs('pending'), T.gate('pending')] }],
  [26.0, ev(LEAD, 'tool', L('PUT /api/tasks — 작업 6개', 'PUT /api/tasks — 6 tasks'))],
  [28.0, [{ tasks: [T.api('done', L('테스트 8개 통과', '8 tests passed')), T.docs('running')] }, ev('demo:api', 'tool', 'Bash git diff --stat'), ev('demo:docs', 'writing', 'docs/checkout.md')]],
  [30.5, [{ tasks: [T.ui('done', L('할인 배지 추가', 'Discount badge added')), T.e2e('running')] }, ev('demo:ui', 'thinking', L('리뷰 코멘트 반영', 'Addressing review comments')), ev('demo:e2e', 'tool', 'Bash pnpm e2e checkout')]],
  [33.0, [{ tasks: [T.docs('done')] }, ev('demo:docs', 'tool', 'Read docs/checkout.md'), ev('demo:api', 'thinking', L('엣지 케이스 정리', 'Listing edge cases'))]],
  [35.0, [{ tasks: [T.e2e('done', L('E2E 14개 통과', '14 E2E tests passed'))] }, ev('demo:e2e', 'thinking', L('커버리지 확인', 'Checking coverage'))]],
  [36.0, [{ tasks: [T.gate('pending', L('승인 대기 — oma/integration → main', 'Waiting for approval — oma/integration → main'))] }, ev(LEAD, 'thinking', L('머지 전 최종 확인', 'Final check before merge'))]],
  [37.5, [ev('demo:ui', 'writing', 'src/cart/DiscountBadge.tsx'), ev('demo:docs', 'writing', 'CHANGELOG.md')]],
  // 4. done → rest in the control module, one leaves through the airlock
  [40.0, ev('demo:api', 'done', L('쿠폰 적용 API 완료', 'Coupon API done'))],
  [40.5, ev('demo:docs', 'done', L('결제 문서 업데이트 완료', 'Checkout docs updated'))],
  [41.2, [ev('demo:ui', 'done', L('장바구니 할인 표시 완료', 'Cart discounts done')), ev('demo:docs', 'offline', L('세션 종료', 'Session ended'))]],
  // 5. the lead asks (?) and e2e trips once more (!) → the lead is clicked open (record.mjs) → all green
  [42.0, ev(LEAD, 'waiting-user', L('게이트: main 머지 승인 대기', 'Gate: waiting for approval to merge into main'))],
  [42.8, ev('demo:e2e', 'error', L('E2E 1개 실패: 쿠폰 만료 케이스', '1 E2E test failed: expired coupon'))],
  [46.0, ev('demo:e2e', 'thinking', L('만료 쿠폰 처리 수정 중', 'Fixing expired-coupon handling'))],
  [48.5, [{ tasks: [T.gate('done', L('승인됨 · main에 머지', 'Approved · merged into main'))] }, ev(LEAD, 'tool', 'Bash git merge oma/integration'), ev('demo:e2e', 'tool', 'Bash pnpm e2e checkout — 15 passed')]],
  [50.0, ev('demo:e2e', 'done', L('E2E 테스트 통과', 'E2E tests green'))],
  [50.8, ev(LEAD, 'done', L('결제 흐름 개선 완료 — main 머지', 'Checkout flow update shipped — merged into main'))],
];

// ─── driving the server ─────────────────────────────────

/** suffix agent ids per loop round, so a fresh round looks like new sessions (stars walk in through the airlock again) */
function withRound(x, suffix) {
  if (!suffix) return x;
  if ('tasks' in x) return { tasks: x.tasks.map((t) => (t.assignee ? { ...t, assignee: t.assignee + suffix } : t)) };
  const meta = x.meta.parent ? { ...x.meta, parent: x.meta.parent + suffix } : x.meta;
  return { ...x, agentId: x.agentId + suffix, meta };
}

/** L(ko, en) values → the chosen language's string (detail, title) */
function localize(x, lang) {
  const pick = (v) => (v && typeof v === 'object' ? v[lang] : v);
  if ('tasks' in x) return { tasks: x.tasks.map((t) => ({ ...t, title: pick(t.title), ...(t.detail ? { detail: pick(t.detail) } : {}) })) };
  return x.detail ? { ...x, detail: pick(x.detail) } : x;
}

async function send(port, action, suffix, lang) {
  const items = (Array.isArray(action) ? action : [action]).map((x) => localize(withRound(x, suffix), lang));
  const events = items.filter((x) => !('tasks' in x));
  for (const x of items) if ('tasks' in x) await call(port, 'PUT', '/api/tasks', x.tasks);
  if (events.length) await call(port, 'POST', '/api/events', events);
}

async function call(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Plays TIMELINE once. onMark(name) fires at MARKS (scaled by speed).
 * round > 1 suffixes agent ids (`demo:lead-r2`). lang ('en' | 'ko') picks the language of details/titles.
 * Returns when the end mark is reached.
 */
export async function runTimeline({ port, speed = 1, round = 1, lang = 'en', onMark, log = () => {} }) {
  const suffix = round > 1 ? `-r${round}` : '';
  const t0 = performance.now();
  const at = (s) => t0 + (s * 1000) / speed;
  const marks = Object.entries(MARKS).map(([name, s]) => [s, { mark: name }]);
  const steps = [...TIMELINE, ...marks].sort((a, b) => a[0] - b[0]);
  for (const [s, action] of steps) {
    const wait = at(s) - performance.now();
    if (wait > 0) await sleep(wait);
    if ('mark' in action) {
      log(`[${s.toFixed(1)}s] mark ${action.mark}`);
      await onMark?.(action.mark);
    } else {
      await send(port, action, suffix, lang);
      log(`[${s.toFixed(1)}s] ${describe(action)}`);
    }
  }
}

function describe(action) {
  const items = Array.isArray(action) ? action : [action];
  return items.map((x) => ('tasks' in x ? `tasks×${x.tasks.length}` : `${AGENTS[x.agentId].name}:${x.kind}`)).join(', ');
}

// ─── isolated stack ─────────────────────────────────────

/** PATH without any directory that holds a herdr binary (so the herdr adapter finds nothing) */
function pathWithoutHerdr(path = process.env.PATH ?? '') {
  return path.split(delimiter).filter((d) => d && !existsSync(join(d, 'herdr'))).join(delimiter);
}

async function waitFor(url, ms = 30_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${url}`);
}

function startProc(name, cmd, args, cwd, env, quiet) {
  const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', quiet ? 'ignore' : 'inherit', quiet ? 'ignore' : 'inherit'] });
  child.on('exit', (code, sig) => {
    if (!child.stopping) console.error(`[demo] ${name} exited (${code ?? sig})`);
  });
  return child;
}

function stopProc(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  child.stopping = true;
  return new Promise((resolve) => {
    child.once('exit', resolve);
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      resolve();
    }
    setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    }, 3000).unref();
  });
}

/**
 * Starts the API server (fake HOME/OMA_CONFIG, herdr/ollama unreachable) and the vite web app.
 * restartServer() gives a fresh, empty server (used between loops); stop() kills both and the temp home.
 */
export async function startStack({ port = 4618, webPort = 5674, quiet = true } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'oma-demo-'));
  await mkdir(join(home, '.oh-my-agents'), { recursive: true });
  const config = join(home, '.oh-my-agents', 'config.json');
  await writeFile(config, JSON.stringify({ connections: [], pricing: DEMO_PRICING }, null, 2), { mode: 0o600 });
  const env = { ...process.env, HOME: home, OMA_CONFIG: config, OMA_PORT: String(port), OMA_WEB_ORIGIN: `http://127.0.0.1:${webPort},http://localhost:${webPort}`, OLLAMA_HOST: 'http://127.0.0.1:9', PATH: pathWithoutHerdr() };
  delete env.HERDR_BIN_PATH;
  delete env.OMA_HARNESS;
  const serverDir = join(ROOT, 'packages', 'server');
  const webDir = join(ROOT, 'apps', 'web');
  const startServer = () => startProc('server', join(serverDir, 'node_modules', '.bin', 'tsx'), ['src/index.ts'], serverDir, env, quiet);
  let server = startServer();
  // vite keeps the real HOME (its cache), only the API server is isolated
  const web = startProc('web', join(webDir, 'node_modules', '.bin', 'vite'), ['--port', String(webPort), '--strictPort', '--host', '127.0.0.1'], webDir, { ...process.env, OMA_PORT: String(port) }, quiet);
  try {
    await waitFor(`http://127.0.0.1:${port}/api/health`);
    await waitFor(`http://127.0.0.1:${webPort}/`);
  } catch (err) {
    await Promise.all([stopProc(server), stopProc(web)]);
    await rm(home, { recursive: true, force: true });
    throw err;
  }
  return {
    port,
    webPort,
    url: `http://127.0.0.1:${webPort}/#/office/${OFFICE_ID}`,
    async restartServer() {
      await stopProc(server);
      server = startServer();
      await waitFor(`http://127.0.0.1:${port}/api/health`);
    },
    async stop() {
      await Promise.all([stopProc(server), stopProc(web)]);
      await rm(home, { recursive: true, force: true });
    },
  };
}

// ─── CLI ────────────────────────────────────────────────

export function parseArgs(argv) {
  const opts = { port: 4618, webPort: 5674, speed: 1, loop: false, startDelay: 5, attach: false, quiet: true, lang: 'en' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const num = () => {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v <= 0) throw new Error(`${a} needs a positive number`);
      return v;
    };
    if (a === '--port') opts.port = num();
    else if (a === '--web-port') opts.webPort = num();
    else if (a === '--speed') opts.speed = num();
    else if (a === '--start-delay') opts.startDelay = Number(argv[++i]) || 0;
    else if (a === '--loop') opts.loop = true;
    else if (a === '--attach') opts.attach = true;
    else if (a === '--verbose') opts.quiet = false;
    else if (a === '--lang') {
      opts.lang = argv[++i];
      if (!LANGS.includes(opts.lang)) throw new Error('--lang must be en or ko');
    }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const stack = opts.attach ? undefined : await startStack(opts);
  const url = stack?.url ?? `http://127.0.0.1:${opts.webPort}/#/office/${OFFICE_ID}`;
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await stack?.stop();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  console.log(`\n  demo office: ${url}\n  timeline: ${TIMELINE_S}s at speed ${opts.speed}, ${opts.lang}${opts.loop ? ' (loop)' : ''}\n`);
  for (let round = 1; ; round++) {
    if (opts.startDelay > 0) {
      console.log(`  starting in ${opts.startDelay}s — open the URL now`);
      await sleep(opts.startDelay * 1000);
    }
    console.log(`  ▶ round ${round}`);
    await runTimeline({ port: opts.port, speed: opts.speed, round, lang: opts.lang, log: (m) => console.log(`    ${m}`) });
    if (!opts.loop) break;
    if (!stack) {
      console.log('  --loop needs its own server (drop --attach); stopping');
      break;
    }
    // fresh server = empty station again (the page reconnects by itself)
    await stack.restartServer();
  }
  console.log('\n  done — Ctrl+C to stop the servers');
  if (!stack) process.exit(0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(async (err) => {
    console.error(err);
    process.exit(1);
  });
}
