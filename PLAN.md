# Oh-my-Agents — 1단계 계획 (MVP)

## Context
사용자가 이미 쓰고 있는 AI(Claude Code, Codex, API 키, Ollama, MCP/웹훅 등)를 "연결"하면,
앱이 그 AI가 살아 있고 일하고 있는지 감지해서 **픽셀 오피스 안의 캐릭터**로 보여주는 로컬 웹앱.
오피스 안의 오브젝트(화이트보드, 모니터 등)를 클릭하면 **대시보드 / 작업 그래프 뷰**가 열린다.
"일을 에이전트로 나눠 최적으로 배분하는 하네스(오케스트레이터)"는 사용자가 구조를 따로 설계할 예정이므로,
이번 단계에서는 **하네스를 끼울 수 있는 자리(인터페이스 + 이벤트 버스)** 만 만들고 실제 분배 로직은 비워 둔다.

Oh-my-Agents 폴더는 현재 비어 있음 → 신규 프로젝트. 환경: Node 24, pnpm 12 (esbuild 빌드는 pnpm-workspace.yaml의 allowBuilds로 허용), `~/.claude/projects/*/*.jsonl`(Claude Code 트랜스크립트) 존재, `~/.codex` 존재, ollama 미설치.

## 핵심 설계: "어댑터 → 통합 이벤트 → 시각화"
어떤 방식으로 연결되든 모두 하나의 이벤트 형식으로 바꾼다. 캐릭터와 대시보드는 이 이벤트만 본다.

```ts
type AgentEvent = {
  agentId: string; source: 'claude-code'|'codex'|'api'|'ollama'|'webhook'|'mcp';
  kind: 'online'|'offline'|'idle'|'thinking'|'tool'|'writing'|'waiting-user'|'error'|'done';
  detail?: string; taskId?: string; tokens?: {in:number; out:number}; ts: number;
}
```

### 어댑터 (packages/server/src/adapters/)
| 어댑터 | 감지 방식 | MVP 포함 |
|---|---|---|
| `claudeCode` | `~/.claude/projects/**/*.jsonl` 파일 감시(chokidar) → tool_use/assistant/user 라인을 이벤트로 변환. 세션 1개 = 캐릭터 1명 | ✅ |
| `webhook` | `POST /api/events`로 AgentEvent를 받음 (Claude Code hooks, 사용자 스크립트, MCP 서버 등 무엇이든) | ✅ |
| `codex` | `~/.codex/sessions` 감시 (있으면) | ✅ (간단 버전) |
| `apiKey` | 키 등록 시 ping으로 연결 확인 → "대기 중" 캐릭터 생성. 하네스가 호출할 때 이벤트 발생 | ✅ (연결 확인만) |
| `ollama` | `localhost:11434/api/ps` 폴링 | ✅ (감지만) |
| `mcp` | 2단계 | ⏭ |

어댑터 인터페이스: `{ id, detect(): Promise<boolean>, start(emit), stop() }` — 새 연결 방식 추가 = 파일 하나 추가.

### 하네스 자리 (packages/server/src/harness/)
- `Harness` 인터페이스: `plan(goal) → Task[]`, `assign(task, agents) → agentId`, `onEvent(e)`.
- 기본 구현은 `NoopHarness`(관찰만). 사용자가 나중에 짤 하네스를 여기 끼우면 됨.
- Task/의존성 데이터 모델(`Task {id, title, deps[], assignee, status}`)만 정의해 두고 그래프 뷰가 이를 그림.

## 기술 스택
- 모노레포(pnpm workspace): `apps/web`(Vite + React + TS), `packages/server`(Node + Fastify + WebSocket), `packages/shared`(타입).
- 오피스 렌더링: **PixiJS v8** (오리지널 픽셀 타일/캐릭터 — 자체 제작 또는 CC0 에셋; 특정 게임 모방 X).
- 상태: zustand. 그래프 뷰: React Flow. 저장: `~/.oh-my-agents/config.json` (연결 목록, API 키는 로컬에만).

## 화면
1. **오피스 (메인)**: 연결된 AI마다 책상 + 캐릭터. 상태별 애니메이션 — idle(앉아 쉼), thinking(말풍선 …), tool(타이핑), waiting-user(손 들기), error(빨간 느낌표), offline(자리 비움). 캐릭터 클릭 → 사이드 패널에 최근 로그.
2. **화이트보드 클릭 → 작업 그래프 뷰**(React Flow): Task 노드, 담당 에이전트 아바타, 진행 상태.
3. **모니터/서버랙 클릭 → 대시보드**: 에이전트별 상태, 토큰/비용, 이벤트 타임라인.
4. **연결 설정 화면**: "자동 감지" 결과 목록(발견된 Claude Code 세션, Codex, Ollama) + 수동 추가(API 키, 웹훅 URL 안내).

