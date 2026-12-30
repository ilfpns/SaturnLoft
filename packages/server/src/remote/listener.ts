import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import {
  REMOTE_WS_OFF,
  REMOTE_WS_PENDING,
  REMOTE_WS_REVOKED,
  REMOTE_WS_UNAUTHORIZED,
  SNAPSHOT_LOG_LIMIT,
  type AgentState,
  type RemoteErrorReason,
  type RemoteMe,
  type RemotePairResult,
  type RemoteTransport,
  type ServerMessage,
} from '@oma/shared';
import { registerStatic, securityHeaders } from '../static.ts';
import type { AccessLog } from './accessLog.ts';
import { toDevice, type DeviceRecord, type DeviceStore } from './devices.ts';
import { remoteView } from './view.ts';

/**
 * The phone listener (bind:port, B40 slice 1, view-only). Its own Fastify instance with its own gate — the 127.0.0.1
 * app, its origin set and CSRF guard are untouched, and this origin is never added to them (sec-15 M2).
 * - Any '%' in the path is refused (400) before anything else: routing decodes it, so `/%61pi/agents` would land on
 *   /api/agents. Auth/Origin decisions also use the MATCHED route pattern, never only the raw URL (qa-16 B1/B4/B5).
 * - A refused WS upgrade (any non-101 answer) has its socket destroyed; off destroys every leftover upgrade socket
 *   so closing never waits on a peer (qa-16 B2).
 * - Host must be exactly bind:port; a present Origin must be http://bind:port; the /ws upgrade must carry that Origin.
 * - No cookies, no CORS headers. Only GET, except POST /api/remote/pair → other methods 405.
 * - The remote API is exactly the routes REGISTERED here (M6): REMOTE_READ_ROUTES are answered by the local app
 *   (inject, same handlers) and filtered through remoteView (redaction + no absolute paths, M7/S5). Everything else 404.
 * - /api/*: Authorization: Bearer <token> of an approved, unexpired device (pending: /api/remote/me only).
 *   Bad tokens are rate limited per IP (20/min → 429).
 * - /ws: nothing is sent until the first message authenticates (5 s), then the same ServerMessage stream as local.
 * - Non-API paths: the web build (app shell, no data) when there is one, with the static security headers.
 */

/** Live event source shared with the local /ws */
export interface EventStream {
  snapshot(): ServerMessage;
  subscribe(fn: (msg: ServerMessage) => void): () => void;
}

/** Read-only GETs a paired phone may call (slice 1: status and summaries; no diff/commit/task-file/agent-log/system) */
export const REMOTE_READ_ROUTES: readonly string[] = [
  '/api/health',
  '/api/info',
  '/api/agents',
  '/api/tasks',
  '/api/repos',
  '/api/repos/:officeId',
  '/api/offices/:id/harness',
  '/api/offices/:id/tasks',
  '/api/offices/:id/gates',
  '/api/offices/:id/conflicts',
  // "지금 확인할 것" 개수만 (D109 배지 — 글·명령 없음, 목록 GET /api/offices/:id/inbox는 로컬 전용)
  '/api/inbox/count',
];

export const REMOTE_PAIR = '/api/remote/pair';
export const REMOTE_ME = '/api/remote/me';
const AUTH_TIMEOUT_MS = 5_000;
/** Off: phone sockets get this long to finish the 4503 close handshake before every upgrade socket is destroyed */
const CLOSE_GRACE_MS = 500;
const WINDOW_MS = 60_000;
const PAIR_LIMIT = 5;
const BAD_TOKEN_LIMIT = 20;
/** Largest WS frame a phone may send (only the auth message; ws defaults to 100 MiB, even before auth) */
export const REMOTE_WS_MAX_PAYLOAD = 4096;

/**
 * Per-route shaping before remoteView. GET /api/agents locally returns the bus snapshot with up to 500 log events per
 * agent (the full activity log, which is not remote: /api/agents/:id/log is 404). Phones get the same last
 * SNAPSHOT_LOG_LIMIT events the WS sends (sec-16 F1).
 */
const SHAPE: Readonly<Record<string, (body: unknown) => unknown>> = {
  '/api/agents': (body) => {
    const b = body as { agents?: unknown };
    if (typeof body !== 'object' || body === null || !Array.isArray(b.agents)) return body;
    return {
      ...b,
      agents: (b.agents as AgentState[]).map((a) => (a && Array.isArray(a.log) && a.log.length > SNAPSHOT_LOG_LIMIT ? { ...a, log: a.log.slice(-SNAPSHOT_LOG_LIMIT) } : a)),
    };
  },
};

