import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 실제 git·임시 저장소를 쓰는 통합 테스트가 많다. 혼자서는 1~2초지만 `pnpm -r test`로 패키지가
    // 동시에 돌거나 CI 러너(2코어)에서는 기본 5초를 넘겨 간헐적으로 실패했다 → 부하에 넉넉한 한도
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // 사용자·CI의 ~/.gitconfig(서명, 훅, 기본 브랜치)와 무관하게 같은 결과가 나오게 한다
    env: {
      GIT_CONFIG_GLOBAL: fileURLToPath(new URL('./test/gitconfig', import.meta.url)),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    },
  },
});
