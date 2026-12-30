import type { AgentEvent } from '@oma/shared';

/** 연결 방식 하나 = 어댑터 하나. 새 연결 방식 추가 = 파일 하나 추가. */
export interface Adapter {
  id: string;
  /** 이 환경에서 쓸 수 있는지 (설치·파일 존재 등) */
  detect(): Promise<boolean>;
  start(emit: (e: AgentEvent) => void): Promise<void> | void;
  stop(): Promise<void> | void;
  /** /api/sources에 덧붙일 정보 (선택) */
  sourceInfo?(): Record<string, unknown>;
  /** 시작한 뒤에도 지금 응답하는지 (선택; false면 /api/sources running:false — 예: herdr 서버가 꺼짐, qa-23 M2) */
  healthy?(): boolean;
}