export interface RemoteListenerOptions {
  bind: string;
  port: number;
  transport: RemoteTransport;
  /** The 127.0.0.1 app: read routes are injected into it */
  local: FastifyInstance;
  stream: EventStream;
  devices: DeviceStore;
  log: AccessLog;
  webDir?: string;
  now?: () => number;
  /** Home folder for remoteView (tests) */
  home?: string;
}

const isApi = (p: string | undefined): boolean => p !== undefined && (p === '/api' || p.startsWith('/api/'));

const fail = (reply: FastifyReply, status: number, reason: RemoteErrorReason) => reply.code(status).header('cache-control', 'no-store').send({ error: reason, reason });

function bearer(req: FastifyRequest): string | undefined {
  const h = req.headers.authorization;
  if (typeof h !== 'string') return undefined;
  return /^Bearer ([A-Za-z0-9_-]{1,128})$/.exec(h.trim())?.[1];
}

/** Sliding-window counter per IP */
class Limiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly now: () => number,
  ) {}
  private live(ip: string): number[] {
    const t = this.now();
    const h = (this.hits.get(ip) ?? []).filter((x) => t - x < WINDOW_MS);
    if (h.length) this.hits.set(ip, h);
    else this.hits.delete(ip);
    return h;
  }
  /** Count one hit; false = over the limit */
  hit(ip: string): boolean {
    const h = this.live(ip);
    h.push(this.now());
    this.hits.set(ip, h);
    return h.length <= this.limit;
  }
  blocked(ip: string): boolean {
    return this.live(ip).length >= this.limit;
  }
}

/**
 * Messages for the laptop UI only (dev3-48): Master progress lines / permission cards carry command text and agent output
 * (plan-16, NS1a), `remote` is the laptop's own phone-access indicator. The phone gets neither.
 */
export const LOCAL_ONLY_TYPES: ReadonlySet<string> = new Set(['progress', 'remote']);
export const isLocalOnly = (msg: { type: string }): boolean => LOCAL_ONLY_TYPES.has(msg.type);

export class RemoteListener {
  readonly app: FastifyInstance;
  /** Registered remote routes "METHOD url" (golden test) */
  readonly routes: string[] = [];
  /** Last authenticated remote request / WS auth (12 h auto-off) */
  lastActive: number;
  /** Host header the listener accepts (port updated to the real one after listen) */
  private hostPort: string;
  private readonly clients = new Map<WebSocket, string>();
  private readonly deviceOf = new WeakMap<FastifyRequest, DeviceRecord>();
  /** Raw socket of each upgrade request, and every upgrade socket still open (B2) */
  private readonly upgradeOf = new WeakMap<IncomingMessage, Duplex>();
  private readonly upgradeSockets = new Set<Duplex>();
  private readonly pairLimit: Limiter;
  private readonly badToken: Limiter;
  private off: (() => void) | undefined;
  private readonly sweep: NodeJS.Timeout;
  private readonly now: () => number;

  constructor(private readonly opts: RemoteListenerOptions) {
    this.now = opts.now ?? Date.now;
    this.lastActive = this.now();
    this.hostPort = `${opts.bind}:${opts.port}`;
    this.pairLimit = new Limiter(PAIR_LIMIT, this.now);
    this.badToken = new Limiter(BAD_TOKEN_LIMIT, this.now);
    this.app = Fastify({ logger: false, forceCloseConnections: true, bodyLimit: 1024, exposeHeadRoutes: false });
    this.app.addHook('onRoute', (r) => {
      for (const m of [r.method].flat()) this.routes.push(`${m} ${r.url}`);
    });
    // Registered before @fastify/websocket's own 'upgrade' listener (setup), so the socket is known when hooks run
    this.app.server.on('upgrade', (raw: IncomingMessage, socket: Duplex) => {
      this.upgradeOf.set(raw, socket);
      this.upgradeSockets.add(socket);
      socket.once('close', () => this.upgradeSockets.delete(socket));
    });
    // Expired/revoked devices lose their sockets within a minute even when nothing is broadcast
    this.sweep = setInterval(() => {
      for (const [ws, id] of this.clients) if (!opts.devices.valid(id)) this.drop(ws, REMOTE_WS_UNAUTHORIZED);
    }, 60_000);
    this.sweep.unref();
  }

  get origin(): string {
    return `http://${this.hostPort}`;
  }

  get transport(): RemoteTransport {
    return this.opts.transport;
  }

  /** Open authenticated sockets */
  get clientCount(): number {
    return this.clients.size;
  }

