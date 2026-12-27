import type { FastifyInstance } from 'fastify';

/**
 * Local-only request gate (all routes, incl. the `/ws` upgrade).
 *
 * - DNS rebinding: a malicious site whose name resolves to 127.0.0.1 is same-origin with this server in the browser.
 *   Its requests carry `Host: evil.example:4317`, so only loopback hosts (and hosts of the configured web origins) are accepted.
 * - Cross-origin pages: browsers always attach `Origin` to cross-origin POSTs and WebSocket handshakes
 *   (WebSockets are not covered by the same-origin policy). A present `Origin` must be one of the web app origins.
 *   Requests without `Origin` (curl, Claude Code hooks, scripts) pass — other local processes are out of scope.
 */

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/** `host[:port]` / `[v6]:port` → lower-case hostname (no brackets). undefined if malformed */
export function hostname(host: string): string | undefined {
  const h = host.trim().toLowerCase();
  if (!h) return undefined;
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end > 1 ? h.slice(1, end) : undefined;
  }
  const i = h.indexOf(':');
  return i === -1 ? h : h.slice(0, i);
}

export function hostAllowed(host: string | undefined, origins: ReadonlySet<string>): boolean {
  if (typeof host !== 'string') return false;
  const name = hostname(host);
  if (!name) return false;
  if (LOOPBACK.has(name)) return true;
  for (const o of origins) {
    try {
      if (new URL(o).hostname.replace(/^\[|\]$/g, '').toLowerCase() === name) return true;
    } catch {
      // ignore malformed OMA_WEB_ORIGIN entries
    }
  }
  return false;
}

export function originAllowed(origin: string | string[] | undefined, origins: ReadonlySet<string>): boolean {
  if (origin === undefined) return true;
  return typeof origin === 'string' && origins.has(origin);
}

/** Registers the gate as the first onRequest hook. Also drops the default `text/plain` body parser (no simple-request bodies). */
export function registerLocalGate(app: FastifyInstance, origins: ReadonlySet<string>): void {
  app.removeContentTypeParser('text/plain');
  app.addHook('onRequest', async (req, reply) => {
    if (!hostAllowed(req.headers.host, origins)) return reply.code(403).send({ error: 'host not allowed' });
    if (!originAllowed(req.headers.origin, origins)) return reply.code(403).send({ error: 'origin not allowed' });
  });
}