## 파일 구조 (생성 예정)
```
Oh-my-Agents/
  package.json, pnpm-workspace.yaml, tsconfig.base.json
  packages/shared/src/events.ts, task.ts
  packages/server/src/index.ts            # Fastify + ws, /api/events, /api/agents
  packages/server/src/bus.ts              # 이벤트 버스 + 에이전트 상태 집계
  packages/server/src/adapters/{claudeCode,codex,webhook,apiKey,ollama}.ts
  packages/server/src/harness/{types,noop}.ts
  apps/web/src/office/{OfficeScene,Character,sprites}.ts
  apps/web/src/views/{Dashboard,TaskGraph,Connections}.tsx
  apps/web/src/store.ts, ws.ts
```

## 구현 순서
1. 모노레포 스캐폴드 + shared 타입
2. 서버: 이벤트 버스 + WebSocket + webhook 어댑터 → `curl`로 이벤트 넣어 확인
3. Claude Code 어댑터 (트랜스크립트 감시) — 지금 이 세션이 캐릭터로 떠야 함
4. 웹: PixiJS 오피스 + 상태별 캐릭터 애니메이션
5. 클릭 → 대시보드 / 그래프 뷰, 연결 설정 화면
6. codex / ollama / apiKey 어댑터, Harness 인터페이스 + Noop

## 검증
- `pnpm dev` → 서버(예: 4317) + 웹(5173) 동시 실행.
- `curl -X POST localhost:4317/api/events -d '{"agentId":"test","source":"webhook","kind":"thinking"}'` → 오피스에 캐릭터 등장/말풍선 확인.
- 다른 터미널에서 Claude Code로 작업 → 해당 세션 캐릭터가 tool/thinking/waiting 상태로 움직이는지 확인.
- 화이트보드·모니터 클릭 시 그래프/대시보드 전환 확인 (Chrome 자동화로 스크린샷).
- server 어댑터 파서 유닛 테스트(vitest): 샘플 jsonl 라인 → AgentEvent 변환.

## 2단계 작업 큐 (2026-12-27 사용자 요청)
| 작업 | 내용 |
|---|---|
| dev-6 | 살아 있는 herdr 에이전트 항상 표시, 메인 에이전트 관제 패널, 전체 토큰·비용·컨텍스트, CPU/메모리 |
| dev-7 | 오피스 = git 저장소 단위로 분리, 로비, 오른쪽 패널 크기 조절 |
| dev-8 | 대시보드 UX/UI 개선 |
| dev-9 | 캐릭터·오피스 디자인 1차 |
| dev-10 | Git 개발물 모니터링 (읽기 전용, GitHub gh + 로컬) |
| dev-11 | Git 안전한 조작 (fetch·switch·commit·push·PR, 확인 창, 파괴적 명령 없음) |
| dev-12 | 오른쪽 패널 리사이즈 깜빡임·반응형·가시성 (dev-8 다음, dev-9 전에 진행) |
| dev-13 | 오늘·이번 주 비용, 에이전트 기록 50→500 (dev-11 전에 진행) |
| dev-14 | 화면을 꽉 채우는 오피스 (뷰포트 크기 방 + 남는 바닥 장식) — dev-13 다음, dev-11 전 |
| dev-15, 17~22 | 하네스 H1~H7 (.herdr/harness/impl-plan.md) — .oma 형식·온보딩 → 디스패처·감시·런타임 → 배정·재시도 → worktree·게이트 → 충돌 스캐너 → 역할 탭·스킬 → 혼합 오케스트레이터 |
| dev-16 | 디자인 brief-2: 토성 로고·파비콘·헤더 (brief-1 홈 스튜디오는 보류, brief-3 우주정거장 오피스 예정) |

herdr 탭: Developer(oma-master/dev/git) · Harness(oma-harness) · Design(oma-design)

## Launch push (12/31) — two dev lanes
| lane | order |
|---|---|
| oma-dev (main tree) | H3 (dev-18) → H4 (dev-20) → H5 if time |
| oma-dev-2 (worktree wt/dev2) | QA fixes (dev2-1) → launch prep: font/LICENSE/notices (dev2-2) → space-station office, brief-3 A (dev2-3) |
| oma-qa | regression after each lane lands; full pass before going public |
