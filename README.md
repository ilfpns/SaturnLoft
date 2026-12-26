# Oh-my-Agents

연결된 AI(Claude Code, Codex, 웹훅 등)가 지금 무엇을 하고 있는지 **픽셀 오피스의 캐릭터**로 보여 주는 로컬 웹앱입니다.
설계와 단계별 계획은 [`PLAN.md`](PLAN.md)에 있습니다.

## 실행

```sh
pnpm i
pnpm dev
```

- 웹: **http://127.0.0.1:5173** — `localhost`가 아니라 `127.0.0.1`로 여세요. 다른 개발 서버가 `[::1]:5173`을 쓰고 있으면 `localhost`가 그쪽으로 갈 수 있습니다.
- API 서버: http://127.0.0.1:4317 (127.0.0.1에만 바인딩. 포트는 `OMA_PORT`로 바꿀 수 있음)
- 요구 사항: Node 24, pnpm (저장소의 `packageManager` 버전)

설정하지 않아도 최근 30분 안에 쓰인 Claude Code 세션(`~/.claude/projects`)과 Codex 세션(`~/.codex/sessions`)이 자동으로 캐릭터로 나타납니다. 앱은 이 파일들을 **읽기만** 합니다.

## Claude Code 훅 연결 (권장)

트랜스크립트 감시만으로도 동작하지만, 훅을 연결하면 상태가 더 빨리 바뀌고 **권한 요청 같은 "사용자 대기"** 도 잡힙니다.
앱의 **연결** 화면(사무실의 배전반을 클릭)에서 `settings.json` 스니펫을 복사해 `~/.claude/settings.json`의 `"hooks"`에 직접 붙여 넣으세요.
앱이 사용자 설정 파일을 대신 고치지는 않습니다. 각 훅은 이벤트를 `POST http://127.0.0.1:4317/api/hooks/claude`로 보내고, 서버가 꺼져 있어도 Claude Code를 막지 않습니다(`|| true`).

## 다른 AI 연결 (웹훅)

어떤 도구든 `POST /api/events`로 상태를 보고할 수 있습니다.

```sh
curl -X POST http://127.0.0.1:4317/api/events \
  -H 'content-type: application/json' \
  -d '{"agentId":"my-bot","name":"My Bot","kind":"thinking","detail":"계획 세우는 중"}'
```

`kind`: `online` `offline` `idle` `thinking` `tool` `writing` `waiting-user` `error` `done`. 필드 설명은 앱의 연결 화면에 있습니다.

캐릭터는 작업(git 저장소)별 오피스에 나뉘어 앉습니다. 작업 폴더가 없는 외부 에이전트는 `"meta": {"office": "Research"}`처럼 오피스 이름을 지정할 수 있고, 지정하지 않으면 공용 라운지에 앉습니다.

## 개발

```sh
pnpm -r typecheck
pnpm -r test
pnpm --filter @oma/web build
```

모노레포 구성: `apps/web`(Vite + React + PixiJS), `packages/server`(Fastify + ws), `packages/shared`(공통 타입).
