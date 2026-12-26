import { buildApp } from './app.ts';

const HOST = '127.0.0.1';
const port = Number(process.env.OMA_PORT ?? 4317);

const { app, bus } = await buildApp({ logger: true });
bus.startSweeper();

const shutdown = async () => {
  bus.stopSweeper();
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
