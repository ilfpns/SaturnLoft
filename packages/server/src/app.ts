import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import type { ServerMessage } from '@oma/shared';
import { Bus } from './bus.ts';
import { registerWebhookRoutes } from './adapters/webhook.ts';

export interface AppOptions {
  bus?: Bus;
  logger?: boolean;
}

/** Fastify 앱을 만든다. listen은 호출하지 않는다 (테스트에서 inject로 쓴다). */
export async function buildApp(opts: AppOptions = {}): Promise<{ app: FastifyInstance; bus: Bus }> {
  const bus = opts.bus ?? new Bus();
  const app = Fastify({ logger: opts.logger ?? false });
  await app.register(websocket);

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/agents', async () => bus.snapshot());
  registerWebhookRoutes(app, (e) => bus.emit(e));

  const clients = new Set<WebSocket>();
  const send = (ws: WebSocket, msg: ServerMessage) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };
  const broadcast = (msg: ServerMessage) => {
    for (const ws of clients) send(ws, msg);
  };

  app.get('/ws', { websocket: true }, (socket) => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    send(socket, { type: 'snapshot', ...bus.snapshot() });
  });

  const offs = [
    bus.on('agent', (agent) => broadcast({ type: 'agent', agent })),
    bus.on('event', (event) => broadcast({ type: 'event', event })),
    bus.on('tasks', (tasks) => broadcast({ type: 'tasks', tasks })),
  ];
  app.addHook('onClose', async () => {
    for (const off of offs) off();
    for (const ws of clients) ws.close();
    clients.clear();
  });

  return { app, bus };
}