  async setup(): Promise<void> {
    const { app, opts } = this;
    app.removeContentTypeParser('text/plain');
    app.addHook('onRequest', async (req, reply) => {
      const path = req.url.split('?')[0]!;
      // the app never sends an encoded path; refusing it keeps the raw path and the routed path the same
      if (path.includes('%')) return fail(reply, 400, 'bad-path');
      if (req.headers.host?.toLowerCase() !== this.hostPort) return fail(reply, 403, 'bad-host');
      const origin = req.headers.origin;
      /** Matched route pattern (undefined → not-found handler) */
      const route = req.routeOptions.url;
      if (origin !== undefined && origin !== this.origin) return fail(reply, 403, 'bad-origin');
      if ((path === '/ws' || route === '/ws') && origin === undefined) return fail(reply, 403, 'bad-origin');
      if (req.method !== 'GET' && !(req.method === 'POST' && path === REMOTE_PAIR && route === REMOTE_PAIR)) return fail(reply, 405, 'method-not-allowed');
      if (route === REMOTE_PAIR || !(isApi(path) || isApi(route))) return;
      if (this.badToken.blocked(req.ip)) return fail(reply, 429, 'rate-limited');
      const token = bearer(req);
      const device = token ? await opts.devices.authenticate(token) : undefined;
      if (!device) {
        this.badToken.hit(req.ip);
        return fail(reply, 401, 'unauthorized');
      }
      this.deviceOf.set(req, device);
      if (device.status !== 'approved' && path !== REMOTE_ME) return fail(reply, 403, 'pending');
      void opts.devices.touch(device);
      if (device.status === 'approved') this.lastActive = this.now();
    });
    // Second gate on the matched route: an /api route handler never runs without the device the onRequest gate found
    app.addHook('preHandler', async (req, reply) => {
      const route = req.routeOptions.url;
      if (route === REMOTE_PAIR || !isApi(route)) return;
      const device = this.deviceOf.get(req);
      if (!device) return fail(reply, 401, 'unauthorized');
      if (device.status !== 'approved' && route !== REMOTE_ME) return fail(reply, 403, 'pending');
    });
    app.addHook('onSend', async (req, reply, payload) => {
      if (isApi(req.url.split('?')[0]) || isApi(req.routeOptions.url)) reply.headers({ ...securityHeaders(false), 'cache-control': 'no-store' });
      return payload;
    });
    app.addHook('onResponse', async (req, reply) => {
      // answered without a 101 (refused, 404, 500…): nothing else closes an upgrade socket (B2)
      this.upgradeOf.get(req.raw)?.destroy();
      const route = req.routeOptions.url ?? '(no route)';
      if (route === '/ws' || req.url.startsWith('/assets/')) return;
      void opts.log.append({ ts: this.now(), deviceId: this.deviceOf.get(req)?.id ?? '-', ip: req.ip, method: req.method, route, status: reply.statusCode });
    });
    await app.register(websocket, { options: { maxPayload: REMOTE_WS_MAX_PAYLOAD } });

    app.post<{ Body: { code?: unknown; deviceName?: unknown } }>(REMOTE_PAIR, async (req, reply): Promise<RemotePairResult | FastifyReply> => {
      if (!this.pairLimit.hit(req.ip)) return fail(reply, 429, 'rate-limited');
      const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as { code?: unknown; deviceName?: unknown };
      const ua = req.headers['user-agent'];
      const r = await opts.devices.pair(body.code, body.deviceName, { ip: req.ip, transport: opts.transport, ...(typeof ua === 'string' ? { userAgent: ua } : {}) });
      if (r === 'code-used') return fail(reply, 410, 'code-used');
      if (r === 'bad-code' || r === 'bad-name') return fail(reply, 400, r);
      this.deviceOf.set(req, r.device);
      return { token: r.token, device: toDevice(r.device) };
    });

    app.get(REMOTE_ME, async (req, reply): Promise<RemoteMe | FastifyReply> => {
      const device = this.deviceOf.get(req);
      return device ? { device: toDevice(device) } : fail(reply, 401, 'unauthorized');
    });

    for (const route of REMOTE_READ_ROUTES) {
      app.get<{ Params: Record<string, string> }>(route, async (req, reply) => {
        // Rebuild the URL from this route's own pattern so the local router lands on the same handler
        const path = route.replace(/:(\w+)/g, (_m, k: string) => encodeURIComponent(req.params[k] ?? ''));
        const q = req.url.indexOf('?');
        const res = await opts.local.inject({ method: 'GET', url: q === -1 ? path : path + req.url.slice(q), headers: { host: '127.0.0.1' } });
        let body: unknown;
        try {
          body = JSON.parse(res.body);
        } catch {
          return fail(reply, 502, 'not-found');
        }
        const shaped = SHAPE[route]?.(body) ?? body;
        return reply.code(res.statusCode).type('application/json; charset=utf-8').send(JSON.stringify(remoteView(shaped, opts.home)));
      });
    }

    app.get('/ws', { websocket: true }, (socket, req) => this.onSocket(socket, req.ip));

    // plain http on a LAN/Tailscale address: browsers ignore COOP there and log an error (B8)
    if (opts.webDir) registerStatic(app, opts.webDir, { coop: false });
    // 1 KB body limit: same JSON shape as every other refusal (qa-16 N6); anything else → Fastify's default handler
    app.setErrorHandler((err: { statusCode?: number }, _req, reply) => {
      if (err.statusCode === 413) return fail(reply, 413, 'too-large');
      throw err;
    });
    app.setNotFoundHandler((_req, reply) => fail(reply, 404, 'not-found'));
  }

