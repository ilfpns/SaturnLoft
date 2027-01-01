import { dirname, join } from 'node:path';
import { DEFAULT_PRICING } from '@oma/shared';
import { buildApp } from './app.ts';
import { Bus } from './bus.ts';
import { AdapterRegistry, createDefaultAdapters } from './adapters/index.ts';
import { ResourceMonitor } from './system.ts';
import { createGitRootLookup, officeFor } from './office.ts';
import { ApiKeyAdapter } from './adapters/apiKey.ts';
import { ConnectionStore } from './connections.ts';
import { loadHarness } from './harness/index.ts';
import { GitRunner } from './git/exec.ts';
import { RepoWatcher } from './git/repoWatcher.ts';
import { WorkLinker } from './git/workLinker.ts';
import { GitActions, herdrPrompt } from './git/actions.ts';
import { serverVersion } from './version.ts';
import type { AgentOffice, RepoState } from '@oma/shared';
import { createLicenseProvider } from '@oma/ee/license';
import { LicenseService } from './license/service.ts';
import { ProjectList } from './projects.ts';

const HOST = '127.0.0.1';
const port = Number(process.env.OMA_PORT ?? 4317);
// CLI(`npx saturnloft`) 전용: 빌드된 웹 앱 폴더. 있으면 같은 포트에서 UI를 내보내고 로그는 경고 이상만
const webDir = process.env.OMA_WEB_DIR || undefined;

const connections = new ConnectionStore();
const apiKey = new ApiKeyAdapter(connections);
// 세션 ↔ 개발물: 트랜스크립트 활동은 bus가 만들어진 뒤에 이어 붙인다
let linker: WorkLinker | undefined;
const adapters = createDefaultAdapters({ onWork: (id, act, cwd) => linker?.setActivity(id, act, cwd) });
const registry = new AdapterRegistry([...adapters.list, apiKey]);
const harness = await loadHarness();
// 팀 기능(ee/): OMA_EE=1 또는 config ee.enabled일 때만 — 꺼져 있으면 라이선스 파일·네트워크 모두 건드리지 않는다
const ee = await connections.ee();
// 로그는 상태 줄만 (키는 넣지 않는다). app이 만들어진 뒤에 이어 붙인다
let licenseLog: ((msg: string, extra?: Record<string, unknown>) => void) | undefined;
const license =
  process.env.OMA_EE === '1' || ee.enabled
    ? new LicenseService({ provider: createLicenseProvider(ee.license), log: (msg, extra) => licenseLog?.(msg, extra) })
    : undefined;
