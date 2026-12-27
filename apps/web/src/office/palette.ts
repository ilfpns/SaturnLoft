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

/** 색을 어둡게/밝게 (factor < 1 어둡게) */
export function shade(color: number, factor: number): number {
  const ch = (s: number) => Math.max(0, Math.min(255, Math.round(((color >> s) & 0xff) * factor)));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** 두 색 사이 (t=0 → a, t=1 → b) */
export function mixColor(a: number, b: number, t: number): number {
  const k = Math.max(0, Math.min(1, t));
  const ch = (s: number) => Math.round(((a >> s) & 0xff) * (1 - k) + ((b >> s) & 0xff) * k);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/**
 * 정거장 오피스 팔레트 (brief-3 A-2). 오피스와 로비 미니어처가 같이 쓴다.
 * 값은 디자인 시안(.herdr/design/space/station.js renderC) 기준.
 */
export const STATION = {
  // 우주
  spaceTop: 0x070912,
  spaceLow: 0x10142a,
  nebula: 0x1c1638,
  star: 0xd8dcf0,
  starDim: 0x8088b0,
  planetA: 0x3a3048,
  planetB: 0x443856,
  planetLit: 0x9a8aa8,
  planetRingFront: 0x6a6080,
  planetRingBack: 0x4a4460,
  // 헐
  hull: 0x343c5c,
  hullLight: 0x5a6488,
  hullDark: 0x262c46,
  rivet: 0x7a84a8,
  // 뒷벽·천장
  wall: 0x262c40,
  wallLine: 0x2a3046,
  ceiling: 0x141828,
  ceilingLight: 0xd8d2b8,
  pipe: 0x343a50,
  pipeLight: 0x4a5270,
  pipeBracket: 0x22263a,
  // 통창
  frame: 0x46506e,
  frameDark: 0x3a4260,
  led: 0x6a7ab8,
  ledBright: 0x9fb0e8,
  // 바닥
  tileA: 0x2c3246,
  tileB: 0x30364c,
  grout: 0x262b3e,
  // 책상
  deskTop: 0xa27a52,
  deskFront: 0x6e5038,
  deskEdge: 0x4a3426,
  leg: 0x2a2c34,
  monitor: 0x1c1f26,
  screenOff: 0x12151c,
  chair: 0x3a4256,
  chairBack: 0x46506a,
  keyboard: 0x2a2c34,
  key: 0x5a6070,
  mouse: 0xd8d8d8,
  note: 0xf2d45c,
  // 소품
  pot: 0xa65a3a,
  potLight: 0xcfc6b4,
  leaf: 0x4f8a4a,
  leafLight: 0x5f9e58,
  lampMetal: 0x8a8f9c,
  lampShade: 0xe0533f,
  lampBulb: 0xfff0c8,
  mug: 0xe8e2d4,
  // 라운지
  sofaLight: 0x7a9a88,
  cushionA: 0xe8c070,
  cushionB: 0xc0605a,
  rugEdge: 0xc89a6a,
  tableTop: 0x8a6446,
  tableLeg: 0x5a4232,
  floorLamp: 0x3a3430,
  floorLampShade: 0xf0dcae,
  warmGlow: 0xffb35a,
  // 커피 바
  barTop: 0x9a7350,
  barCabinet: 0x5a4232,
  barEdge: 0x3a2a20,
  machine: 0x2e3240,
  machineFace: 0x3a3e4e,
  neon: 0xd8f6ff,
  neonGlow: 0x9fe8ff,
  shelf: 0x7a5a40,
  pendant: 0x2e3240,
  pendantGlow: 0xffc070,
  // 핫스팟
  whiteboard: 0xe8e6de,
  whiteboardEdge: 0x9a9890,
  boardText: 0x2c2f38,
  ink: [0x3d6fb8, 0xc0483a, 0x3f8a4e] as const,
  memos: [0xf2d45c, 0x7cc47f, 0xe0624f, 0x9fd0f0] as const,
  screenBezel: 0x1a1f2e,
  screenBg: 0x0c1424,
  screenText: 0x9fd0f0,
  rack: 0x1d2130,
  rackSlot: 0x2c3246,
  rackLed: 0x6fd08c,
  rackLedOff: 0x26382c,
  airlock: 0x4a5472,
  airlockDark: 0x343c5c,
  airlockGlass: 0x0c1424,
  hazard: 0xf2c14e,
  comms: 0x3a4260,
  commsFace: 0x232a3e,
  lampOff: 0x3a3a44,
  white: 0xffffff,
  outline: 0x10121c,
};

/** 사무실 고정 팔레트: 밤 사무실 — 어두운 나무 판자 바닥, 차분한 남색 벽. 오피스·로비 미니어처가 같이 쓴다. */
export const OFFICE = {
  // 바닥: 나무 판자 (판자마다 세 톤 중 하나, 이음매는 어둡게)
  plank: [0x5b4130, 0x553c2c, 0x604533] as const,
  plankSeam: 0x3b2a1f,
  plankGrain: 0x4d3727,
  // 벽: 위 몰딩, 벽면, 아래 징두리(조금 어둡게), 걸레받이
  wall: 0x36414e,
  wallLow: 0x2f3844,
  wallTrim: 0x27303a,
  molding: 0x55616f,
  moldingDark: 0x222a33,
  baseboard: 0x211b18,
  baseboardTop: 0x3a302a,
  // 창밖 밤하늘
  windowFrame: 0xb9b2a4,
  windowFrameDark: 0x8b857a,
  skyTop: 0x0f1730,
  skyLow: 0x1c2950,
  windowStar: 0xe9e2b8,
  starDim: 0x7d8299,
  moon: 0xe6dfc0,
  cloud: 0x2c3858,
  cloudLight: 0x3a4870,
  // 러그 (책상 구역마다 하나, agentId로 고름)
  rugs: [0x3a4658, 0x4a3b4f, 0x384d45, 0x504036] as const,
  whiteboard: 0xe6e2d6,
  whiteboardFrame: 0x8f897d,
  ink: [0x3d6fb8, 0xc0483a, 0x3f8a4e] as const,
  boardText: 0x2c2f38,
  rack: 0x1d2026,
  rackSlot: 0x2e333b,
  rackLed: 0x6fd08c,
  rackLedOff: 0x26382c,
  panel: 0x8c949a,
  panelDark: 0x51575c,
  lampOff: 0x3a3a34,
  door: 0x5e4129,
  doorDark: 0x4a321f,
  doorKnob: 0xd8b04a,
  // 소품
  potA: 0xa65a3a,
  potB: 0x4f6470,
  potC: 0xcfc6b4,
  leaf: 0x4f8a4a,
  leafDark: 0x35633a,
  leafLight: 0x74b067,
  book: [0x9c3d36, 0x3d6a9c, 0xc49a3c, 0x4f7f4a, 0x7a4f8c] as const,
  shelf: 0x6b4a30,
  shelfDark: 0x47301f,
  metal: 0x9aa0a8,
  metalLight: 0xc4c9cf,
  metalDark: 0x5f656d,
  water: 0x6fb6e0,
  waterLight: 0xa9dcf5,
  coffee: 0x5a3a26,
  cable: 0x15161a,
  // 바닥 장식 (화면을 채우는 방의 빈 바닥)
  sofa: [0x46597a, 0x7a4a46, 0x4b6a52, 0x6a5a3e] as const,
  locker: 0x56667a,
  lockerDark: 0x3c4756,
  printer: 0xd6d2c6,
  printerDark: 0x8e8a80,
  lampShade: 0xe9d49a,
  lampGlow: 0xffe3a0,
  meetingTable: 0x7d5a3c,
  meetingTableTop: 0x946c48,
  clockFace: 0xeeeae0,
  clockRim: 0x6b4a30,
  // 책상·의자
  desk: 0xa77c52,
  deskTop: 0xbf9165,
  deskDark: 0x7f5a37,
  bossDesk: 0x6e4330,
  bossDeskTop: 0x86543b,
  bossDeskDark: 0x4f2f22,
  bossTrim: 0xd9a845,
  chair: 0x2c3036,
  chairSeat: 0x3c4149,
  bossChair: 0x5e2a2a,
  bossChairLight: 0x7a3a36,
  monitorFrame: 0x24272d,
  screenOff: 0x121418,
  screenIdle: 0x18202d,
  // git 게시판 (코르크판 + 메모)
  corkFrame: 0x5a3d26,
  corkFrameLight: 0x7d5735,
  cork: 0xb98a55,
  corkDot: 0x9c7142,
  paper: 0xf1ead8,
  memoYellow: 0xf2d45c,
  memoRed: 0xe0624f,
  memoGreen: 0x7cc47f,
  memoAmber: 0xe9a23b,
  pin: 0xc0392b,
  // 명패
  plate: 0x2a211b,
  plateEdge: 0x8a6a48,
  plateBoss: 0x3a2a14,
  // 왕관
  crown: 0xf5c542,
  crownDark: 0xb07d1e,
  crownLight: 0xfff0b0,
  gem: 0xe0533f,
  gemBlue: 0x5b8def,
  // 캐릭터 공통
  outline: 0x16131a,
  eye: 0x1f1b22,
  mouth: 0x6e3a34,
  white: 0xffffff,
  shirtWhite: 0xe8e4da,
  shoe: 0x221e1c,
  // source 소품
  headsetBand: 0x1f2026,
  headsetCup: 0xe8763a,
  capTop: 0x22b5a0,
  capBrim: 0x14786a,
  tieRed: 0xd8342e,
  tieDark: 0x9a201c,
  tieClip: 0xf2c14e,
  glassFrame: 0x101014,
  glassLens: 0xcdeefb,
  badgeCard: 0xf4f1ea,
  badgeStrap: 0x3d6fb8,
};

export const SKIN_TONES = [0xf6d3b3, 0xe8b48f, 0xc98e66, 0xa06a45, 0x7a4b2e, 0xf1c7a0] as const;
/** 머리색: 금색 계열은 뺐다 (멀리서 왕관처럼 보이지 않게) */
export const HAIR_COLORS = [0x2b2220, 0x5a3a24, 0x9a5d2d, 0xc46a8a, 0x8c8c8c, 0xa8342e, 0x34495e, 0x6a4a8c] as const;
export const SHIRT_COLORS = [0x3f7cac, 0xc05746, 0x5c946e, 0xd6a03e, 0x7a5c99, 0x4a6670, 0xb4656f, 0x6d8a3b, 0x2f5d8a, 0x9c6b3f] as const;
export const PANTS_COLORS = [0x2e3440, 0x3b4a6b, 0x4a3f35, 0x2f3a30, 0x3a3346] as const;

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

/** 헤어스타일: 짧은 머리, 긴 머리, 뾰족 머리, 단발, 포니테일, 삭발, 곱슬, 옆 가르마 */
export const HAIR_STYLES = ['crop', 'long', 'spiky', 'bob', 'ponytail', 'buzz', 'curly', 'swept'] as const;
export type HairStyle = (typeof HAIR_STYLES)[number];
/** 체형: 마름, 보통, 넓음 (몸통 폭 8/10/12px) */
export const BODY_TYPES = ['slim', 'regular', 'broad'] as const;
export type BodyType = (typeof BODY_TYPES)[number];
/** 옷: 무지, 줄무늬, 후드, 셔츠+타이 */
export const OUTFITS = ['plain', 'stripe', 'hoodie', 'shirt'] as const;
export type Outfit = (typeof OUTFITS)[number];

export interface Look {
  skin: number;
  hair: number;
  shirt: number;
  pants: number;
  hairStyle: HairStyle;
  body: BodyType;
  outfit: Outfit;
  /** 책상 러그 색 번호 (OFFICE.rugs) */
  rug: number;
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

/** 32bit 정수 섞기 (항목마다 다른 소금으로 독립적인 값을 뽑는다) */
function mix(h: number, salt: number): number {
  let x = (h ^ Math.imul(salt, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

/** agentId → 외모. 같은 에이전트는 항상 같은 모습. */
export function lookFor(agentId: string, source: AgentSource): Look {
  const h = hashString(agentId);
  // 항목마다 소금을 달리해 서로 덜 엮이게
  const pick = <T,>(arr: readonly T[], salt: number): T => arr[mix(h, salt) % arr.length]!;
  return {
    skin: pick(SKIN_TONES, 1),
    hair: pick(HAIR_COLORS, 2),
    shirt: pick(SHIRT_COLORS, 3),
    pants: pick(PANTS_COLORS, 4),
    hairStyle: pick(HAIR_STYLES, 5),
    body: pick(BODY_TYPES, 6),
    outfit: pick(OUTFITS, 7),
    rug: mix(h, 8) % OFFICE.rugs.length,
    prop: SOURCE_PROPS[source],
  };
}

/** 외모를 문자열 키로 (그림 캐시용) */
export function lookKey(l: Look): string {
  return `${l.skin}.${l.hair}.${l.shirt}.${l.pants}.${l.hairStyle}.${l.body}.${l.outfit}.${l.prop}`;
}