  private onSocket(socket: WebSocket, ip: string): void {
    const entry = (deviceId: string, status: number) => void this.opts.log.append({ ts: this.now(), deviceId, ip, method: 'WS', route: '/ws', status });
    const timer = setTimeout(() => {
      entry('-', REMOTE_WS_UNAUTHORIZED);
      socket.close(REMOTE_WS_UNAUTHORIZED, 'auth timeout');
    }, AUTH_TIMEOUT_MS);
    socket.on('close', () => clearTimeout(timer));
    socket.once('message', (data) => {
      clearTimeout(timer);
      void (async () => {
        let token: unknown;
        try {
          const m = JSON.parse(String(data)) as { type?: unknown; token?: unknown };
          if (m.type === 'auth') token = m.token;
        } catch {
          // not JSON
        }
        if (this.badToken.blocked(ip)) {
          entry('-', REMOTE_WS_UNAUTHORIZED);
          return socket.close(REMOTE_WS_UNAUTHORIZED, 'rate limited');
        }
        const device = typeof token === 'string' ? await this.opts.devices.authenticate(token) : undefined;
        if (!device) {
          this.badToken.hit(ip);
          entry('-', REMOTE_WS_UNAUTHORIZED);
          return socket.close(REMOTE_WS_UNAUTHORIZED, 'unauthorized');
        }
        if (device.status !== 'approved') {
          entry(device.id, REMOTE_WS_PENDING);
          return socket.close(REMOTE_WS_PENDING, 'pending');
        }
        if (socket.readyState !== socket.OPEN) return;
        void this.opts.devices.touch(device);
        this.lastActive = this.now();
        entry(device.id, 101);
        this.clients.set(socket, device.id);
        socket.on('close', () => this.clients.delete(socket));
        this.send(socket, this.opts.stream.snapshot());
      })();
    });
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(remoteView(msg, this.opts.home)));
  }

  private drop(ws: WebSocket, code: number): void {
    this.clients.delete(ws);
    ws.close(code, code === REMOTE_WS_REVOKED ? 'revoked' : code === REMOTE_WS_OFF ? 'off' : 'expired');
  }

  /** Every frame re-checks the device (revoke/expiry take effect on the next message at the latest) */
  private broadcast(msg: ServerMessage): void {
    // second gate (dev3-48): local-only messages never reach a phone, even if a caller used the tapped broadcast by mistake
    if (isLocalOnly(msg)) return;
    for (const [ws, id] of this.clients) {
      if (this.opts.devices.valid(id)) this.send(ws, msg);
      else this.drop(ws, REMOTE_WS_UNAUTHORIZED);
    }
  }

  /** Revoke/deny: drop this device's sockets now */
  closeDevice(id: string): void {
    for (const [ws, d] of this.clients) if (d === id) this.drop(ws, REMOTE_WS_REVOKED);
  }

  /** Drop every phone socket: 4410 for revoke-all, 4503 when the listener goes off (tokens stay valid) */
  closeAll(code: typeof REMOTE_WS_REVOKED | typeof REMOTE_WS_OFF): void {
    for (const ws of [...this.clients.keys()]) this.drop(ws, code);
  }

  /** Listen on host:port (host = bind; tests map it to loopback). Returns the real port */
  async listen(host: string, port: number): Promise<number> {
    this.off ??= this.opts.stream.subscribe((msg) => this.broadcast(msg));
    await this.app.listen({ host, port });
    const addr = this.app.server.address();
    const real = typeof addr === 'object' && addr ? addr.port : port;
    this.hostPort = `${this.opts.bind}:${real}`;
    return real;
  }

  /** Off (kill switch, idle-off, network change): every socket dropped with 4503 (not a revocation), listener closed */
  async close(): Promise<void> {
    clearInterval(this.sweep);
    this.off?.();
    this.closeAll(REMOTE_WS_OFF);
    // app.close() waits for every connection; an upgrade socket no handler owns would hold it forever (B2)
    const force = setTimeout(() => {
      for (const s of this.upgradeSockets) s.destroy();
    }, CLOSE_GRACE_MS);
    try {
      await this.app.close();
    } finally {
      clearTimeout(force);
    }
  }
}
