import type { Msg } from './messages.ts';

/** 다른 하네스와의 충돌 (plan-2 §7·§8). 오피스마다 `.oma/conflicts.json`에 기록한다 */

export type ConflictItem = 'namespace' | 'hooks' | 'instructions' | 'shared' | 'trigger' | 'permission' | 'cost';
export const CONFLICT_ITEMS: readonly ConflictItem[] = ['namespace', 'hooks', 'instructions', 'shared', 'trigger', 'permission', 'cost'];

/**
 * §8 해결 불가 충돌:
 * U1 훅이 필수 도구 차단 · U2 지시문 모순 · U3 메인 트리·브랜치 점유 · U4 두 오케스트레이터 · U5 계정 한도 소진
 * U6 Codex 역할 경계 · U7 고정한 접두사 사용 중 · U8 병합 충돌
 */
export type ConflictCode = 'U1' | 'U2' | 'U3' | 'U4' | 'U5' | 'U6' | 'U7' | 'U8';

/** 앱 권한 안의 해결 조치 (POST /api/conflicts/:id/actions/:action) */
export interface ConflictAction {
  id: string;
  label: string;
  /** label의 메시지 코드 (웹이 지금 언어로 그린다) */
  labelMsg?: Msg;
}

export interface Conflict {
  id: string;
  /** 오피스 id */
  office: string;
  item: ConflictItem;
  /** auto-resolved: 앱이 피해 간 기록 / unresolvable: 사람이 고를 것 */
  severity: 'auto-resolved' | 'unresolvable';
  code?: ConflictCode;
  /** 같은 충돌을 알아보는 열쇠 (항목:대상) */
  key: string;
  /** [무엇이] (한국어) */
  what: string;
  /** [무엇과] (한국어) */
  with: string;
  /** [이걸 빼거나 바꾸면] 해결 (한국어). auto-resolved면 앱이 한 일 */
  fix: string[];
  /** what/with/fix의 메시지 코드 (있으면 웹은 이것을 번역해 그린다) */
  whatMsg?: Msg;
  withMsg?: Msg;
  fixMsg?: Msg[];
  actions: ConflictAction[];
  /** epoch ms */
  detectedAt: number;
  /** 해결된 시각 (auto-resolved는 기록 시각, unresolvable은 조건이 사라지거나 조치한 때) */
  resolvedAt?: number;
  /** 어떻게 끝났나 (예: "조건이 사라짐", "위험 수용") */
  resolution?: string;
  resolutionMsg?: Msg;
  /** 조건이 아직 남아 있다 (auto-resolved 기록이 지금도 적용 중) */
  ongoing?: boolean;
  /** auto-resolved 기록의 정도: info = 알림만 (예: 이 저장소에 적용되지 않는 훅), warning = 막을 수도 있음 (범위 불명) */
  level?: 'info' | 'warning';
}

/** GET /api/offices/:id/conflicts */
export interface OfficeConflicts {
  conflicts: Conflict[];
  /** 마지막 검사 시각 (epoch ms) */
  scannedAt?: number;
}

export const isOpenConflict = (c: Conflict): boolean => c.severity === 'unresolvable' && c.resolvedAt === undefined;
