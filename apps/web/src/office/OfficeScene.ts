// CSP: the static build forbids eval; Pixi's polyfilled shader/uniform sync then avoids new Function (must load before Application)
import 'pixi.js/unsafe-eval';
import { Application, Container, Graphics, Rectangle, Text, TextureStyle, type TextStyleOptions } from 'pixi.js';
import type { AgentState } from '@oma/shared';
import type { View } from '../store.ts';
import { allowedView, REMOTE } from '../remote/mode.ts';
import { DeskView } from './Character.ts';
import { screenFor } from './anim.ts';
import { hideOfflineDuplicates, layoutKey, orderAgents, visibleInOffice, type LayoutAgent, type Rect } from './layout.ts';
import { hashString, OFFICE, STATION, STATUS_ARIA, STATUS_COLORS } from './palette.ts';
import { nameFont, PIXEL_FONT, truncateName, UI_FONT } from './fonts.ts';
import {
  assignSlots,
  computeStation,
  contentHeight,
  DESK_GEOM,
  placeKey,
  placePoint,
  restModulesFor,
  routeBetween,
  stationFit,
  stationOffset,
  type Place,
  type Station,
} from './station.ts';
import { fadeAlpha, isResting, isWorking, poseFor, poseFrame, SLEEP_AFTER_MS, starColor, STAR_WHITE, type StarPose } from './star.ts';
import { OfflineView, StarView } from './StarView.ts';
import { glowSprite, SpaceBackdrop } from './space.ts';
import { BOARD_ROWS, boardGeom, HISTORY_LEN, RestZoneView } from './rest.ts';
import {
  drawAirlock,
  drawAirlockDoor,
  drawBoardInfo,
  drawComms,
  drawCommsLamps,
  drawFloor,
  drawGalley,
  drawGitScreen,
  drawGitScreenInfo,
  drawHull,
  drawNeon,
  drawRack,
  drawRackLeds,
  drawSpark,
  drawWall,
  drawWhiteboard,
  drawWindows,
  gitBoardChars,
  rackLedKey,
  type BoardInfo,
  type GitBoardInfo,
} from './sprites.ts';
import { boardBranch } from '../repo.ts';
import { easeInOut, makeMove, moveState, reverseMove, type Move, type Pt } from './walk.ts';
import { labels, t } from '../i18n/index.ts';
import { clampPan, DRAG_THRESHOLD, revealDelta, wheelDelta } from './pan.ts';

const NAME_MAX = 14;

export interface SceneInput {
  agents: Record<string, AgentState>;
  firstSeen: readonly string[];
  selectedAgentId: string | null;
  /** 메인 에이전트 (첫 책상·토성 고리) */
  mainId?: string | undefined;
  /** 방 분위기: 서버랙 LED·통신 패널 램프·화이트보드 숫자 */
  ambient?: Ambient | undefined;
  /** 벽면 소형 화면(git) 내용 (없으면 저장소가 아닌 오피스) */
  repo?: Omit<GitBoardInfo, 'branch'> & { branch: string } | undefined;
  /** 오피스 id: 책상 소품·라운지 색의 시드 (새로고침해도 같다) */
  officeId?: string | null | undefined;
  /** 다른 하네스와의 해결 불가 충돌 수 (배전반 경고등) */
  conflicts?: number | undefined;
}

export interface Ambient extends BoardInfo {
  /** 건물 전체에서 일하는 에이전트 / 전체 (랙 LED) */
  buildingWorking: number;
  buildingTotal: number;
  /** 연결된(살아 있는 에이전트가 있는) source 종류 수 (통신 패널 램프) */
  sources: number;
}

/** prefers-reduced-motion: 걷기 대신 fade, 떨림·깜빡임·숨쉬기 없음 */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface SceneCallbacks {
  onSelect: (id: string) => void;
  onView: (view: View) => void;
  /** 벽면 소형 화면(git) → 저장소 패널 */
  onRepo?: () => void;
  /** 키보드용 버튼 자리가 바뀌었을 때 (캔버스 위 투명 버튼 레이어) */
  onTargets?: (targets: A11yTarget[]) => void;
  /** pointer over a desk (null = left) — the view shows a "[kind] tool name" tooltip */
  onHover?: (agentId: string | null) => void;
}

/** 오브젝트를 눌렀을 때 갈 곳: 뷰 또는 저장소 패널 */
export type SpotTarget = View | 'repo';

/** 캔버스 위 투명 버튼 하나 (화면 CSS px, 캔버스 기준) — Tab으로 오브젝트·에이전트에 닿게 */
export interface A11yTarget {
  key: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  agentId?: string;
  spot?: SpotTarget;
}

/** 오브젝트 이름표(영문 픽셀 글자) → 스크린 리더용 한국어 이름 */
const SPOT_LABELS: Record<string, string> = labels({
  graph: 'spot.graph',
  repo: 'spot.repo',
  dashboard: 'spot.dashboard',
  lobby: 'spot.lobby',
  connections: 'spot.connections',
});

function parentOf(a: AgentState): string | undefined {
  const p = a.meta?.parent;
  return typeof p === 'string' && p ? p : undefined;
}

interface Label {
  name: Text;
  dot: Graphics;
  /** 책상 앞 명패 (글자 크기에 맞춰 그린다) */
  plate: Graphics;
  boss: boolean;
  away: Text;
  /** 정거장 좌표 (명패 가운데) */
  x: number;
  y: number;
  /** "자리 비움" 위치 (빈 의자 위) */
  awayX: number;
  awayY: number;
}

interface Hotspot {
  rect: Rect;
  label: Text;
  view: SpotTarget;
  glow: Graphics;
}

/** 별 하나의 자리·이동 상태 */
interface Motion {
  place: Place;
  key: string;
  pos: Pt;
  dir: 1 | -1;
  move?: { m: Move; from: string } | undefined;
  fade?: { from: Pt; to: Pt; at: number } | undefined;
}

/** 에어록으로 들어오는 새 에이전트 (brief-3 §3-3) */
interface Arrival {
  /** 줄 선 차례 (0.8s 간격) */
  startAt: number;
  /** 문이 다 열리고 빛 고리가 번지기 시작한 시각 */
  sparkAt?: number | undefined;
  /** 걷기 시작 */
  walkAt?: number | undefined;
  /** 자리에 도착 (그 뒤 1.5s 지나면 문이 닫힌다) */
  doneAt?: number | undefined;
}

/** 에어록으로 나가는 에이전트 (offline이 됨): 빈 책상에서 문까지 걷는 별 */
interface Leaver {
  view: StarView;
  pos: Pt;
  dir: 1 | -1;
  move?: Move | undefined;
  walkDoneAt?: number | undefined;
  sparkAt?: number | undefined;
  /** reduced-motion: 자리에서 fade-out만 */
  fadeAt?: number | undefined;
}

/** 빛 고리: 번지기 1.2s, 줄어들기 1s. 별은 번지기 0.8s에 나타나고 1.2s에 걷기 시작 */
const SPARK_IN_MS = 1200;
const SPARK_OUT_MS = 1000;
const APPEAR_MS = 800;
/** 여러 명이 동시에 생기면 이 간격으로 줄지어 들어온다 */
const QUEUE_MS = 800;
/** 문 여닫이 시간 */
const DOOR_MS = 1500;
/** 도착 뒤 문이 닫히기까지 */
const CLOSE_AFTER_MS = 1500;
/** 쉬는 인원이 줄어도 이만큼 지나야 휴식 모듈을 줄인다 (늘릴 때는 바로) */
const MODULE_HOLD_MS = 10_000;
/** 운영 보드 스파크라인 기록 간격 */
const HISTORY_MS = 1000;
/** 처음 그리거나 오피스를 바꾼 직후 이 시간 동안 보이는 에이전트는 "새로 들어옴"이 아니다 */
const SEED_MS = 2500;

