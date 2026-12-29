import type { AgentKind } from '@oma/shared';
import { labels } from '../i18n/index.ts';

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

export const STATUS_LABELS: Record<AgentKind, string> = labels({
  online: 'st.online',
  offline: 'st.offline',
  idle: 'st.idle',
  thinking: 'st.thinking',
  tool: 'st.tool',
  writing: 'st.writing',
  'waiting-user': 'st.waiting',
  error: 'status.errorShort',
  done: 'st.done',
});

/** Screen-reader words for the chips (UI language; the chip itself shows one English word, brief-30 §7) */
export const STATUS_ARIA: Record<AgentKind, string> = labels({
  online: 'sta.rest',
  offline: 'sta.offline',
  idle: 'sta.rest',
  thinking: 'sta.think',
  tool: 'sta.work',
  writing: 'sta.work',
  'waiting-user': 'sta.wait',
  error: 'sta.err',
  done: 'sta.done',
});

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
 * 정거장 오피스 팔레트 (brief-3 v3.1/v3.2 §3-1·3-2: 금속 패널·갑판·경고선). 오피스와 로비 미니어처가 같이 쓴다.
 * 값은 디자인 시안(.herdr/design/space/station.js renderF) 기준.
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
  // 헐 (정거장 바깥 테두리)
  hull: 0x343c5c,
  hullLight: 0x5a6488,
  hullDark: 0x262c46,
  rivet: 0x7a84a8,
  // 천장·벽: 금속 패널
  ceiling: 0x14161e,
  ceilingLight: 0xcfe0f0,
  ceilingLightEdge: 0x22262e,
  cableTray: 0x2a2f3a,
  cableTrayDot: 0x3a4252,
  wall: 0x2a2f3a,
  bulkhead: 0x242832,
  bulkheadRib: 0x1a1d24,
  seam: 0x161920,
  panelRivet: 0x5a6274,
  panelRivetShadow: 0x14161c,
  pipe: 0x3a4252,
  pipeLight: 0x4e586c,
  pipeBracket: 0x22262e,
  baseboard: 0x111318,
  // 창: 두꺼운 프레임 + 창살
  frame: 0x3a4252,
  frameDark: 0x343c4c,
  frameLight: 0x56607a,
  // 바닥: 금속 갑판 48×30 + 통풍 그릴, 통로 판 + 경고선
  deckA: 0x1d2129,
  deckB: 0x1f232c,
  deckSeam: 0x14171d,
  deckHi: 0x272c36,
  ventDark: 0x111318,
  ventLight: 0x262b34,
  walkway: 0x343a46,
  hazard: 0xe8b830,
  hazardDark: 0x1a1a1e,
  // 작업 구역: 금속 벤치 + 모니터
  benchTop: 0x7a8294,
  benchFront: 0x3a4050,
  benchEdge: 0x1a1d24,
  benchVent: 0x2a2f3c,
  leg: 0x22262e,
  divider: 0x2e4a4a,
  dividerTop: 0x4a6a6a,
  bezel: 0x15171c,
  bezelTop: 0x2e323c,
  bezelLeft: 0x2a2e38,
  neck: 0x2a2e38,
  monitorBase: 0x343844,
  monitorBaseTop: 0x4a5060,
  screenOff: 0x0b0c10,
  screenCode: 0x0d1118,
  gutter: 0x141a24,
  lineNo: 0x3a4458,
  codeKeyword: 0xc678dd,
  codeIdent: 0x9cb0d8,
  codeString: 0x98c379,
  ledOff: 0x3a2a2a,
  keyboard: 0x1a1c22,
  key: 0x4a5060,
  mouse: 0xb8bcc4,
  note: 0xf2d45c,
  // 핫스팟: 작업 보드(어두운 유리) · git 벽 화면(초록 터미널) · 서버랙 · 제어 패널 · 에어록
  boardFrame: 0x3a4252,
  boardGlass: 0x18222a,
  boardGlassTop: 0x2e3e48,
  boardLine: 0x8a9aa8,
  boardText: 0xcfd8e0,
  memos: [0x5b8def, 0x4fc06a, 0xe0533f, 0xf2d45c, 0x9fd0f0] as const,
  gitBg: 0x0d1712,
  gitText: 0x9fd0a8,
  gitDot: 0x6fd08c,
  rack: 0x15171c,
  rackTop: 0x2e323c,
  rackSlot: 0x22262e,
  rackSlotLine: 0x2e333b,
  rackLed: 0x6fd08c,
  rackLedOff: 0x1e3a28,
  panel: 0x3a4252,
  panelFace: 0x2a3040,
  panelScreen: 0x0d1712,
  lever: 0xc8ccd4,
  leverSlot: 0x1e2230,
  lampOff: 0x22262e,
  door: 0x4a5268,
  doorLine: 0x424a60,
  doorTop: 0x6a7290,
  doorSeam: 0x343a4c,
  doorInA: 0x0c1024,
  doorInB: 0x2a3a6a,
  doorGuide: 0x9fb0e8,
  porthole: 0x8a94b0,
  portholeEdge: 0x2a2f3e,
  doorLedOpen: 0xf2c14e,
  doorLedOpenDim: 0x5a4a1a,
  doorLedClosed: 0x6fd08c,
  doorLedClosedDim: 0x2a5a3a,
  spark: 0xcfe0ff,
  // 갤리
  galleyTop: 0x6a7284,
  galleyCabinet: 0x2e3440,
  galleyDoor: 0x343a48,
  galleyDoorTop: 0x444c5c,
  machine: 0x1e2230,
  machineFace: 0x2a3040,
  // 토성 네온
  neon: 0xd8f6ff,
  neonGlow: 0x9fe8ff,
  // 관측창
  glassTop: 0x080a16,
  glassLow: 0x141838,
  glassStar: 0xd8dcf0,
  glassPlanet: 0x3e3456,
  glassPlanetRim: 0x8a7aa8,
  rimTop: 0x5a6478,
  rimLow: 0x3a4252,
  rimOuter: 0x1a1d24,
  rimInner: 0x2a303e,
  rimLight: 0x6a9ad8,
  bolt: 0x7a84a0,
  boltMid: 0x4a5262,
  rail: 0x56607a,
  railPost: 0x3a4252,
  dockLight: 0x9fc8ff,
  ceilingGlow: 0xcfe0f0,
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
  outline: 0x16131a,
  white: 0xffffff,
};

/** FNV-1a 32bit. 같은 문자열 → 항상 같은 값. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
