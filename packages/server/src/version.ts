import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// CLI 번들(packages/cli/scripts/build.mjs)이 esbuild define으로 패키지 버전을 박는다.
// 번들은 npx 캐시나 사용자 저장소 안에 놓일 수 있어 package.json·git hash를 찾아 올라가면 안 된다
declare const __OMA_VERSION__: string | undefined;
const bundled = typeof __OMA_VERSION__ === 'string' ? __OMA_VERSION__ : undefined;

/**
 * 서버 빌드 버전: `<package.json version>+<git short hash>` (git이 없으면 버전만).
 * 웹은 재연결 때 이 값이 처음 받은 값과 다르면 "새 버전" 배너를 띄운다. 시작할 때 한 번만 계산한다.
 */
export function serverVersion(dir: string = here): string {
  if (dir === here && bundled) return bundled;
  if (dir === here && cached) return cached;
  const v = computeVersion(dir);
  if (dir === here) cached = v;
  return v;
}

let cached: string | undefined;

function computeVersion(dir: string): string {
  let version = '0.0.0';
  try {
    version = (JSON.parse(readFileSync(join(dir, '..', 'package.json'), 'utf8')) as { version?: string }).version ?? version;
  } catch {
    // package.json을 못 읽어도 hash만으로 구분된다
  }
  try {
    const hash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    if (/^[0-9a-f]{4,40}$/.test(hash)) return `${version}+${hash}`;
  } catch {
    // git 저장소가 아니면 버전만
  }
  return version;
}