/**
 * 정거장 오피스. 우주 배경(화면 고정) · 정거장(논리 좌표, 정수 배율) · 글자 레이어(확대하지 않음).
 * 에이전트 집합·열·줄이 바뀔 때만 다시 만들고, 매 프레임엔 별의 자리·포즈와 화면만 갱신한다.
 */
export class OfficeScene {
  private app: Application | undefined;
  private backdrop: SpaceBackdrop | undefined;
  private readonly room = new Container();
  private readonly text = new Container();
  private staticLayer = new Container();
  private chairLayer = new Container();
  private starLayer = new Container();
  private deskLayer = new Container();
  private glowLayer = new Container();
  private spotText = new Container();
  private station: Station | undefined;
  private key = '';
  private geomKey = '';
  private desks = new Map<string, DeskView>();
  private deskList: DeskView[] = [];
  private stars = new Map<string, StarView>();
  private offline = new Map<string, OfflineView>();
  private deskOf = new Map<string, number>();
  private outsideOf = new Map<string, number>();
  private rest = new Map<string, number>();
  private restKey = '';
  private motion = new Map<string, Motion>();
  private restView: RestZoneView | undefined;
  /** 운영 보드 스파크라인: 최근 1분 활동량 (1초마다) */
  private history: number[] = [];
  private lastSample = 0;
  private labels = new Map<string, Label>();
  private hotspots: Hotspot[] = [];
  private leds = new Graphics();
  private lamps = new Graphics();
  private board = new Graphics();
  private gitInfo = new Graphics();
  private doorG = new Graphics();
  private sparkG = new Graphics();
  private drawn = { leds: '', lamps: '', board: '', git: '', door: '', spark: '' };
  /** 에어록 문 열림 정도 0~1 (선형으로 움직이고, 그릴 때 ease-in-out) */
  private door = { p: 0 };
  private arrivals = new Map<string, Arrival>();
  private leavers = new Map<string, Leaver>();
  private lastArrivalStart = -Infinity;
  /** 지난 배치에서 정거장 안에 있던(offline이 아닌) 에이전트 */
  private liveKnown = new Set<string>();
  private seededOffice: string | null | undefined = undefined;
  private seedUntil = 0;
  private lastTick = 0;
  private reduced = prefersReducedMotion();
  private motionQuery: MediaQueryList | undefined;
  private readonly onMotion = (e: MediaQueryListEvent) => {
    this.reduced = e.matches;
  };
  private input: SceneInput = { agents: {}, firstSeen: [], selectedAgentId: null };
  /** agentId → 현재 상태가 시작된 시각 */
  private since = new Map<string, { status: string; at: number }>();
  private fit = { scale: 2, x: 0, y: 0 };
  private cols = 0;
  /** 지금 휴식(관제) 모듈 수와, 원하는 수가 그보다 적어지기 시작한 시각 */
  private mods = 1;
  private modsLowSince: number | undefined;
  private contentH = 0;
  private lastRecheck = 0;
  private relayouts = 0;
  private poses = new Map<string, StarPose | 'outside' | 'arriving' | 'leaving'>();
  /** 정거장이 화면보다 클 때 옮긴 양 (CSS px): 세로는 긴 정거장, 가로는 좁은 화면(1024 등) */
  private scrollX = 0;
  private scrollY = 0;
  private maxScrollX = 0;
  private maxScroll = 0;
  private readonly onWheel = (e: WheelEvent) => {
    const max = { x: this.maxScrollX, y: this.maxScroll };
    if (max.x <= 0 && max.y <= 0) return;
    e.preventDefault();
    const d = wheelDelta(e, max);
    this.panTo(this.scrollX + d.x, this.scrollY + d.y);
  };
  /** 끌어서 옮기기: 누른 자리와 그때의 이동량. 문턱을 넘게 움직였으면 이번 누름의 클릭(tap)은 무시한다 */
  private drag: { id: number; x: number; y: number; sx: number; sy: number } | undefined;
  private dragged = false;
  private readonly onPointerDown = (e: PointerEvent) => {
    this.dragged = false;
    if (e.button !== 0 || (this.maxScrollX <= 0 && this.maxScroll <= 0)) return;
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: this.scrollX, sy: this.scrollY };
  };
  private readonly onPointerMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!this.dragged && Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
    if (!this.dragged) {
      this.dragged = true;
      this.host.classList.add('panning');
    }
    this.panTo(d.sx - dx, d.sy - dy);
  };
  private readonly onPointerUp = (e: PointerEvent) => {
    if (!this.drag || e.pointerId !== this.drag.id) return;
    this.drag = undefined;
    this.host.classList.remove('panning');
  };
  /** 끌기 직후의 클릭은 버린다 (에이전트·오브젝트를 누른 채 끌어도 패널이 열리지 않게) */
  private tap<A extends unknown[]>(fn: (...a: A) => void): (...a: A) => void {
    return (...a) => {
      if (!this.dragged) fn(...a);
    };
  }
  private destroyed = false;
  private observer: ResizeObserver | undefined;

  /**
   * fitBox: 정거장을 배치할 영역 (없으면 host 전체). 캔버스는 host 전체에 그리되(떠 있는 유리 패널 밑까지 우주가 깔리게)
   * 정거장은 패널에 가리지 않는 이 영역 가운데에 놓는다.
   */
  constructor(
    private readonly host: HTMLElement,
    private readonly cb: SceneCallbacks,
    private readonly fitBox?: HTMLElement,
  ) {}

  /**
   * 정거장 배치 영역 (host 기준 CSS px): fitBox가 있으면 그 자리 — 셸의 떠 있는 유리(왼쪽 메뉴·머리 줄·기록 바·패널)를 뺀 곳.
   * 캔버스는 host 전체에 그리고 정거장만 이 영역 가운데에 놓는다
   */
  private get fitRect(): { x: number; y: number; w: number; h: number } {
    const hw = Math.max(1, this.host.clientWidth);
    const hh = Math.max(1, this.host.clientHeight);
    const b = this.fitBox;
    if (!b) return { x: 0, y: 0, w: hw, h: hh };
    const x = Math.max(0, Math.min(hw - 1, b.offsetLeft));
    const y = Math.max(0, Math.min(hh - 1, b.offsetTop));
    return { x, y, w: Math.max(1, Math.min(hw - x, b.clientWidth)), h: Math.max(1, Math.min(hh - y, b.clientHeight)) };
  }

  /** 사용자 확대 단계 (도구 막대 +/−). 정거장 배율은 정수라 한 단계 = 배율 ±1 */
  private zoom = 0;
  /** 맞춤 배율 (stationFit이 고른 값, 확대 전) */
  private baseScale = 2;

  /** 지금 배율 / 맞춤 배율 (%) */
  zoomPercent(): number {
    return Math.round((this.fit.scale / Math.max(1, this.baseScale)) * 100);
  }

  /** 도구 막대: +1 / −1 단계 (배율 1~8). 바꾼 뒤 배율 % */
  zoomBy(step: number): number {
    const next = Math.max(1, Math.min(8, this.baseScale + this.zoom + step)) - this.baseScale;
    if (next !== this.zoom) {
      this.zoom = next;
      this.applyFit();
    }
    return this.zoomPercent();
  }

  /** 맞춤: 확대를 풀고 이동도 처음으로 */
  zoomFit(): number {
    this.zoom = 0;
    this.scrollX = 0;
    this.scrollY = 0;
    this.applyFit();
    return this.zoomPercent();
  }

  async init(): Promise<void> {
    TextureStyle.defaultOptions.scaleMode = 'nearest';
    const app = new Application();
    await app.init({
      width: Math.max(1, this.host.clientWidth),
      height: Math.max(1, this.host.clientHeight),
      background: STATION.spaceTop,
      antialias: false,
      roundPixels: true,
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
      preference: 'webgl',
    });
    if (this.destroyed) {
      app.destroy({ removeView: true }, { children: true });
      return;
    }
    this.app = app;
    this.backdrop = new SpaceBackdrop();
    // qa-22 N8: the picture is decorative for assistive tech — the agents are the buttons in OfficeView's .office-a11y group
    app.canvas.setAttribute('aria-hidden', 'true');
    this.host.appendChild(app.canvas);
    app.stage.addChild(this.backdrop.root, this.room, this.text);
    app.ticker.add(() => this.tick());
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.host);
    if (this.fitBox) this.observer.observe(this.fitBox);
    this.host.addEventListener('wheel', this.onWheel, { passive: false });
    this.host.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    if (typeof window.matchMedia === 'function') {
      this.motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.motionQuery.addEventListener('change', this.onMotion);
    }
    this.seedUntil = performance.now() + SEED_MS;
    this.rebuild(true);
  }

  /** 디버그·스크린샷용: 정거장 크기와 배율 */
  roomInfo(): { scale: number; cols: number; rows: number; modules: number; restCap: number; shelves: number; width: number; height: number; offsetX: number; offsetY: number; relayouts: number; pan: { x: number; y: number; maxX: number; maxY: number } } | null {
    const st = this.station;
    if (!st) return null;
    return { scale: this.fit.scale, cols: st.cols, rows: st.rows, modules: st.consoles.length, restCap: st.restCap, shelves: st.shelves.length, width: st.width, height: st.height, offsetX: this.fit.x, offsetY: this.fit.y, relayouts: this.relayouts, pan: { x: this.scrollX, y: this.scrollY, maxX: this.maxScrollX, maxY: this.maxScroll } };
  }

  /** 디버그·스크린샷용: 콘솔 자리를 받은 에이전트 → 자리 번호 */
  restSeats(): Record<string, number> {
    return Object.fromEntries(this.rest);
  }

  /** 디버그·스크린샷용: 운영 보드 막대 (BOARD_ROWS 순서의 인원과 길이) */
  boardBars(): { rows: readonly string[]; counts: number[]; lengths: number[] } {
    const counts = this.statusCounts();
    const w = this.station?.opsBoard.w ?? 142;
    return { rows: BOARD_ROWS, counts, lengths: RestZoneView.bars(counts, boardGeom(w).barMax) };
  }

  /** 스토어가 바뀔 때마다 호출. 레이아웃 키가 바뀌었을 때만 다시 만든다. */
  setInput(input: SceneInput): void {
    this.input = input;
    if (!this.app) return;
    this.rebuild(false);
    this.applySelection();
    this.refreshLabels();
  }

  setActive(active: boolean): void {
    if (!this.app) return;
    if (active) {
      this.app.ticker.start();
      this.resize();
    } else this.app.ticker.stop();
  }

  destroy(): void {
    this.destroyed = true;
    this.observer?.disconnect();
    this.host.removeEventListener('wheel', this.onWheel);
    this.host.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.motionQuery?.removeEventListener('change', this.onMotion);
    this.app?.destroy({ removeView: true }, { children: true });
    this.app = undefined;
  }

  /** 디버그·스크린샷용: 에이전트 책상의 화면(CSS px, 캔버스 기준) 좌표 (누르면 선택된다) */
  agentPoint(id: string): { x: number; y: number } | null {
    const st = this.station;
    const d = st && this.deskOf.get(id);
    if (!st || d === undefined) return null;
    const slot = st.desks[d]!;
    const h = DESK_GEOM.hit;
    return this.toScreen(slot.x + h.x + h.w / 2, slot.y + h.y + h.h / 2 + 8);
  }

  /** 디버그·스크린샷용: 별의 지금 화면 좌표 */
  starPoint(id: string): { x: number; y: number } | null {
    const m = this.motion.get(id);
    if (m) return this.toScreen(m.pos.x, m.pos.y);
    const l = this.leavers.get(id);
    if (l) return this.toScreen(l.pos.x, l.pos.y);
    const st = this.station;
    const o = this.outsideOf.get(id);
    return st && o !== undefined ? this.toScreen(st.outside[o]!.x, st.outside[o]!.y) : null;
  }

  /** 디버그·스크린샷용: 뷰로 가는 오브젝트의 화면 좌표 */
  hotspotPoint(view: SpotTarget): { x: number; y: number } | null {
    const h = this.hotspots.find((s) => s.view === view);
    return h ? this.toScreen(h.rect.x + h.rect.w / 2, h.rect.y + h.rect.h / 2) : null;
  }

  /** 디버그·스크린샷용: 지금 걷는 인원 */
  walkingCount(): number {
    let n = 0;
    for (const m of this.motion.values()) if (m.move) n++;
    for (const l of this.leavers.values()) if (l.move) n++;
    return n;
  }

  /** 디버그·스크린샷용: 에이전트별 지금 포즈 */
  poseMap(): Record<string, StarPose | 'outside' | 'arriving' | 'leaving'> {
    return Object.fromEntries(this.poses);
  }

  /** 디버그·스크린샷용: 에어록 (문 열림 0~1, 들어오는/나가는 인원) */
  doorState(): { open: number; arriving: number; leaving: number } {
    return { open: Math.round(this.door.p * 100) / 100, arriving: this.arrivals.size, leaving: this.leavers.size };
  }

  /** 디버그·스크린샷용: reduced-motion 적용 여부 */
  reducedMotion(): boolean {
    return this.reduced;
  }

  private ordered(mainId: string | undefined): (LayoutAgent & { agent: AgentState })[] {
    const now = Date.now();
    const list = hideOfflineDuplicates(Object.values(this.input.agents).filter((a) => visibleInOffice(a, now))).map((agent) => {
      const parent = parentOf(agent);
      return { id: agent.id, offline: agent.status === 'offline', agent, ...(parent ? { parent } : {}) };
    });
    return orderAgents(list, this.input.firstSeen, mainId);
  }

  /**
   * 새로 들어온 / 나간 에이전트를 찾는다. 처음 그린 직후와 오피스를 바꾼 직후에는 지금 있는 에이전트를 그냥 받아들인다
   * (새로고침할 때마다 모두가 줄지어 들어오지 않게).
   */
  private diffLive(ordered: readonly (LayoutAgent & { agent: AgentState })[], now: number): { arrived: string[]; left: string[] } {
    const live = new Set(ordered.filter((o) => !o.offline).map((o) => o.id));
    const office = this.input.officeId ?? null;
    if (office !== this.seededOffice) {
      this.seededOffice = office;
      this.seedUntil = Math.max(this.seedUntil, now + SEED_MS);
      this.arrivals.clear();
      for (const l of this.leavers.values()) l.view.destroy();
      this.leavers.clear();
    }
    const out = { arrived: [] as string[], left: [] as string[] };
    if (now >= this.seedUntil) {
      for (const id of live) if (!this.liveKnown.has(id)) out.arrived.push(id);
      const offlineNow = new Set(ordered.filter((o) => o.offline).map((o) => o.id));
      for (const id of this.liveKnown) if (!live.has(id) && offlineNow.has(id)) out.left.push(id);
    }
    this.liveKnown = live;
    return out;
  }

  /**
   * 에이전트 집합·열·줄이 바뀌면 전부 다시 만든다. 배율만 바뀌면 applyFit만 한다.
   * 다시 만들었으면 true. 정거장 모양(열·줄·관측창)이 같으면 걷던 별은 걷던 자리에서 이어 간다.
   */
  private rebuild(force: boolean): boolean {
    const mainId = this.input.mainId && this.input.agents[this.input.mainId]?.status !== 'offline' ? this.input.mainId : undefined;
    const ordered = this.ordered(mainId);
    const prev = this.cols > 0 ? { scale: this.baseScale, cols: this.cols } : undefined;
    const mods = this.restModules(ordered, force);
    const area = this.fitRect;
    const fit = stationFit(area.w, area.h, ordered.length, prev, mods);
    const seed = this.input.officeId ?? '';
    const key = `${layoutKey(ordered, fit.cols, fit.rows, mainId)}|${fit.modules}|${seed}`;
    const scaleChanged = fit.scale !== this.baseScale;
    this.baseScale = fit.scale;
    this.fit.scale = Math.max(1, Math.min(8, fit.scale + this.zoom));
    this.cols = fit.cols;
    this.mods = fit.modules;
    if (!force && key === this.key) {
      if (scaleChanged) this.applyFit();
      return scaleChanged;
    }
    this.key = key;
    this.relayouts++;
    const now = performance.now();
    const { arrived, left } = this.diffLive(ordered, now);
    // 모듈은 오른쪽으로만 붙으니 열·줄이 같으면 책상·기존 콘솔 자리는 그대로다 (걷던 별은 이어 간다)
    const geomKey = `${fit.cols}x${fit.rows}`;
    const sameGeom = geomKey === this.geomKey;
    this.geomKey = geomKey;
    const prevMotion = sameGeom ? new Map(this.motion) : new Map<string, Motion>();
    const prevLeavers = new Map([...this.leavers].map(([id, l]) => [id, { pos: l.pos, walking: !!l.move, walkDoneAt: l.walkDoneAt, sparkAt: l.sparkAt, fadeAt: l.fadeAt }]));

    const offlineIds = ordered.filter((o) => o.offline).map((o) => o.id);
    const st = computeStation(fit.cols, fit.rows, fit.modules, offlineIds.length);
    this.station = st;
    this.contentH = contentHeight(st, offlineIds.length);

    for (const d of this.deskList) d.destroy();
    for (const s of this.stars.values()) s.destroy();
    for (const o of this.offline.values()) o.destroy();
    for (const l of this.leavers.values()) l.view.destroy();
    this.desks.clear();
    this.deskList = [];
    this.stars.clear();
    this.offline.clear();
    this.leavers.clear();
    this.deskOf.clear();
    this.outsideOf.clear();
    this.motion.clear();
    this.poses.clear();
    this.restView = undefined;
    this.drawn = { leds: '', lamps: '', board: '', git: '', door: '', spark: '' };
    this.room.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.text.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.labels.clear();
    this.staticLayer = new Container();
    this.chairLayer = new Container();
    this.starLayer = new Container();
    this.deskLayer = new Container();
    this.glowLayer = new Container();
    this.glowLayer.eventMode = 'none';
    this.spotText = new Container();
    this.room.addChild(this.staticLayer, this.chairLayer, this.starLayer, this.deskLayer, this.glowLayer);
    this.text.addChild(this.spotText);
    this.drawStatic(st);

    const onSelect = this.tap((id: string) => this.cb.onSelect(id));
    ordered.forEach((o, i) => this.deskOf.set(o.id, i));
    offlineIds.forEach((id, i) => this.outsideOf.set(id, i));
    for (const slot of st.desks) {
      const o = ordered[slot.index];
      const view = new DeskView(slot, o?.id ?? null, onSelect, !o || o.offline, (o ? hashString(o.id) : slot.index * 31) % 997, (id) => this.cb.onHover?.(id));
      this.chairLayer.addChild(view.back);
      this.deskLayer.addChild(view.front);
      this.deskList.push(view);
      if (o) {
        this.desks.set(o.id, view);
        this.labels.set(o.id, this.makeLabel(o.id === mainId));
      }
    }
    // 새로 들어온 에이전트: 에어록 줄에 세운다 (reduced-motion이면 자리에서 fade-in)
    for (const id of arrived) {
      const startAt = Math.max(now, this.lastArrivalStart + QUEUE_MS);
      this.lastArrivalStart = startAt;
      this.arrivals.set(id, { startAt });
    }
    for (const id of left) this.arrivals.delete(id);
    for (const id of [...this.arrivals.keys()]) if (!this.deskOf.has(id) || offlineIds.includes(id)) this.arrivals.delete(id);
    for (const o of ordered) {
      if (o.offline) {
        const v = new OfflineView(o.id, o.agent.source, onSelect);
        const p = st.outside[this.outsideOf.get(o.id)!]!;
        v.root.position.set(p.x, p.y);
        this.starLayer.addChild(v.root);
        this.offline.set(o.id, v);
        const was = prevLeavers.get(o.id);
        if (left.includes(o.id) || was) this.addLeaver(st, o.id, o.agent, sameGeom ? (prevMotion.get(o.id)?.pos ?? was?.pos) : undefined, was, now);
      } else {
        const v = new StarView(o.id, o.agent.source, o.id === mainId, onSelect);
        this.starLayer.addChild(v.root);
        this.stars.set(o.id, v);
        const pm = prevMotion.get(o.id);
        if (pm) this.motion.set(o.id, { ...pm, move: pm.move && { ...pm.move } });
        else if (!sameGeom) {
          // 모양이 바뀌어 걷던 길을 이어 갈 수 없으면, 들어오던 별은 그냥 자리에 둔다
          const a = this.arrivals.get(o.id);
          if (a?.walkAt !== undefined) a.doneAt ??= now;
        }
      }
    }
    this.placeLabels(st);
    // 빈 정거장 안내는 React 환영 카드(EmptyState)가 맡는다
    this.applySelection();
    this.refreshLabels();
    this.tick();
    this.applyFit();
    return true;
  }

  /** 나가는 별을 만든다: 빈 책상(또는 걷던 자리)에서 문으로 걷는다. 다 나갈 때까지 창밖 별자리는 숨긴다 */
  private addLeaver(st: Station, id: string, agent: AgentState, from: Pt | undefined, was: { walking: boolean; walkDoneAt?: number | undefined; sparkAt?: number | undefined; fadeAt?: number | undefined } | undefined, now: number): void {
    const d = this.deskOf.get(id);
    if (d === undefined) return;
    const view = new StarView(id, agent.source, false, this.tap((x: string) => this.cb.onSelect(x)));
    this.starLayer.addChild(view.root);
    const seat = st.desks[d]!.seat;
    const pos = from ? { ...from } : { ...seat };
    const l: Leaver = { view, pos, dir: -1, walkDoneAt: was?.walkDoneAt, sparkAt: was?.sparkAt, fadeAt: was?.fadeAt };
    if (this.reduced) l.fadeAt ??= now;
    else if (l.walkDoneAt === undefined) {
      const moving = !!from && (from.x !== seat.x || from.y !== seat.y);
      const path = routeBetween(st, { kind: 'desk', desk: d }, pos, { kind: 'door' }, st.doorPoint, moving);
      l.move = makeMove(path, now);
    }
    this.leavers.set(id, l);
    const off = this.offline.get(id);
    if (off) off.root.visible = false;
  }

  private applySelection(): void {
    const sel = this.input.selectedAgentId;
    for (const [id, v] of this.stars) v.setSelected(id === sel);
    for (const [id, v] of this.offline) v.setSelected(id === sel);
    for (const [id, v] of this.desks) v.setSelected(id === sel);
  }

  /** 명패 위치 (정거장 좌표) */
  private placeLabels(st: Station): void {
    for (const [id, l] of this.labels) {
      const slot = st.desks[this.deskOf.get(id)!]!;
      l.x = slot.x + DESK_GEOM.label.x;
      l.y = slot.y + DESK_GEOM.label.y;
      l.awayX = slot.seat.x;
      l.awayY = slot.seat.y - 2;
    }
  }

  /**
   * 휴식 모듈 수 = clamp(1, 3, ceil(쉬는 인원 / 2)) (brief-3 v3.3 §3-3). 늘릴 때는 바로, 줄일 때는 MODULE_HOLD_MS 동안
   * 계속 적을 때만 (잠깐 일하러 간 별 때문에 정거장 폭이 흔들리지 않게). 처음 그림·오피스를 바꾼 직후(seed)면 바로.
   */
  private restModules(ordered: readonly (LayoutAgent & { agent: AgentState })[], force: boolean): number {
    let resting = 0;
    for (const o of ordered) if (!o.offline && isResting(o.agent.status)) resting++;
    const want = restModulesFor(resting);
    const now = performance.now();
    const seeding = now < this.seedUntil || (this.input.officeId ?? null) !== this.seededOffice;
    if (force || seeding || want >= this.mods) {
      this.modsLowSince = undefined;
      return want;
    }
    this.modsLowSince ??= now;
    if (now - this.modsLowSince >= MODULE_HOLD_MS) {
      this.modsLowSince = undefined;
      return want;
    }
    return this.mods;
  }

  /** 정거장 고정 그림: 헐·벽·창·바닥·갤리·관제 모듈·핫스팟 */
  private drawStatic(st: Station): void {
    const layer = this.staticLayer;
    this.hotspots = [];
    const g = new Graphics();
    drawHull(g, st.width, st.height);
    drawWall(g, st);
    drawWindows(g, st);
    drawFloor(g, st);
    drawGalley(g, st);
    drawNeon(g, st.neon);
    g.eventMode = 'none';
    layer.addChild(g);
    this.restView = new RestZoneView(st);
    layer.addChild(this.restView.root);

    // 빛: 천장 조명 띠 · 네온 · 랙 · 에어록 (맨 위, 아주 옅게)
    const w = st.inner.w;
    for (const f of [0.18, 0.5, 0.82]) this.glowLayer.addChild(glowSprite(st.inner.x + w * f, st.inner.y + 12, Math.min(140, w * 0.25), STATION.ceilingGlow, 0.06));
    this.glowLayer.addChild(glowSprite(st.neon.x, st.neon.y, 24, STATION.neonGlow, 0.18));
    const r = st.hotspots.rack;
    this.glowLayer.addChild(glowSprite(r.x + r.w / 2, r.y + 34, 20, 0x6fd08c, 0.06));
    const a = st.hotspots.airlock;
    this.glowLayer.addChild(glowSprite(a.x + a.w / 2, a.y + 22, 16, 0x9fb0e8, 0.07));
    for (const gl of this.restView.glows()) this.glowLayer.addChild(glowSprite(gl.x, gl.y, gl.r, gl.color, gl.k));

    const spot = (rect: Rect, label: string, view: SpotTarget, draw: (g: Graphics, r: Rect) => void) => {
      const sg = new Graphics();
      draw(sg, rect);
      // phone (view only): a spot that only leads to a view the phone can't open is plain furniture — no hover, tap or key target
      if (view !== 'repo' && allowedView(view, REMOTE) !== view) {
        const c = new Container();
        c.addChild(sg);
        c.eventMode = 'none';
        layer.addChild(c);
        return c;
      }
      const glow = new Graphics();
      glow.rect(rect.x - 1, rect.y - 1, rect.w + 2, rect.h + 2).fill({ color: OFFICE.white, alpha: 0.22 });
      glow.visible = false;
      const c = new Container();
      c.addChild(sg, glow);
      c.eventMode = 'static';
      c.cursor = 'pointer';
      c.hitArea = new Rectangle(rect.x - 2, rect.y - 2, rect.w + 4, rect.h + 4);
      const text = new Text({ text: label, style: this.tagStyle() });
      text.anchor.set(0.5, 0);
      text.visible = false;
      this.spotText.addChild(text);
      c.on('pointerover', () => {
        glow.visible = true;
        text.visible = true;
      });
      c.on('pointerout', () => {
        glow.visible = false;
        text.visible = false;
      });
      c.on('pointertap', this.tap(() => (view === 'repo' ? this.cb.onRepo?.() : this.cb.onView(view))));
      layer.addChild(c);
      this.hotspots.push({ rect, label: text, view, glow });
      return c;
    };
    const layerOver = (gfx: Graphics) => {
      gfx.eventMode = 'none';
      layer.addChild(gfx);
      return gfx;
    };
    const hs = st.hotspots;
    spot(hs.whiteboard, 'TASK GRAPH', 'graph', drawWhiteboard);
    this.board = layerOver(new Graphics());
    spot(hs.gitScreen, 'GIT BOARD', 'repo', drawGitScreen);
    this.gitInfo = layerOver(new Graphics());
    spot(hs.rack, 'DASHBOARD', 'dashboard', drawRack);
    this.leds = layerOver(new Graphics());
    // 에어록 = 로비(건물 지도)로. 문짝은 열리고 닫혀서 따로 그린다 (문틀 아래, 클릭은 문틀 영역이 받는다)
    this.doorG = new Graphics();
    this.doorG.eventMode = 'none';
    const airlock = spot(hs.airlock, 'LOBBY', 'lobby', drawAirlock);
    airlock.addChildAt(this.doorG, 0);
    spot(hs.comms, 'CONNECTIONS', 'connections', drawComms);
    this.lamps = layerOver(new Graphics());
    this.sparkG = new Graphics();
    this.sparkG.eventMode = 'none';
    this.glowLayer.addChild(this.sparkG);
  }
  private tagStyle(): TextStyleOptions {
    return {
      fontFamily: PIXEL_FONT,
      fontSize: 11,
      fill: 0xfff6d8,
      stroke: { color: 0x121318, width: 3 },
    };
  }

  private makeLabel(boss: boolean): Label {
    const name = new Text({ text: '', style: { fontFamily: PIXEL_FONT, fontSize: 10, fill: 0xf0ebe0, stroke: { color: 0x1a1612, width: 3 } } });
    name.anchor.set(0, 0);
    const dot = new Graphics();
    const awayText = t('st.offline');
    const away = new Text({
      text: awayText,
      style: { fontFamily: nameFont(awayText), fontSize: 10, fill: 0xf0ebe0, stroke: { color: 0x1a1612, width: 3 } },
    });
    away.anchor.set(0.5);
    away.alpha = 0.75;
    const plate = new Graphics();
    this.text.addChild(plate, dot, name, away);
    return { name, dot, plate, boss, away, x: 0, y: 0, awayX: 0, awayY: 0 };
  }

  /** 이름·상태 점 내용 갱신 (위치는 placeText) */
  private refreshLabels(): void {
    for (const [id, l] of this.labels) {
      const a = this.input.agents[id];
      if (!a) continue;
      const text = truncateName(a.name, NAME_MAX);
      if (l.name.text !== text) {
        l.name.text = text;
        const font = nameFont(text);
        if (l.name.style.fontFamily !== font) {
          l.name.style.fontFamily = font;
          l.name.style.fontSize = font === PIXEL_FONT ? 10 : 11;
        }
      }
      l.dot.clear();
      l.dot.rect(0, 0, 6, 6).fill(STATUS_COLORS[a.status]);
      l.dot.rect(0, 0, 6, 1).fill({ color: OFFICE.white, alpha: 0.35 });
      l.away.visible = a.status === 'offline';
    }
    this.placeText();
  }

  private resize(): void {
    if (!this.app || !this.station) return;
    // 열·줄이 바뀌면 다시 배치 (그 안에서 applyFit), 아니면 위치만
    if (!this.rebuild(false)) this.applyFit();
  }

  /** 캔버스 크기·배율·가운데 오프셋·스크롤을 맞추고 글자 레이어를 옮긴다 */
  private applyFit(): void {
    const app = this.app;
    const st = this.station;
    if (!app || !st) return;
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    const resized = app.renderer.width !== w || app.renderer.height !== h;
    if (resized) app.renderer.resize(w, h);
    const scale = Math.max(1, Math.min(8, this.baseScale + this.zoom));
    const area = this.fitRect;
    this.fit = { scale, x: area.x + stationOffset(area.w, st.width, scale), y: area.y + stationOffset(area.h, this.contentH, scale) };
    this.maxScroll = Math.max(0, this.contentH * scale - area.h);
    this.maxScrollX = Math.max(0, st.width * scale - area.w);
    this.scrollY = Math.min(this.scrollY, this.maxScroll);
    this.scrollX = Math.min(this.scrollX, this.maxScrollX);
    this.room.scale.set(scale);
    this.room.position.set(this.fit.x - this.scrollX, this.fit.y - this.scrollY);
    this.backdrop?.fit(w, h, scale);
    this.placeText();
    // renderer.resize()는 캔버스를 비운다. 다음 프레임의 ticker를 기다리면 빈 캔버스가 한 번 화면에 나가 깜빡이므로
    // (ResizeObserver는 rAF 뒤·그리기 전에 불린다) 같은 프레임 안에서 바로 다시 그린다.
    if (resized) app.render();
  }

  private toScreen(x: number, y: number): { x: number; y: number } {
    return { x: this.fit.x - this.scrollX + x * this.fit.scale, y: this.fit.y - this.scrollY + y * this.fit.scale };
  }

  private placeText(): void {
    for (const l of this.labels.values()) {
      l.name.scale.set(1);
      const p = this.toScreen(l.x, l.y);
      const nameW = Math.ceil(l.name.width);
      const nameH = Math.ceil(l.name.height);
      const total = 6 + 4 + nameW;
      const left = Math.round(p.x - total / 2);
      const top = Math.round(p.y - nameH / 2);
      l.dot.position.set(left, Math.round(top + (nameH - 6) / 2));
      l.name.position.set(left + 10, top);
      // 명패: 상태 점이 왼쪽에 들어간 작은 판 (메인은 금테)
      const pad = 4;
      l.plate.clear();
      l.plate.rect(left - pad - 1, top - 2, total + pad * 2 + 2, nameH + 3).fill(l.boss ? OFFICE.bossTrim : OFFICE.plateEdge);
      l.plate.rect(left - pad, top - 1, total + pad * 2, nameH + 1).fill(l.boss ? OFFICE.plateBoss : OFFICE.plate);
      l.plate.rect(left - pad, top + nameH, total + pad * 2, 1).fill({ color: OFFICE.outline, alpha: 0.5 });
      const away = this.toScreen(l.awayX, l.awayY);
      l.away.position.set(Math.round(away.x), Math.round(away.y));
    }
    for (const h of this.hotspots) {
      const p = this.toScreen(h.rect.x + h.rect.w / 2, h.rect.y + h.rect.h + 3);
      h.label.position.set(Math.round(p.x), Math.round(p.y));
    }
    this.emitTargets();
  }

  /** 키보드 버튼 레이어: 오브젝트 → 에이전트(자기 책상) 순서. 자리·이름이 바뀔 때만 알린다 */
  private emitTargets(): void {
    const st = this.station;
    if (!this.cb.onTargets || !st) return;
    const s = this.fit.scale;
    const box = (r: Rect) => {
      const p = this.toScreen(r.x, r.y);
      return { x: Math.round(p.x), y: Math.round(p.y), w: Math.round(r.w * s), h: Math.round(r.h * s) };
    };
    const out: A11yTarget[] = [];
    for (const h of this.hotspots) {
      const r = { x: h.rect.x - 2, y: h.rect.y - 2, w: h.rect.w + 4, h: h.rect.h + 4 };
      const conflicts = h.view === 'connections' ? (this.input.conflicts ?? 0) : 0;
      const label = (SPOT_LABELS[h.view] ?? h.view) + (conflicts > 0 ? ` (${t('scene.conflicts', { n: conflicts })})` : '');
      out.push({ key: `spot:${h.view}`, label, spot: h.view, ...box(r) });
    }
    const hit = DESK_GEOM.hit;
    for (const [id, d] of this.deskOf) {
      const a = this.input.agents[id];
      const slot = st.desks[d]!;
      const label = (a ? t('scene.agent', { name: a.name, status: STATUS_ARIA[a.status] }) : t('scene.agentId', { id })) + (id === this.input.mainId ? ` (${t('team.main')})` : a && parentOf(a) ? ` (${t('scene.sub')})` : '');
      out.push({ key: `agent:${id}`, label, agentId: id, ...box({ x: slot.x + hit.x, y: slot.y + hit.y, w: hit.w, h: hit.h }) });
    }
    const key = out.map((t) => `${t.key}|${t.label}|${t.x},${t.y},${t.w},${t.h}`).join(';');
    if (key === this.targetsKey) return;
    this.targetsKey = key;
    this.cb.onTargets(out);
  }

  private targetsKey = '';

  /** 키보드 포커스가 간 오브젝트를 마우스를 올린 것처럼 밝힌다 (null = 끔) */
  highlight(key: string | null): void {
    for (const h of this.hotspots) {
      const on = key === `spot:${h.view}`;
      h.glow.visible = on;
      h.label.visible = on;
    }
  }

  /** 포커스 간 버튼이 화면 밖이면 정거장을 옮겨서 보이게 한다 (화면 CSS px) */
  reveal(top: number, bottom: number, left = 0, right = 0): void {
    const area = this.fitRect;
    const dy = this.maxScroll > 0 ? revealDelta(top - area.y, bottom - area.y, area.h) : 0;
    const dx = this.maxScrollX > 0 ? revealDelta(left - area.x, right - area.x, area.w) : 0;
    if (dx || dy) this.panTo(this.scrollX + dx, this.scrollY + dy);
  }

  /** 이동량을 정하고(범위 안으로) 방과 글자 레이어를 옮긴다 */
  private panTo(x: number, y: number): void {
    const next = clampPan({ x, y }, { x: this.maxScrollX, y: this.maxScroll });
    if (next.x === this.scrollX && next.y === this.scrollY) return;
    this.scrollX = next.x;
    this.scrollY = next.y;
    this.room.position.set(this.fit.x - this.scrollX, this.fit.y - this.scrollY);
    this.placeText();
  }

  /**
   * 쉬는 에이전트의 콘솔 자리 (쉬는 집합·자리 수가 바뀔 때만 다시 나눈다). idle이 먼저, sleep이 그다음에 앉고
   * 이미 앉은 자리는 그대로 둔다 (잠들어도 같은 자리). 자리가 모자라면 남는 에이전트는 자기 책상에서 쉰다.
   */
  private updateRest(st: Station, wall: number): void {
    const idle: string[] = [];
    const asleep: string[] = [];
    for (const id of this.deskOf.keys()) {
      const a = this.input.agents[id];
      if (!a || !this.stars.has(id) || !isResting(a.status)) continue;
      const s = this.since.get(id);
      const at = s && s.status === a.status ? s.at : Math.min(wall, a.statusSince ?? a.lastTs);
      (wall - at >= SLEEP_AFTER_MS ? asleep : idle).push(id);
    }
    const k = `${st.restCap}|${idle.join(',')}|${asleep.join(',')}`;
    if (k === this.restKey) return;
    this.restKey = k;
    this.rest = assignSlots(this.rest, idle, asleep, st.restCap);
  }

  /** 목표 자리가 바뀌면 걷기(또는 reduced-motion이면 fade)를 시작한다 */
  private retarget(st: Station, m: Motion, target: Place, to: Pt, now: number): void {
    const key = placeKey(target);
    const fromKey = m.key;
    const fromPlace = m.place;
    m.place = target;
    m.key = key;
    if (this.reduced) {
      m.move = undefined;
      m.fade = { from: { ...m.pos }, to, at: now };
      return;
    }
    m.fade = undefined;
    if (m.move && m.move.from === key && target.kind !== 'rest') {
      // 가던 길을 되돌아간다
      m.move = { m: reverseMove(m.move.m, now), from: fromKey };
      return;
    }
    const path = routeBetween(st, fromPlace, m.pos, target, to, !!m.move);
    m.move = { m: makeMove(path, now), from: fromKey };
  }

  private tick(): void {
    const st = this.station;
    if (!st) return;
    const now = performance.now();
    const dt = Math.min(100, Math.max(0, now - (this.lastTick || now)));
    this.lastTick = now;
    const wall = Date.now();
    if (now - this.lastRecheck > 5000) {
      this.lastRecheck = now;
      if (this.rebuild(false)) return;
    }
    const reduced = this.reduced;
    const tSec = now / 1000;
    this.updateRest(st, wall);
    for (const [id, desk] of this.desks) {
      const a = this.input.agents[id];
      if (!a) continue;
      let s = this.since.get(id);
      if (!s || s.status !== a.status) {
        // 상태가 시작된 시각 = 그 상태를 만든 이벤트 시각
        s = { status: a.status, at: Math.min(wall, a.statusSince ?? a.lastTs) };
        this.since.set(id, s);
      }
      const since = s.at - wall + now;
      desk.update(screenFor(a.status, now, since, hashString(id) % 5000, reduced), tSec, reduced);
      const view = this.stars.get(id);
      if (!view) {
        this.poses.set(id, this.leavers.has(id) ? 'leaving' : 'outside');
        continue;
      }
      const restMs = now - since;
      const sleeping = isResting(a.status) && restMs >= SLEEP_AFTER_MS;
      const slot = this.rest.get(id);
      const target: Place = slot !== undefined ? { kind: 'rest', slot } : { kind: 'desk', desk: this.deskOf.get(id)! };
      const targetPt = placePoint(st, target);
      const arr = this.arrivals.get(id);
      let m = this.motion.get(id);
      let alpha = 1;
      if (!m) {
        // 처음 보는 별은 제자리에 둔다. 에어록으로 들어오는 별은 문 안에서 시작
        const atDoor = !!arr && !reduced;
        const place: Place = atDoor ? { kind: 'door' } : target;
        m = { place, key: placeKey(place), pos: atDoor ? { ...st.doorPoint } : targetPt, dir: 1 };
        this.motion.set(id, m);
      }
      if (arr && reduced) {
        // reduced-motion: 문은 그대로, 자리에서 150ms fade-in
        alpha = Math.min(1, Math.max(0, now - arr.startAt) / 150);
        if (now - arr.startAt >= 150) this.arrivals.delete(id);
        if (m.key !== placeKey(target)) {
          m.place = target;
          m.key = placeKey(target);
          m.move = undefined;
          m.pos = targetPt;
        }
      } else if (arr && arr.walkAt === undefined) {
        // 문이 열리고 빛 고리가 번진 뒤 나타나 걷기 시작한다
        const k = arr.sparkAt === undefined ? -1 : now - arr.sparkAt;
        alpha = k < APPEAR_MS ? 0 : Math.min(1, (k - APPEAR_MS) / 300);
        if (k >= SPARK_IN_MS) arr.walkAt = now;
        view.update(poseFrame(view.base, 'walk', a.status, tSec, view.seed, reduced, 1), starColor(a.status), isWorking(a.status));
        view.root.position.set(m.pos.x, m.pos.y);
        view.root.alpha = alpha;
        view.root.visible = alpha > 0;
        this.poses.set(id, 'arriving');
        continue;
      }
      view.root.visible = true;
      if (placeKey(target) !== m.key) this.retarget(st, m, target, targetPt, now);
      if (m.move) {
        if (reduced) {
          m.fade = { from: { ...m.pos }, to: targetPt, at: now };
          m.move = undefined;
        } else {
          const ms = moveState(m.move.m, now);
          m.pos = ms.pos;
          if (ms.dx) m.dir = ms.dx;
          if (ms.done) {
            m.move = undefined;
            if (arr) arr.doneAt ??= now;
          }
        }
      }
      if (m.fade) {
        const f = fadeAlpha(now - m.fade.at);
        alpha = f.alpha;
        m.pos = f.atTarget ? targetPt : m.fade.from;
        if (now - m.fade.at >= 150) m.fade = undefined;
      } else if (!m.move) {
        m.pos = targetPt;
        if (arr && arr.doneAt === undefined && arr.walkAt !== undefined) arr.doneAt = now;
      }
      if (arr?.doneAt !== undefined && now - arr.doneAt >= CLOSE_AFTER_MS) this.arrivals.delete(id);
      // 쉬는 별은 콘솔 자리든(자리가 모자라 남은) 자기 책상이든 idle = dock, sleep = 어둡게 + z (brief-3 v3.3 §3-2)
      const pose: StarPose = m.move ? 'walk' : isResting(a.status) ? (sleeping ? 'sleep' : 'dock') : poseFor(a.status, restMs);
      this.poses.set(id, pose);
      view.update(poseFrame(view.base, pose, a.status, tSec, view.seed, reduced, m.dir), starColor(a.status), isWorking(a.status));
      view.root.position.set(m.pos.x, m.pos.y);
      // 잠든 별은 어둡게 (brief-3 v3.2)
      view.root.alpha = alpha * (pose === 'sleep' ? 0.7 : 1);
    }
    this.tickLeavers(now, tSec);
    this.tickDoor(st, now, dt, tSec);
    this.tickRest(now, tSec, reduced);
    this.tickAmbient(now, reduced);
  }

  /** 이 오피스의 상태별 인원 (BOARD_ROWS 순서, idle 줄 = 쉬는 인원 전부) */
  private statusCounts(): number[] {
    const counts = BOARD_ROWS.map(() => 0);
    for (const id of this.deskOf.keys()) {
      const a = this.input.agents[id];
      if (!a || a.status === 'offline') continue;
      const k = a.status === 'online' ? 'idle' : a.status;
      const i = BOARD_ROWS.indexOf(k);
      if (i >= 0) counts[i]!++;
    }
    return counts;
  }

  /** 관제 모듈: 운영 보드(상태별 인원 + 최근 1분 활동량), 어항 */
  private tickRest(now: number, tSec: number, reduced: boolean): void {
    if (!this.restView) return;
    const counts = this.statusCounts();
    if (now - this.lastSample >= HISTORY_MS || this.history.length === 0) {
      this.lastSample = now;
      const total = counts.reduce((p, q) => p + q, 0);
      const working = counts[0]! + counts[1]! + counts[2]!;
      const v = total > 0 ? working / total : 0;
      // reduced-motion: 그래프가 흐르지 않게, 값이 바뀔 때만 기록한다
      if (!reduced || this.history[this.history.length - 1] !== v) {
        this.history.push(v);
        if (this.history.length > HISTORY_LEN) this.history.shift();
      }
    }
    this.restView.update(tSec, reduced, { counts, history: this.history });
  }

  /** 나가는 별: 문까지 걷고 → 문이 열리면 빛 고리가 줄어들며 사라지고 → 창밖 별자리가 된다 */
  private tickLeavers(now: number, tSec: number): void {
    for (const [id, l] of this.leavers) {
      let alpha = 1;
      let done = false;
      if (l.fadeAt !== undefined) {
        alpha = 1 - Math.min(1, (now - l.fadeAt) / 150);
        done = now - l.fadeAt >= 150;
      } else if (l.move) {
        const ms = moveState(l.move, now);
        l.pos = ms.pos;
        if (ms.dx) l.dir = ms.dx;
        if (ms.done) {
          l.move = undefined;
          l.walkDoneAt = now;
        }
      } else if (l.sparkAt !== undefined) {
        alpha = 1 - Math.min(1, (now - l.sparkAt) / 500);
        done = now - l.sparkAt >= SPARK_OUT_MS;
      } else if (l.walkDoneAt === undefined) l.walkDoneAt = now;
      if (done) {
        l.view.destroy();
        this.leavers.delete(id);
        const off = this.offline.get(id);
        if (off) off.root.visible = true;
        continue;
      }
      const a = this.input.agents[id];
      const frame = poseFrame(l.view.base, l.move ? 'walk' : 'dock', 'idle', tSec, l.view.seed, this.reduced, l.dir);
      l.view.update(frame, a ? STAR_WHITE : STATUS_COLORS.offline, false);
      l.view.root.position.set(l.pos.x, l.pos.y);
      l.view.root.alpha = alpha;
    }
  }

  /**
   * 에어록 문: 들어오는 별이 있으면(차례가 된 뒤 ~ 도착 1.5s 뒤까지) 또는 나가는 별이 문 앞에 서 있으면 연다 (1.5s, ease-in-out).
   * 문이 다 열리면 빛 고리를 시작한다. reduced-motion이면 문은 닫힌 채로 둔다.
   */
  private tickDoor(st: Station, now: number, dt: number, tSec: number): void {
    const reduced = this.reduced;
    let want = false;
    if (!reduced) {
      for (const a of this.arrivals.values()) if (now >= a.startAt) want = true;
      for (const l of this.leavers.values()) if (l.walkDoneAt !== undefined && l.fadeAt === undefined) want = true;
    }
    this.door.p = reduced ? 0 : Math.max(0, Math.min(1, this.door.p + ((want ? 1 : -1) * dt) / DOOR_MS));
    const opened = this.door.p >= 1;
    let spark = 0;
    if (opened) {
      for (const a of this.arrivals.values()) {
        if (a.sparkAt !== undefined || now < a.startAt) continue;
        // 한 번에 한 명씩: 앞사람이 걷기 시작한 뒤에
        if ([...this.arrivals.values()].some((b) => b !== a && b.sparkAt !== undefined && b.walkAt === undefined)) continue;
        a.sparkAt = now;
      }
      for (const l of this.leavers.values()) if (l.walkDoneAt !== undefined && l.sparkAt === undefined && l.fadeAt === undefined) l.sparkAt = now;
    }
    for (const a of this.arrivals.values()) if (a.sparkAt !== undefined && now - a.sparkAt < SPARK_IN_MS) spark = Math.max(spark, (now - a.sparkAt) / SPARK_IN_MS);
    for (const l of this.leavers.values()) if (l.sparkAt !== undefined && now - l.sparkAt < SPARK_OUT_MS) spark = Math.max(spark, 1 - (now - l.sparkAt) / SPARK_OUT_MS);
    const open = easeInOut(this.door.p);
    const led = this.door.p > 0.05 ? Math.floor(tSec * 3) % 2 === 0 : reduced || Math.floor(tSec) % 2 === 0;
    const doorKey = `${Math.round(open * 40)}|${led ? 1 : 0}`;
    if (doorKey !== this.drawn.door) {
      this.drawn.door = doorKey;
      drawAirlockDoor(this.doorG, st.hotspots.airlock, open, led);
    }
    const sparkKey = spark > 0 ? `${Math.round(spark * 30)}|${Math.floor(tSec * 8)}` : '';
    if (sparkKey !== this.drawn.spark) {
      this.drawn.spark = sparkKey;
      drawSpark(this.sparkG, st.doorX, st.floorY - 10, spark, tSec);
    }
  }

  /** 랙 LED·제어 패널·작업 보드·벽 화면: 키가 바뀔 때만 다시 그린다 */
  private tickAmbient(now: number, reduced: boolean): void {
    const st = this.station;
    if (!st) return;
    const amb = this.input.ambient;
    const hs = st.hotspots;
    const tSec = now / 1000;
    const activity = amb && amb.buildingTotal > 0 ? amb.buildingWorking / amb.buildingTotal : 0;
    // 바쁠수록 빨리 깜빡인다
    const ledKey = rackLedKey(tSec, activity, reduced);
    if (ledKey !== this.drawn.leds) {
      this.drawn.leds = ledKey;
      drawRackLeds(this.leds, hs.rack, ledKey);
    }
    const lever = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(tSec * 0.3);
    // 다른 하네스와 해결 불가 충돌이 있으면 패널 위 경고등이 천천히 깜빡인다 (reduced-motion이면 켜진 채로)
    const warn = (this.input.conflicts ?? 0) > 0 ? (reduced || Math.floor(tSec / 0.8) % 2 === 0 ? 2 : 1) : 0;
    const lampKey = `${amb?.sources ?? 0}|${Math.round(lever * 8)}|${warn}`;
    if (lampKey !== this.drawn.lamps) {
      this.drawn.lamps = lampKey;
      drawCommsLamps(this.lamps, hs.comms, amb?.sources ?? 0, lever, warn);
    }
    const info: BoardInfo = { tasksDone: amb?.tasksDone ?? 0, tasksTotal: amb?.tasksTotal ?? 0, working: amb?.working ?? 0, waiting: amb?.waiting ?? 0 };
    const boardKey = `${info.tasksDone}/${info.tasksTotal}|${info.working}|${info.waiting}`;
    if (boardKey !== this.drawn.board) {
      this.drawn.board = boardKey;
      drawBoardInfo(this.board, hs.whiteboard, info);
    }
    const repo = this.input.repo;
    const git: GitBoardInfo = repo ? { ...repo, branch: boardBranch(repo.branch, gitBoardChars(hs.gitScreen)) } : { changes: 0, ci: 'none', ahead: 0, behind: 0 };
    const gitKey = `${git.branch ?? ''}|${git.changes}|${git.ci}|${git.ahead}|${git.behind}`;
    if (gitKey !== this.drawn.git) {
      this.drawn.git = gitKey;
      drawGitScreenInfo(this.gitInfo, hs.gitScreen, git);
    }
  }
}
