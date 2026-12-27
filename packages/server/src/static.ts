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

export function registerStatic(app: FastifyInstance, root: string): void {
  const index = resolve(root, 'index.html');
  app.get('/*', async (req, reply) => {
    const url = req.url.split('?')[0]!;
    if (url === '/ws' || url === '/api' || url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
    const file = resolveStatic(root, url);
    if (!file) return reply.code(404).send({ error: 'not found' });
    const hit = (await isFile(file)) ? file : extname(url) ? undefined : index;
    if (!hit) return reply.code(404).send({ error: 'not found' });
    reply.header('content-type', TYPES[extname(hit).toLowerCase()] ?? 'application/octet-stream');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', hit !== index && url.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    return reply.send(await readFile(hit));
  });
}
