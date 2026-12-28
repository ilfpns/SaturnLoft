import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RemoteAccessEntry } from '@oma/shared';

/**
 * Remote listener access log (~/.oh-my-agents/remote-access.log, created 0600 at open): one JSON line per request —
 * ts, deviceId, ip, method, route (route pattern, never the raw URL), status. No bodies, headers, tokens or queries.
 * Rotates at 1 MB to `<path>.1` (one old file kept).
 */

export const ACCESS_LOG_MAX_BYTES = 1024 * 1024;

export class AccessLog {
  private writing: Promise<void> = Promise.resolve();

  constructor(
    readonly path: string,
    private readonly maxBytes = ACCESS_LOG_MAX_BYTES,
  ) {}

  /** Fire-and-forget; failures never reach the request */
  append(e: RemoteAccessEntry): Promise<void> {
    const line = `${JSON.stringify({ ts: e.ts, deviceId: e.deviceId, ip: e.ip, method: e.method, route: e.route, status: e.status })}\n`;
    const run = async () => {
      try {
        await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
        let size = 0;
        try {
          size = (await stat(this.path)).size;
        } catch {
          // no file yet
        }
        if (size > 0 && size + Buffer.byteLength(line) > this.maxBytes) await rename(this.path, `${this.path}.1`);
        await appendFile(this.path, line, { mode: 0o600 });
      } catch {
        // logging must not break serving
      }
    };
    this.writing = this.writing.then(run);
    return this.writing;
  }

  /** Wait for queued lines */
  async flush(): Promise<void> {
    await this.writing;
  }

  /** Newest first (current file, then the rotated one) */
  async read(limit = 200): Promise<RemoteAccessEntry[]> {
    await this.writing;
    const out: RemoteAccessEntry[] = [];
    for (const p of [this.path, `${this.path}.1`]) {
      let text = '';
      try {
        text = await readFile(p, 'utf8');
      } catch {
        continue;
      }
      const lines = text.split('\n').filter(Boolean).reverse();
      for (const l of lines) {
        if (out.length >= limit) return out;
        try {
          const e = JSON.parse(l) as RemoteAccessEntry;
          if (typeof e.ts === 'number' && typeof e.route === 'string') out.push(e);
        } catch {
          // skip a torn line
        }
      }
    }
    return out;
  }
}