// 단가: 기본표 + ~/.oh-my-agents/config.json의 pricing 덮어쓰기 (시작 때 한 번 읽음)
const gitRoot = createGitRootLookup();
const bus = new Bus({
  pricing: { ...DEFAULT_PRICING, ...(await connections.pricing()) },
  // 오피스 = 작업 폴더의 git 최상위 (서브에이전트는 부모, cwd 없으면 공용 라운지)
  office: (agent, lookup) => officeFor(agent, lookup, gitRoot),
  // qa-38 A2: a pane herdr still lists stays online however long it sits idle
  alive: () => new Set(adapters.herdr.currentPanes().map((p) => p.agentId)),
});
// 오피스(git 최상위)마다 저장소 상태 — 읽기 전용 git/gh만 (GitRunner 화이트리스트)
const repoListeners = new Set<(repo: RepoState) => void>();
const runner = new GitRunner();
// qa-38 A1: projects with a team or goal history stay listed (user-owned ~/.oh-my-agents/projects.json)
const projects = new ProjectList({ file: join(dirname(connections.path), 'projects.json') });
const repos = new RepoWatcher({
  runner,
  offices: () => {
    const map = new Map<string, AgentOffice>();
    for (const p of projects.list()) map.set(p.id, p);
    for (const a of bus.snapshot().agents) if (a.office?.path) map.set(a.office.id, a.office);
    return [...map.values()];
  },
  onRepo: (repo) => {
    linker?.onRepo(repo);
    for (const l of repoListeners) l(repo);
  },
});
linker = new WorkLinker({ agents: () => bus.snapshot().agents, repo: (id) => repos.get(id), setWork: (id, w) => bus.setWork(id, w) });
bus.on('agent', (a) => linker?.onAgent(a));
bus.on('removed', (id) => linker?.forget(id));
const monitor = new ResourceMonitor({
  setResources: (id, r) => bus.setResources(id, r),
  panes: () => adapters.herdr.currentPanes(),
  ...(adapters.herdr.bin ? { herdrBin: adapters.herdr.bin } : {}),
});
let gitActions: GitActions | undefined;
const { app, runtimes, conflicts } = await buildApp({
  bus,
  logger: webDir ? { level: 'warn' } : true,
  sources: () => registry.list(),
  redetectSources: () => registry.redetect(),
  connections,
  // role-guard 훅·역할 지문 (sec-25): 사용자 소유 ~/.oh-my-agents (OMA_CONFIG가 있으면 그 폴더)
  harnessHome: dirname(connections.path),
  apiKey,
  harness,
  system: () => monitor.system(),
  repos,
  // 안전 조작: 사용자가 패널에서 누를 때만 실행 (확인 창·토큰·잠금·기록은 GitActions가)
  actions: (llm, store) => {
    gitActions = new GitActions({
      runner,
      repos,
      agents: () => bus.snapshot().agents,
      llm: { connections: () => store.list(), complete: (id, prompt) => llm.complete(id, prompt) },
      ...(adapters.herdr.bin ? { herdr: herdrPrompt(adapters.herdr.bin)! } : {}),
    });
    return gitActions;
  },
  // desktop app sidecar (apps/desktop): the web app shows "restart" instead of terminal advice when disconnected
  info: { port, ...(process.env.OMA_DESKTOP === '1' ? { desktop: true } : {}) },
  projects,
  ...(webDir ? { webDir } : {}),
  ...(license ? { license } : {}),
  herdrPanes: () => adapters.herdr.currentPanes(),
  ...(adapters.herdr.bin ? { herdr: adapters.herdr.bin } : {}),
  // 하네스 worktree·통합 머지도 같은 감사 기록에 (쓰기 화이트리스트: oma/* 브랜치·.oma-wt 경로만)
  runtimeGit: runner,
  onRepo: (l) => {
    repoListeners.add(l);
    return () => repoListeners.delete(l);
  },
});
app.log.info({ harness: harness.id }, 'harness loaded');
licenseLog = (msg, extra) => app.log.info(extra ?? {}, msg);

bus.startSweeper();

const shutdown = async () => {
  bus.stopSweeper();
  gitActions?.stop();
  license?.stop();
  monitor.stop();
  await repos.stop();
  await registry.stopAll();
  await app.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  await app.listen({ host: HOST, port });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
// 로그에 묻히지 않게 열 주소를 따로 한 번 찍는다 (개발: 웹은 vite가 127.0.0.1:5173에 띄운다)
if (webDir) console.log(`\n  SaturnLoft ${serverVersion()}  →  http://${HOST}:${port}\n  (Ctrl+C to stop)\n`);
else console.log(`\n  SaturnLoft  웹: http://127.0.0.1:5173   API: http://${HOST}:${port}\n`);

// 팀 라이선스: 마지막 확인이 하루 넘었으면 지금, 그 뒤 하루 한 번 (ee가 켜졌을 때만)
void license?.start();

// 서버가 먼저 뜨고, 어댑터는 뒤에서 감지·시작한다 (초기 트랜스크립트 읽기가 걸릴 수 있음).
void registry
  .startAll(
    (e) => bus.emit(e),
    (id, err) => app.log.error({ err, adapter: id }, 'adapter failed to start'),
  )
  .then(() => {
    app.log.info({ sources: registry.list() }, 'adapters started');
    monitor.start();
    repos.start();
    gitActions?.start();
    // 오피스 하네스: `.oma/config.json`이 있는 오피스의 런타임을 띄운다 (state.json부터 이어서)
    runtimes.start();
    // 다른 하네스와의 충돌 점검: 지금 한 번 + 5분마다
    conflicts.start();
  });
