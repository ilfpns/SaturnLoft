import { DEFAULT_PRICING } from '@oma/shared';
import { buildApp } from './app.ts';
import { Bus } from './bus.ts';
import { AdapterRegistry, createDefaultAdapters } from './adapters/index.ts';
import { ResourceMonitor } from './system.ts';
import { createGitRootLookup, officeFor } from './office.ts';
import { ApiKeyAdapter } from './adapters/apiKey.ts';
import { ConnectionStore } from './connections.ts';
import { loadHarness } from './harness/index.ts';

const HOST = '127.0.0.1';
const port = Number(process.env.OMA_PORT ?? 4317);

const connections = new ConnectionStore();
const apiKey = new ApiKeyAdapter(connections);
const adapters = createDefaultAdapters();
const registry = new AdapterRegistry([...adapters.list, apiKey]);
const harness = await loadHarness();
// 단가: 기본표 + ~/.oh-my-agents/config.json의 pricing 덮어쓰기 (시작 때 한 번 읽음)
const gitRoot = createGitRootLookup();
const bus = new Bus({
  pricing: { ...DEFAULT_PRICING, ...(await connections.pricing()) },
  // 오피스 = 작업 폴더의 git 최상위 (서브에이전트는 부모, cwd 없으면 공용 라운지)
  office: (agent, lookup) => officeFor(agent, lookup, gitRoot),
});
const monitor = new ResourceMonitor({
  setResources: (id, r) => bus.setResources(id, r),
  panes: () => adapters.herdr.currentPanes(),
  ...(adapters.herdr.bin ? { herdrBin: adapters.herdr.bin } : {}),
});
const { app } = await buildApp({
  bus,
  logger: true,
  sources: () => registry.list(),
  connections,
  apiKey,
  harness,
  system: () => monitor.system(),
});
app.log.info({ harness: harness.id }, 'harness loaded');
bus.startSweeper();

const shutdown = async () => {
  bus.stopSweeper();
  monitor.stop();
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
// 로그에 묻히지 않게 열 주소를 따로 한 번 찍는다 (웹은 vite가 127.0.0.1:5173에 띄운다)
console.log(`\n  Oh-my-Agents  웹: http://127.0.0.1:5173   API: http://${HOST}:${port}\n`);

// 서버가 먼저 뜨고, 어댑터는 뒤에서 감지·시작한다 (초기 트랜스크립트 읽기가 걸릴 수 있음).
void registry
  .startAll(
    (e) => bus.emit(e),
    (id, err) => app.log.error({ err, adapter: id }, 'adapter failed to start'),
  )
  .then(() => {
    app.log.info({ sources: registry.list() }, 'adapters started');
    monitor.start();
  });
