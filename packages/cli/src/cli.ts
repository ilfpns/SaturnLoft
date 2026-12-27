// `npx saturnloft`: 번들된 서버(dist/server.js)를 띄우고 같은 포트에서 웹 빌드(dist/web)를 내보낸다.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findFreePort, HELP, openCommand, parseArgs } from './options.ts';

const here = dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';

function version(): string {
  try {
    return (JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function openBrowser(url: string): void {
  try {
    const [cmd, args] = openCommand(url);
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true, windowsVerbatimArguments: process.platform === 'win32' });
    child.on('error', () => console.log(`  Open ${url} in your browser.`));
    child.unref();
  } catch {
    console.log(`  Open ${url} in your browser.`);
  }
}

async function main(): Promise<void> {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`saturnloft: ${(e as Error).message}\n\n${HELP}`);
    process.exit(2);
  }
  if (opts.help) return void console.log(HELP);
  if (opts.version) return void console.log(version());

  const webDir = join(here, 'web');
  if (!existsSync(join(webDir, 'index.html'))) {
    console.error(`saturnloft: web build missing at ${webDir} (broken install?)`);
    process.exit(1);
  }
  const port = await findFreePort(opts.port);
  if (port === undefined) {
    console.error(`saturnloft: no free port in ${opts.port}–${opts.port + 19} on ${HOST}. Try --port <n>.`);
    process.exit(1);
  }
  if (port !== opts.port) console.log(`  Port ${opts.port} is in use — using ${port} instead.`);

  // 서버는 env로 설정을 읽는다 (OMA_CONFIG 등 기존 env 그대로 통한다). 시작이 끝나면(listen 후) import가 풀린다
  process.env.OMA_PORT = String(port);
  process.env.OMA_WEB_DIR = webDir;
  await import(pathToFileURL(join(here, 'server.js')).href);

  const url = `http://${HOST}:${port}`;
  if (opts.open) openBrowser(url);
}

await main();
