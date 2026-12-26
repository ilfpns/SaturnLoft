# Oh-my-Agents

연결된 AI(Claude Code, Codex, API 키, Ollama, 웹훅/MCP)의 작업 상태를 픽셀 오피스 캐릭터로 보여주는 로컬 웹앱.
설계와 단계별 계획은 `PLAN.md`에 있다.

## 작업 오케스트레이션 (herdr)
herdr 한 탭 안에서 Claude Code 세 개가 역할을 나눠 일한다. 역할은 **herdr agent 이름**(`oma-` 접두사 + 역할)으로 구분하고,
`.claude/hooks/role-guard.sh`가 역할 밖의 작업을 막는다. herdr 밖 세션이나 이름 없는 pane은 제한이 없다.

| herdr 이름 | 위치 | 역할 정의 | 하는 일 |
|---|---|---|---|
| `oma-master` | 왼쪽 큰 pane | 이 문서 | 사용자와 대화하며 요구를 정리하고, 작업을 쪼개 `dev`·`git`에 맡기고, 결과를 검토해 보고한다. 코드는 직접 고치지 않고 git 쓰기도 하지 않는다. |
| `oma-dev` | 오른쪽 위 | `.claude/agents/developer.md` (`claude --agent developer`) | 작업 하나를 구현하고 검증까지 한다. git 쓰기 금지. |
| `oma-git` | 오른쪽 아래 | `.claude/agents/git-keeper.md` (`claude --agent git-keeper`) | 저장소·브랜치·로컬 커밋·병합. 코드 수정 금지. push는 사용자가 지시할 때만. |

### 작업 파일 규칙
작업 지시와 결과는 프로젝트의 `.herdr/tasks/`(git 무시)에 파일로 주고받는다.
- 지시: master가 `.herdr/tasks/<role>-<N>.md`를 쓰고 `herdr agent prompt oma-<role> "Read and do .herdr/tasks/<role>-<N>.md"`로 넘긴다. `N`은 역할별로 1씩 올린다.
- 결과: 담당자는 `.herdr/tasks/<role>-<N>-result.md`에 보고서를 쓰고, 마지막 줄을 `<role> done` (실패하면 `<role> failed`)으로 끝낸다. 화면에도 같은 한 줄을 남긴다.
- master는 `herdr agent wait oma-<role>` 후 결과 파일을 읽는다. 결과 파일이 없으면 `herdr agent read oma-<role> --source recent-unwrapped`로 확인한다.

### 흐름
1. master가 `PLAN.md`의 구현 순서에서 다음 작업을 고르고, 범위와 완료 기준을 적어 `dev`에게 넘긴다.
2. dev 결과를 master가 검토한다 (diff를 읽고, 필요하면 테스트를 다시 돌린다).
3. 통과하면 `git`에게 브랜치 이름과 커밋 메시지 제안을 넘겨 커밋한다.
4. master가 사용자에게 진행 상황을 짧게 보고하고, 다음 작업 전에 방향이 바뀌었는지 확인한다.

pane 재구성: 빈 쉘 pane에서 `herdr agent start oma-dev --kind claude --pane <id> -- --agent developer --permission-mode auto` (git도 같은 방식).

## 개발 규칙
- pnpm 모노레포: `apps/web` (Vite + React + PixiJS), `packages/server` (Fastify + ws), `packages/shared` (타입).
- 서버 포트 4317, 웹 5173.
- 사용자 홈의 AI 도구 설정·트랜스크립트(`~/.claude`, `~/.codex`)는 읽기만 한다.
- API 키는 `~/.oh-my-agents/config.json`(권한 600)에만 저장하고 저장소에 넣지 않는다.
- 픽셀 아트는 직접 그린 오리지널이다. 특정 게임의 캐릭터나 스타일을 따라 하지 않는다.
