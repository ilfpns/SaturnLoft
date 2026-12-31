import type { Msg } from './messages.ts';

/** Master 대화 (plan-11 D79): lead pane 상태 — 화면용 */
export type ChatLeadState = 'idle' | 'working' | 'waiting' | 'gone' | 'unknown';

/** Master 대화 기록 한 줄 (`.oma/chat/<lead>.jsonl`). text는 일반 텍스트 (Master 답 = 에이전트 출력, 가린 뒤) */
export interface ChatEntry {
  id: string;
  at: number;
  from: 'user' | 'master';
  /** 사용자 글: chat = lead pane으로, goal = 목표 입력 */
  mode?: 'chat' | 'goal';
  text: string;
  /** 사용자 글 상태: queued(일하는 중이라 대기) · sent · held(확인 대기라 보내지 않음) · expired · failed */
  state?: 'queued' | 'sent' | 'held' | 'expired' | 'failed';
  reasonMsg?: Msg;
  sentAt?: number;
  /** 보낸 직후 화면에서 다른 입력과 섞인 것 같음 → "pane에서 확인하세요" */
  check?: 'mixed';
  /** [목표로 보내기]로 생긴 Task */
  taskIds?: string[];
  /** Master 답이 가리키는 사용자 글 */
  replyTo?: string;
  /** dev-86: Master 줄인데 답 글을 못 읽었을 때의 짧은 안내 (text는 비어 있다, UI는 "터미널 열기"를 붙인다) */
  noteMsg?: Msg;
  /** NS1a 대화 턴 번호 (POST …/master/turns) — 제안 카드와 묶인다 */
  turn?: number;
}

/** GET /api/offices/:id/chat */
export interface ChatView {
  /** lead herdr 이름 (예: app-master) */
  lead?: string;
  /** [대화]를 보낼 수 있나 (lead pane이 herdr에 있음) */
  available: boolean;
  /** 못 보내는 이유 (하네스 없음·lead 없음·headless·pane 없음 …) */
  reason?: Msg;
  leadState: ChatLeadState;
  queued: number;
  /** dev-86: 서버가 답을 모으고 있는 사용자 글 id (null = 기다리지 않음). "Master가 답하는 중"은 이것만 본다 */
  awaiting?: string | null;
  /** [목표로 보내기]를 못 하는 이유 (하네스 없음·예산 도달) */
  goalBlocked?: Msg;
  entries: ChatEntry[];
}
