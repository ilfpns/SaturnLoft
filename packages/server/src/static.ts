import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

/**
 * 빌드된 웹 앱(`vite build` 결과)을 같은 포트에서 내보낸다. `npx saturnloft`(CLI)만 켠다 — 개발 때는 vite가 띄운다.
 * - `/assets/*`는 파일 이름에 해시가 있어 오래 캐시, 나머지(index.html 등)는 매번 확인
 * - 없는 경로는 index.html (SPA). 단 `/api/*`·`/ws`는 JSON 404 그대로
 */

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

/**
 * Content-Security-Policy for the built app. Everything is same-origin (no CDN, no inline scripts; the WS is ws://<same host>/ws,
 * which `'self'` covers in CSP3 browsers). `style-src 'unsafe-inline'`: React Flow / Pixi set inline styles.
 * `frame-ancestors 'none'` (+ X-Frame-Options) stops other sites from framing the UI (clickjacking on push/dispatch buttons).
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Headers for every static response (HTML gets CSP/framing headers too).
 * `coop: false` for origins served over plain http on a non-loopback address (the phone listener): browsers ignore
 * COOP there and log an error on every page (qa-16 B8).
 */
export function securityHeaders(html: boolean, coop = true): Record<string, string> {
  const h: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
  };
  if (html) {
    h['content-security-policy'] = CSP;
    h['x-frame-options'] = 'DENY';
    if (coop) h['cross-origin-opener-policy'] = 'same-origin';
  }
  return h;
}

/** 요청 경로 → root 안의 파일 경로. root 밖(.. 등)이나 잘못된 인코딩이면 undefined */
export function resolveStatic(root: string, urlPath: string): string | undefined {
  let path: string;
  try {
    path = decodeURIComponent(urlPath.split('?')[0]!);
  } catch {
    return undefined;
  }
  if (path.includes('\0')) return undefined;
  const base = resolve(root);
  const file = resolve(base, `.${path.startsWith('/') ? path : `/${path}`}`);
  return file === base || file.startsWith(base + sep) ? file : undefined;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export function registerStatic(app: FastifyInstance, root: string, opts: { coop?: boolean } = {}): void {
  const index = resolve(root, 'index.html');
  app.get('/*', async (req, reply) => {
    const url = req.url.split('?')[0]!;
    if (url === '/ws' || url === '/api' || url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
    const file = resolveStatic(root, url);
    if (!file) return reply.code(404).send({ error: 'not found' });
    const hit = (await isFile(file)) ? file : extname(url) ? undefined : index;
    if (!hit) return reply.code(404).send({ error: 'not found' });
    reply.header('content-type', TYPES[extname(hit).toLowerCase()] ?? 'application/octet-stream');
    reply.headers(securityHeaders(extname(hit).toLowerCase() === '.html', opts.coop ?? true));
    reply.header('cache-control', hit !== index && url.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    return reply.send(await readFile(hit));
  });
}
