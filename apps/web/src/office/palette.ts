import type { AgentKind, AgentSource } from '@oma/shared';

/** 상태 색 — 오피스(모니터·상태 점)와 사이드 패널이 같이 쓴다. */
export const STATUS_COLORS: Record<AgentKind, number> = {
  online: 0x7aa7d9,
  offline: 0x5a5560,
  idle: 0x8f8a7e,
  thinking: 0x5b8def,
  tool: 0x4fc06a,
  writing: 0xe8e4da,
  'waiting-user': 0xf2c14e,
  error: 0xe0533f,
  done: 0x6fd08c,
};

export const STATUS_LABELS: Record<AgentKind, string> = {
  online: '접속',
  offline: '자리 비움',
  idle: '쉬는 중',
  thinking: '생각 중',
  tool: '도구 사용',
  writing: '작성 중',
  'waiting-user': '사용자 대기',
  error: '오류',
  done: '완료',
};

export function cssColor(c: number): string {
  return `#${c.toString(16).padStart(6, '0')}`;
}

/** 사무실 고정 팔레트: 따뜻한 나무 바닥 + 차분한 벽 */
export const OFFICE = {
  floorA: 0x865c3a,
  floorB: 0x7f5636,
  floorLine: 0x6c4529,
  wall: 0x4d5a66,
  wallTrim: 0x3a444e,
  baseboard: 0x2e2622,
  windowFrame: 0xd9d2c3,
  windowSky: 0x1f2c4a,
  windowStar: 0xe9e2b8,
  whiteboard: 0xeeeae0,
  whiteboardFrame: 0x9a9488,
  ink: [0x3d6fb8, 0xc0483a, 0x3f8a4e] as const,
  rack: 0x23272d,
  rackSlot: 0x353b43,
  rackLed: 0x6fd08c,
  rackLedOff: 0x2f4a36,
  panel: 0x9aa1a6,
  panelDark: 0x5d6368,
  door: 0x6b4a2f,
  doorDark: 0x553a24,
  doorKnob: 0xd8b04a,
  desk: 0xb98a5a,
  deskTop: 0xcfa070,
  deskDark: 0x8f653e,
  chair: 0x34383f,
  chairSeat: 0x454a52,
  monitorFrame: 0x2a2d33,
  screenOff: 0x15171b,
  screenIdle: 0x1b2230,
  outline: 0x1c1a1f,
  eye: 0x231f24,
  mouth: 0x6e3a34,
  white: 0xffffff,
};

export const SKIN_TONES = [0xf6d3b3, 0xe8b48f, 0xc98e66, 0xa06a45, 0x7a4b2e, 0xf1c7a0] as const;
export const HAIR_COLORS = [0x2b2220, 0x5a3a24, 0x9a5d2d, 0xd9b26a, 0x8c8c8c, 0xa8342e, 0x34495e, 0x6a4a8c] as const;
export const SHIRT_COLORS = [0x3f7cac, 0xc05746, 0x5c946e, 0xd6a03e, 0x7a5c99, 0x4a6670, 0xb4656f, 0x6d8a3b, 0x2f5d8a, 0x9c6b3f] as const;

export type Prop = 'headset' | 'cap' | 'tie' | 'glasses' | 'badge';

/** source별 소품 하나 */
export const SOURCE_PROPS: Record<AgentSource, Prop> = {
  'claude-code': 'headset',
  codex: 'cap',
  api: 'tie',
  ollama: 'glasses',
  webhook: 'badge',
  mcp: 'badge',
};

export interface Look {
  skin: number;
  hair: number;
  shirt: number;
  /** 0: 짧은 머리, 1: 긴 머리, 2: 뾰족 머리 */
  hairStyle: 0 | 1 | 2;
  prop: Prop;
}

/** FNV-1a 32bit. 같은 문자열 → 항상 같은 값. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** agentId → 외모. 같은 에이전트는 항상 같은 모습. */
export function lookFor(agentId: string, source: AgentSource): Look {
  const h = hashString(agentId);
  // 서로 다른 비트 구간을 써서 항목끼리 덜 엮이게
  const pick = <T,>(arr: readonly T[], shift: number): T => arr[(((h >>> shift) ^ (h >>> (shift + 13))) >>> 0) % arr.length]!;
  return {
    skin: pick(SKIN_TONES, 0),
    hair: pick(HAIR_COLORS, 5),
    shirt: pick(SHIRT_COLORS, 10),
    hairStyle: ((h >>> 20) % 3) as 0 | 1 | 2,
    prop: SOURCE_PROPS[source],
  };
}
