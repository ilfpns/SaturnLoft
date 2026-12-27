import { createServer } from 'node:net';

export interface CliOptions {
  port: number;
  /** --port(또는 OMA_PORT)를 직접 줬는지 — 메시지에만 쓴다 */
  explicitPort: boolean;
  open: boolean;
  help: boolean;
  version: boolean;
}

export const DEFAULT_PORT = 4317;

export const HELP = `SaturnLoft — your AI agents in a local pixel office

Usage: npx saturnloft [options]

Options:
  -p, --port <n>   Port to listen on (default ${DEFAULT_PORT}, or OMA_PORT).
                   If it is taken, the next free port is used.
      --no-open    Don't open the browser
  -v, --version    Print the version
  -h, --help       Show this help

Runs only on 127.0.0.1. Stop with Ctrl+C.
Settings and API keys: ~/.oh-my-agents/config.json (OMA_CONFIG to override).
`;

const validPort = (n: number) => Number.isInteger(n) && n > 0 && n < 65536;

/** argv(노드·스크립트 제외) → 옵션. 잘못된 인자는 Error */
export function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): CliOptions {
  const o: CliOptions = { port: DEFAULT_PORT, explicitPort: false, open: true, help: false, version: false };
  if (env.OMA_PORT) {
    const n = Number(env.OMA_PORT);
    if (!validPort(n)) throw new Error(`OMA_PORT must be a port number (got "${env.OMA_PORT}")`);
    o.port = n;
    o.explicitPort = true;
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '-v' || a === '--version') o.version = true;
    else if (a === '--no-open') o.open = false;
    else if (a === '--open') o.open = true;
    else if (a === '-p' || a === '--port' || a.startsWith('--port=')) {
      const raw = a.startsWith('--port=') ? a.slice('--port='.length) : argv[++i];
      const n = Number(raw);
      if (raw === undefined || raw === '' || !validPort(n)) throw new Error(`--port needs a port number (got "${raw ?? ''}")`);
      o.port = n;
      o.explicitPort = true;
    } else throw new Error(`unknown option: ${a}`);
  }
  return o;
}

/** host:port에 지금 listen할 수 있는지 */
export function portFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen({ port, host, exclusive: true }, () => s.close(() => resolve(true)));
  });
}

/** start부터 tries개 안에서 비어 있는 첫 포트. 없으면 undefined */
export async function findFreePort(start: number, tries = 20, host = '127.0.0.1'): Promise<number | undefined> {
  for (let p = start; p < Math.min(start + tries, 65536); p++) if (await portFree(p, host)) return p;
  return undefined;
}

/** Only our own loopback URL may reach a shell-ish opener (cmd.exe parses `&|^<>` in its command line). */
const SAFE_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/;

/**
 * 브라우저 여는 명령 (플랫폼별). Windows: the command line is passed verbatim (see cli.ts), because Node's default
 * quoting turns `""` into `"\"\""`, which cmd.exe does not understand (start would take it as the target).
 */
export function openCommand(url: string, platform: NodeJS.Platform = process.platform): [string, string[]] {
  if (!SAFE_URL.test(url)) throw new Error(`refusing to open ${JSON.stringify(url)}`);
  if (platform === 'darwin') return ['open', [url]];
  if (platform === 'win32') return ['cmd', ['/d', '/s', '/c', `start "" "${url}"`]];
  return ['xdg-open', [url]];
}
