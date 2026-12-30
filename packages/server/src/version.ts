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
 * 서버 빌드 버전: `<앱 버전>+<git short hash>` (git이 없으면 버전만). 앱 버전 = packages/cli(saturnloft)의 package.json.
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

const versionOf = (file: string): string | undefined => {
  try {
    const v = (JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' && v ? v : undefined;
  } catch {
    return undefined;
  }
};

/**
 * 소스에서 돌 때(개발): 앱 버전은 배포 패키지(`packages/cli`, npm `saturnloft`)의 버전 — 번들의 __OMA_VERSION__, /api/info와 같은 값.
 * 서버 패키지 자체의 package.json 버전(내부용)은 쓰지 않는다 (dev-74 리뷰: About에 0.4.0이 보였음). cli가 없으면 그 package.json
 */
function computeVersion(dir: string): string {
  // package.json을 못 읽어도 hash만으로 구분된다
  const version = versionOf(join(dir, '..', '..', 'cli', 'package.json')) ?? versionOf(join(dir, '..', 'package.json')) ?? '0.0.0';
  try {
    const hash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    if (/^[0-9a-f]{4,40}$/.test(hash)) return `${version}+${hash}`;
  } catch {
    // git 저장소가 아니면 버전만
  }
  return version;
}
