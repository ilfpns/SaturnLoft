import { buildApp } from './app.ts';
import { AdapterRegistry, defaultAdapters } from './adapters/index.ts';
import { ApiKeyAdapter } from './adapters/apiKey.ts';
import { ConnectionStore } from './connections.ts';
import { loadHarness } from './harness/index.ts';

const HOST = '127.0.0.1';
const port = Number(process.env.OMA_PORT ?? 4317);

const connections = new ConnectionStore();
const apiKey = new ApiKeyAdapter(connections);
const registry = new AdapterRegistry([...defaultAdapters(), apiKey]);
const harness = await loadHarness();
const { app, bus } = await buildApp({ logger: true, sources: () => registry.list(), connections, apiKey, harness });
app.log.info({ harness: harness.id }, 'harness loaded');
bus.startSweeper();

const shutdown = async () => {
  bus.stopSweeper();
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
  .then(() => app.log.info({ sources: registry.list() }, 'adapters started'));
