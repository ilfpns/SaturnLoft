// CSP: the static build forbids eval; Pixi's polyfilled shader/uniform sync then avoids new Function (must load before Application)
import 'pixi.js/unsafe-eval';
import { Application, Container, Graphics, Rectangle, Text, TextureStyle, type TextStyleOptions } from 'pixi.js';
import type { AgentState } from '@oma/shared';
import type { View } from '../store.ts';
import { DeskView, SubView } from './Character.ts';
import { canTakeBreak } from './anim.ts';
import {
  assignSeats,
  computeLayout,
  layoutKey,
  visibleInOffice,
  hideOfflineDuplicates,
  orderAgents,
  roomForViewport,
  roomOffset,
  routeInput,
  CELL_H,
  TILE,
  WALL_H,
  type LayoutAgent,
  type Rect,
  type RoomLayout,
} from './layout.ts';
import { decorFocus, decorKeepOut, packDecor } from './decor.ts';
import { hashString, OFFICE, STATUS_COLORS, STATUS_LABELS } from './palette.ts';
import { nameFont, PIXEL_FONT, truncateName, UI_FONT } from './fonts.ts';
import {
  BOSS_DESK,
  DESK,
  drawBoardInfo,
  drawCables,
  drawClockFace,
  drawDecor,
  drawClockHands,
  drawDoor,
  drawFloor,
  drawGitBoard,
  drawGitBoardInfo,
  drawLounge,
  drawPanel,
  drawPanelLamps,
  drawPicture,
  drawPlant,
  drawRack,
  drawRackLeds,
  drawShelf,
  drawSky,
  drawWall,
  drawWhiteboard,
  drawWindowFrame,
  gitBoardChars,
  type BoardInfo,
  type GitBoardInfo,
} from './sprites.ts';
import { boardBranch } from '../repo.ts';
import { breakDelay, canStartTrip, pathLength, RETRY_MS, stayDelay, tripState, walkPath, type Trip, type TripState } from './walk.ts';

const NAME_MAX = 14;
/** 바닥·벽을 방 밖으로 늘려 그리는 여유 (논리 px). 방 크기를 타일 단위로 내린 나머지가 캔버스 가장자리에 검은 띠로 남지 않게 */
const BLEED = 3 * TILE;

export interface SceneInput {
  agents: Record<string, AgentState>;
  firstSeen: readonly string[];
  selectedAgentId: string | null;
  /** 메인 에이전트 (큰 책상·왕관) */
  mainId?: string | undefined;
  /** 방 분위기: 서버랙 LED·배전반 램프·화이트보드 숫자 */
  ambient?: Ambient | undefined;
  /** git 게시판 내용 (없으면 저장소가 아닌 오피스) */
  repo?: Omit<GitBoardInfo, 'branch'> & { branch: string } | undefined;
  /** 오피스 id: 바닥 장식 배치의 시드 (새로고침해도 같은 자리) */
  officeId?: string | null | undefined;
  /** 다른 하네스와의 해결 불가 충돌 수 (배전반 경고등) */
  conflicts?: number | undefined;
}

export interface Ambient extends BoardInfo {
  /** 건물 전체에서 일하는 에이전트 / 전체 (랙 LED) */
  buildingWorking: number;
  buildingTotal: number;
  /** 연결된(살아 있는 에이전트가 있는) source 종류 수 (배전반 램프) */
  sources: number;
}

/** prefers-reduced-motion: 걷기·손짓·반짝임을 끄고 정적 포즈로 */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface SceneCallbacks {
  onSelect: (id: string) => void;
  onView: (view: View) => void;
  /** git 게시판 → 저장소 패널 */
  onRepo?: () => void;
  /** 키보드용 버튼 자리가 바뀌었을 때 (캔버스 위 투명 버튼 레이어) */
  onTargets?: (targets: A11yTarget[]) => void;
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
const SPOT_LABELS: Record<string, string> = {
  graph: '작업 그래프 (TASK GRAPH)',
  repo: '저장소 패널 (GIT BOARD)',
  dashboard: '대시보드 (DASHBOARD)',
  lobby: '로비로 나가기 (LOBBY)',
  connections: '연결 관리 (CONNECTIONS)',
};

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
  /** 방 좌표 (이름표 가운데 위) */
  x: number;
  y: number;
  /** "자리 비움" 위치 (방 좌표, 빈 의자 위) */
  awayX: number;
  awayY: number;
}

interface Hotspot {
  rect: Rect;
  label: Text;
  view: SpotTarget;
  glow: Graphics;
}

/**
 * 픽셀 오피스. 방(논리 좌표, 정수 배율 확대)과 글자 레이어(확대하지 않음)로 나뉜다.
 * 에이전트 집합이 바뀔 때만 레이아웃을 다시 만들고, 매 프레임엔 애니메이션만 갱신한다.
 */
export class OfficeScene {
  private app: Application | undefined;
  private readonly room = new Container();
  private readonly text = new Container();
  /** 방의 고정 그림(바닥·벽·장식·오브젝트). 방 크기만 바뀌면 이것만 다시 그린다 */
  private staticLayer = new Container();
  /** 오브젝트 이름표 (staticLayer와 같이 다시 만든다) */
  private spotText = new Container();
  private layout: RoomLayout | undefined;
  private key = '';
  /** 방 크기·장식 시드 키 (바뀌면 고정 그림만 다시 그리고 책상은 옮긴다) */
  private roomKey = '';
  private views = new Map<string, DeskView | SubView>();
  private labels = new Map<string, Label>();
  private hotspots: Hotspot[] = [];
  private emptyText: Text | undefined;
  /** 빈 오피스 안내 뒤의 판 (장식 위에 겹쳐도 읽히게) */
  private emptyPlate: Graphics | undefined;
  private leds = new Graphics();
  private ledRect: Rect | undefined;
  private sky = new Graphics();
  private clockHands = new Graphics();
  private lamps = new Graphics();
  private board = new Graphics();
  private gitInfo = new Graphics();
  private walkers = new Container();
  /** 애니메이션 레이어를 마지막으로 그린 키 (바뀔 때만 다시 그린다) */
  private drawn = { sky: '', clock: '', leds: '', lamps: '', board: '', git: '' };
  /** 라운지 휴식: 다음 휴식 시각과 회차, 다녀오는 중인 길 */
  private breaks = new Map<string, { n: number; at: number }>();
  private trips = new Map<string, Trip & { slot: number }>();
  private reduced = prefersReducedMotion();
  private motionQuery: MediaQueryList | undefined;
  private readonly onMotion = (e: MediaQueryListEvent) => {
    this.reduced = e.matches;
    if (e.matches) this.trips.clear();
  };
  private input: SceneInput = { agents: {}, firstSeen: [], selectedAgentId: null };
  /** agentId → 현재 상태가 시작된 시각 (done 반짝임용) */
  private since = new Map<string, { status: string; at: number }>();
  private fit = { scale: 1, x: 0, y: 0 };
  private cols = 0;
  /** 오래된 offline 숨기기를 주기적으로 다시 판단 */
  private lastRecheck = 0;
  /** 화면 크기 버킷이 바뀐 횟수 등 디버그용 */
  private relayouts = 0;
  /** 방이 화면보다 길 때 휠로 내린 양 (CSS px) */
  private scrollY = 0;
  private maxScroll = 0;
  private readonly onWheel = (e: WheelEvent) => {
    if (this.maxScroll <= 0) return;
    e.preventDefault();
    this.scrollY = Math.max(0, Math.min(this.maxScroll, this.scrollY + e.deltaY));
    this.room.position.set(this.fit.x, this.fit.y - this.scrollY);
    this.placeText();
  };
  private destroyed = false;
  private observer: ResizeObserver | undefined;

  constructor(
    private readonly host: HTMLElement,
    private readonly cb: SceneCallbacks,
  ) {}

  async init(): Promise<void> {
    TextureStyle.defaultOptions.scaleMode = 'nearest';
    const app = new Application();
    await app.init({
      width: Math.max(1, this.host.clientWidth),
      height: Math.max(1, this.host.clientHeight),
      background: 0x121318,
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
    this.host.appendChild(app.canvas);
    app.stage.addChild(this.room, this.text);
    app.ticker.add(() => this.tick());
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.host);
    this.host.addEventListener('wheel', this.onWheel, { passive: false });
    if (typeof window.matchMedia === 'function') {
      this.motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.motionQuery.addEventListener('change', this.onMotion);
    }
    this.rebuild(true);
  }

  /** 디버그·스크린샷용: 지금 방 크기와 배율, 장식 수 */
  roomInfo(): { scale: number; cols: number; width: number; height: number; offsetX: number; decor: number; relayouts: number } | null {
    const l = this.layout;
    if (!l) return null;
    return { scale: this.fit.scale, cols: this.cols, width: l.width, height: l.height, offsetX: this.fit.x, decor: this.decorCount, relayouts: this.relayouts };
  }

  private decorCount = 0;

  /** 스토어가 바뀔 때마다 호출. 레이아웃 키가 바뀌었을 때만 다시 만든다. */
  setInput(input: SceneInput): void {
    this.input = input;
    if (!this.app) return;
    this.rebuild(false);
    for (const [id, v] of this.views) v.setSelected(id === input.selectedAgentId);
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
    this.motionQuery?.removeEventListener('change', this.onMotion);
    this.app?.destroy({ removeView: true }, { children: true });
    this.app = undefined;
  }

  /** 디버그·스크린샷용: 에이전트 책상의 화면(CSS px, 캔버스 기준) 좌표 */
  agentPoint(id: string): { x: number; y: number } | null {
    const l = this.layout;
    if (!l) return null;
    const d = l.desks.find((s) => s.agentId === id);
    const s = l.subs.find((s) => s.agentId === id);
    const geom = d?.boss ? BOSS_DESK : DESK;
    const p = d ? { x: d.x + geom.charX + 8, y: d.y + 30 } : s ? { x: s.x + 5, y: s.y + 6 } : null;
    if (!p) return null;
    return this.toScreen(p.x, p.y);
  }

  /** 디버그·스크린샷용: 뷰로 가는 오브젝트(화이트보드 등)의 화면 좌표 */
  hotspotPoint(view: SpotTarget): { x: number; y: number } | null {
    const h = this.hotspots.find((s) => s.view === view);
    return h ? this.toScreen(h.rect.x + h.rect.w / 2, h.rect.y + h.rect.h / 2) : null;
  }

  /** 디버그·스크린샷용: 지금 라운지에 다녀오는 인원 */
  walkingCount(): number {
    return this.trips.size;
  }

  /** 디버그·스크린샷용: reduced-motion 적용 여부 */
  reducedMotion(): boolean {
    return this.reduced;
  }

  /** 디버그·스크린샷용: 쉬는 에이전트를 지금 바로 라운지로 보낸다 (경과 시간 ms만큼 이미 걸은 상태로) */
  startBreakNow(id: string, elapsedMs = 0): boolean {
    const b = this.breaks.get(id);
    if (!b || this.trips.has(id)) return false;
    b.at = performance.now() - elapsedMs;
    this.tick();
    const t = this.trips.get(id);
    if (t) t.startedAt = performance.now() - elapsedMs;
    return !!t;
  }

  private ordered(): (LayoutAgent & { agent: AgentState })[] {
    const now = Date.now();
    const list = hideOfflineDuplicates(Object.values(this.input.agents).filter((a) => visibleInOffice(a, now)))
      .map((agent) => {
        const parent = parentOf(agent);
        return { id: agent.id, offline: agent.status === 'offline', agent, ...(parent ? { parent } : {}) };
      });
    return orderAgents(list, this.input.firstSeen);
  }

  /** 지금 화면과 에이전트로 방 크기·배율·열 수를 고른다 (이전 값으로 히스테리시스) */
  private roomFor(ordered: readonly LayoutAgent[], mainId: string | undefined) {
    const seats = assignSeats(ordered, mainId);
    const prev = this.cols > 0 ? { scale: this.fit.scale, cols: this.cols } : undefined;
    return roomForViewport(this.host.clientWidth, this.host.clientHeight, seats.deskAgents.length, { boss: !!seats.boss, ...(prev ? { prev } : {}) });
  }

  /**
   * 에이전트 집합(레이아웃 키)이 바뀌면 전부 다시 만들고, 방 크기(버킷)만 바뀌면 고정 그림만 다시 그리고 책상을 옮긴다.
   * 바뀐 게 있으면 true (그 안에서 applyFit까지 한다).
   */
  private rebuild(force: boolean): boolean {
    const ordered = this.ordered();
    const mainId = this.input.mainId && ordered.some((o) => o.id === this.input.mainId) ? this.input.mainId : undefined;
    const room = this.roomFor(ordered, mainId);
    const key = layoutKey(ordered, room.cols, mainId);
    const seed = this.input.officeId ?? '';
    const roomKey = `${room.scale}|${room.wTiles}x${room.hTiles}|${seed}`;
    if (!force && key === this.key && roomKey === this.roomKey) return false;
    const full = force || key !== this.key;
    this.key = key;
    this.roomKey = roomKey;
    this.cols = room.cols;
    this.fit.scale = room.scale;
    // 자리가 바뀌면 다녀오던 길도 의미가 없다 → 모두 자리로
    this.trips.clear();
    this.drawn = { sky: '', clock: '', leds: '', lamps: '', board: '', git: '' };

    const layout = computeLayout(ordered, room.cols, mainId, room);
    this.layout = layout;
    if (!full) {
      this.relayouts++;
      this.drawStatic(layout, seed);
      this.placeViews(layout);
      this.applyFit();
      return true;
    }

    for (const v of this.views.values()) v.destroy();
    this.views.clear();
    this.room.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.text.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.labels.clear();
    this.emptyText = undefined;
    this.emptyPlate = undefined;
    this.staticLayer = new Container();
    this.spotText = new Container();
    this.room.addChild(this.staticLayer);
    this.text.addChild(this.spotText);
    this.drawStatic(layout, seed);

    const byId = new Map(ordered.map((o) => [o.id, o.agent]));
    const onSelect = (id: string) => this.cb.onSelect(id);
    for (const d of layout.desks) {
      const agent = byId.get(d.agentId)!;
      const view = new DeskView(d.agentId, agent, onSelect, !!d.boss);
      this.room.addChild(view.root);
      this.views.set(d.agentId, view);
      this.labels.set(d.agentId, this.makeLabel(!!d.boss));
    }
    for (const s of layout.subs) {
      const view = new SubView(s.agentId, byId.get(s.agentId)!, onSelect);
      this.room.addChild(view.root);
      this.views.set(s.agentId, view);
    }
    this.placeViews(layout);
    // 걷는 사람은 모든 책상 위에 (통로는 윗줄 책상 앞이라 앞에 그려져야 맞다)
    this.walkers = new Container();
    this.walkers.eventMode = 'none';
    for (const v of this.views.values()) if (v instanceof DeskView) this.walkers.addChild(v.walker);
    this.room.addChild(this.walkers);
    if (ordered.length === 0) {
      this.emptyText = new Text({
        text: '연결된 AI가 없습니다 — 배전반을 눌러 연결하세요',
        style: { fontFamily: UI_FONT, fontSize: 14, fill: 0xe8e4da, align: 'center' },
      });
      this.emptyText.anchor.set(0.5);
      this.emptyPlate = new Graphics();
      this.text.addChild(this.emptyPlate, this.emptyText);
    }
    for (const [id, v] of this.views) v.setSelected(id === this.input.selectedAgentId);
    this.refreshLabels();
    this.applyFit();
    return true;
  }

  /** 책상·보조 의자 뷰와 이름표 위치 (방 좌표) */
  private placeViews(layout: RoomLayout): void {
    for (const d of layout.desks) {
      this.views.get(d.agentId)?.root.position.set(d.x, d.y);
      const l = this.labels.get(d.agentId);
      if (!l) continue;
      const g = d.boss ? BOSS_DESK : DESK;
      l.x = d.x + g.labelX;
      l.y = d.y + g.labelY;
      l.awayX = d.x + g.charX + 8;
      l.awayY = d.y + g.charY + 14;
    }
    for (const s of layout.subs) this.views.get(s.agentId)?.root.position.set(s.x, s.y);
  }

  /** 고정 그림 레이어를 비우고 다시 그린다 */
  private drawStatic(l: RoomLayout, seed: string): void {
    this.staticLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.spotText.removeChildren().forEach((c) => c.destroy());
    this.hotspots = [];
    this.drawRoom(l, seed);
  }

  private drawRoom(l: RoomLayout, seed: string): void {
    const o = l.objects;
    const layer = this.staticLayer;
    // 바닥·벽은 방 밖으로 BLEED만큼 더 그린다 (캔버스가 방보다 몇 px 크면 그 틈을 덮는다)
    const bg = new Graphics();
    drawFloor(bg, { x: -BLEED, y: l.floor.y, w: l.width + BLEED * 2, h: l.floor.h + BLEED });
    const wall = new Graphics();
    drawWall(wall, l.width + BLEED * 2, WALL_H);
    wall.position.set(-BLEED, 0);
    const decor = new Graphics();
    const items = packDecor({ wTiles: Math.floor(l.width / TILE), hTiles: Math.floor(l.height / TILE), keepOut: decorKeepOut(l), focus: decorFocus(l), seed: hashString(seed || 'office') });
    for (const d of items) drawDecor(decor, d);
    this.decorCount = items.length;
    decor.eventMode = 'none';
    drawCables(decor, o.rack.x + o.rack.w, o.panel.x + o.panel.w / 2, WALL_H - 3);
    layer.addChild(bg, wall, decor);
    // 창밖 하늘은 따로 (별·구름 애니메이션), 창틀은 그 위에
    this.sky = new Graphics();
    layer.addChild(this.sky);
    const fg = new Graphics();
    for (const w of o.windows) drawWindowFrame(fg, w);
    o.frames.forEach((f, i) => drawPicture(fg, f, hashString(seed) + i));
    drawClockFace(fg, o.clock);
    drawShelf(fg, o.shelf);
    drawPlant(fg, o.gitBoard.x + o.gitBoard.w + 1, WALL_H - 14, 0);
    drawPlant(fg, o.panel.x + o.panel.w + 1, WALL_H - 14, 1);
    drawLounge(fg, o.lounge);
    drawPlant(fg, o.lounge.x + o.lounge.w + 1, WALL_H - 14, 2);
    layer.addChild(fg);
    this.clockHands = new Graphics();
    this.clockHands.eventMode = 'none';
    layer.addChild(this.clockHands);

    const spot = (rect: Rect, label: string, view: SpotTarget, draw: (g: Graphics, r: Rect) => void) => {
      const g = new Graphics();
      draw(g, rect);
      const glow = new Graphics();
      glow.rect(rect.x - 1, rect.y - 1, rect.w + 2, rect.h + 2).fill({ color: OFFICE.white, alpha: 0.22 });
      glow.visible = false;
      const c = new Container();
      c.addChild(g, glow);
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
      c.on('pointertap', () => (view === 'repo' ? this.cb.onRepo?.() : this.cb.onView(view)));
      layer.addChild(c);
      this.hotspots.push({ rect, label: text, view, glow });
      return c;
    };
    spot(o.whiteboard, 'TASK GRAPH', 'graph', drawWhiteboard);
    this.board = new Graphics();
    this.board.eventMode = 'none';
    layer.addChild(this.board);
    spot(o.gitBoard, 'GIT BOARD', 'repo', drawGitBoard);
    this.gitInfo = new Graphics();
    this.gitInfo.eventMode = 'none';
    layer.addChild(this.gitInfo);
    spot(o.rack, 'DASHBOARD', 'dashboard', drawRack);
    this.ledRect = o.rack;
    this.leds = new Graphics();
    this.leds.eventMode = 'none';
    layer.addChild(this.leds);
    spot(o.door, 'LOBBY', 'lobby', drawDoor); // 문 = 로비(건물 지도)로
    spot(o.panel, 'CONNECTIONS', 'connections', drawPanel);
    this.lamps = new Graphics();
    this.lamps.eventMode = 'none';
    layer.addChild(this.lamps);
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
    const away = new Text({
      text: '자리 비움',
      style: { fontFamily: UI_FONT, fontSize: 10, fill: 0xf0ebe0, stroke: { color: 0x1a1612, width: 3 } },
    });
    away.anchor.set(0.5);
    away.alpha = 0.75;
    const plate = new Graphics();
    this.text.addChild(plate, dot, name, away);
    return { name, dot, plate, boss, away, x: 0, y: 0, awayX: 0, awayY: 0 };
  }

  /** 이름·상태 점 내용 갱신 (위치는 resize에서) */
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
          // system-ui는 같은 크기에서 더 커 보여서 조금 줄인다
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
    if (!this.app || !this.layout) return;
    // 방 크기 버킷·열 수가 바뀌면 다시 배치 (그 안에서 applyFit), 아니면 위치만
    if (!this.rebuild(false)) this.applyFit();
  }

  /** 캔버스 크기·방 배율·오프셋·스크롤을 맞추고 글자 레이어를 옮긴다 */
  private applyFit(): void {
    const app = this.app;
    const l = this.layout;
    if (!app || !l) return;
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    const resized = app.renderer.width !== w || app.renderer.height !== h;
    if (resized) app.renderer.resize(w, h);
    const scale = this.fit.scale;
    this.fit = { scale, x: roomOffset(w, l.width, scale), y: 0 };
    this.maxScroll = Math.max(0, l.height * scale - h);
    this.scrollY = Math.min(this.scrollY, this.maxScroll);
    this.room.scale.set(scale);
    this.room.position.set(this.fit.x, this.fit.y - this.scrollY);
    this.placeText();
    // renderer.resize()는 캔버스를 비운다. 다음 프레임의 ticker를 기다리면 빈 캔버스가 한 번 화면에 나가 깜빡이므로
    // (ResizeObserver는 rAF 뒤·그리기 전에 불린다) 같은 프레임 안에서 바로 다시 그린다.
    if (resized) app.render();
  }

  private toScreen(x: number, y: number): { x: number; y: number } {
    return { x: this.fit.x + x * this.fit.scale, y: this.fit.y - this.scrollY + y * this.fit.scale };
  }

  private placeText(): void {
    const s = this.fit.scale;
    for (const l of this.labels.values()) {
      // 배율이 작으면 이름표가 겹치므로 줄인다
      l.name.scale.set(s >= 2 ? 1 : 0.8);
      const p = this.toScreen(l.x, l.y);
      const nameW = Math.ceil(l.name.width);
      const nameH = Math.ceil(l.name.height);
      const total = 6 + 4 + nameW;
      const left = Math.round(p.x - total / 2);
      const top = Math.round(p.y - nameH / 2);
      l.dot.position.set(left, Math.round(top + (nameH - 6) / 2));
      l.name.position.set(left + 10, top);
      // 명패: 상태 점이 왼쪽에 들어간 작은 판 (메인은 금테)
      const pad = s >= 2 ? 4 : 2;
      l.plate.clear();
      l.plate.rect(left - pad - 1, top - 2, total + pad * 2 + 2, nameH + 3).fill(l.boss ? OFFICE.bossTrim : OFFICE.plateEdge);
      l.plate.rect(left - pad, top - 1, total + pad * 2, nameH + 1).fill(l.boss ? OFFICE.plateBoss : OFFICE.plate);
      l.plate.rect(left - pad, top + nameH, total + pad * 2, 1).fill({ color: OFFICE.outline, alpha: 0.5 });
      // 빈 의자 위 (모니터와 겹치지 않게 캐릭터 자리 가운데)
      const away = this.toScreen(l.awayX, l.awayY);
      l.away.position.set(Math.round(away.x), Math.round(away.y));
    }
    for (const h of this.hotspots) {
      const p = this.toScreen(h.rect.x + h.rect.w / 2, h.rect.y + h.rect.h + 3);
      h.label.position.set(Math.round(p.x), Math.round(p.y));
    }
    if (this.emptyText && this.layout) {
      // 책상 자리(장식이 놓이지 않는 그리드) 가운데, 판을 깔아서
      const g = this.layout.grid;
      const p = this.toScreen(g.x + g.w / 2, g.y + Math.max(g.h, 2 * TILE) / 2);
      const x = Math.round(p.x);
      const y = Math.round(p.y);
      this.emptyText.position.set(x, y);
      const w = Math.ceil(this.emptyText.width) + 28;
      const h = Math.ceil(this.emptyText.height) + 16;
      const left = Math.round(x - w / 2);
      const top = Math.round(y - h / 2);
      this.emptyPlate?.clear();
      this.emptyPlate?.rect(left - 1, top - 1, w + 2, h + 2).fill(OFFICE.plateEdge);
      this.emptyPlate?.rect(left, top, w, h).fill({ color: 0x121318, alpha: 0.88 });
    }
    this.emitTargets();
  }

  /** 키보드 버튼 레이어: 오브젝트 → 에이전트 순서. 자리·이름이 바뀔 때만 알린다 */
  private emitTargets(): void {
    if (!this.cb.onTargets || !this.layout) return;
    const s = this.fit.scale;
    const box = (r: Rect) => {
      const p = this.toScreen(r.x, r.y);
      return { x: Math.round(p.x), y: Math.round(p.y), w: Math.round(r.w * s), h: Math.round(r.h * s) };
    };
    const out: A11yTarget[] = [];
    for (const h of this.hotspots) {
      const r = { x: h.rect.x - 2, y: h.rect.y - 2, w: h.rect.w + 4, h: h.rect.h + 4 };
      out.push({ key: `spot:${h.view}`, label: SPOT_LABELS[h.view] ?? h.view, spot: h.view, ...box(r) });
    }
    const agentLabel = (id: string) => {
      const a = this.input.agents[id];
      return a ? `에이전트 ${a.name} — ${STATUS_LABELS[a.status]}` : `에이전트 ${id}`;
    };
    for (const d of this.layout.desks) {
      const g = d.boss ? BOSS_DESK : DESK;
      out.push({ key: `agent:${d.agentId}`, label: agentLabel(d.agentId) + (d.boss ? ' (메인)' : ''), agentId: d.agentId, ...box({ x: d.x, y: d.y, w: g.hitW, h: CELL_H }) });
    }
    for (const sub of this.layout.subs) {
      out.push({ key: `agent:${sub.agentId}`, label: `${agentLabel(sub.agentId)} (서브에이전트)`, agentId: sub.agentId, ...box({ x: sub.x - 1, y: sub.y - 10, w: 12, h: 30 }) });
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

  /** 포커스 간 버튼이 화면 밖이면 방을 스크롤해서 보이게 한다 (화면 CSS px) */
  reveal(top: number, bottom: number): void {
    if (this.maxScroll <= 0) return;
    const h = this.host.clientHeight;
    let next = this.scrollY;
    if (top < 0) next += top - 8;
    else if (bottom > h) next += bottom - h + 8;
    next = Math.max(0, Math.min(this.maxScroll, next));
    if (next === this.scrollY) return;
    this.scrollY = next;
    this.room.position.set(this.fit.x, this.fit.y - this.scrollY);
    this.placeText();
  }

  private tick(): void {
    const now = performance.now();
    const wall = Date.now();
    if (now - this.lastRecheck > 5000) {
      this.lastRecheck = now;
      this.rebuild(false);
    }
    const reduced = this.reduced;
    const deskById = new Map(this.layout?.desks.map((d) => [d.agentId, d]));
    for (const [id, v] of this.views) {
      const a = this.input.agents[id];
      if (!a) continue;
      let s = this.since.get(id);
      if (!s || s.status !== a.status) {
        // 상태가 시작된 시각 = 그 상태를 만든 이벤트 시각. 새로고침 직후 오래된 done이 다시 반짝이지 않게.
        s = { status: a.status, at: Math.min(wall, a.statusSince ?? a.lastTs) };
        this.since.set(id, s);
      }
      const since = s.at - wall + now;
      if (v instanceof DeskView) v.update(a, now, since, { reduced, trip: this.tripFor(id, a, now, since, deskById.get(id)) });
      else v.update(a, now, since, { reduced, trip: null });
    }
    this.tickAmbient(now, wall, reduced);
  }

  /** 라운지 휴식 일정: 쉬는 동안 30~90초마다 한 번, 동시에 MAX_WALKERS명까지. 일이 생기면 즉시 자리로. */
  private tripFor(id: string, a: AgentState, now: number, since: number, desk: RoomLayout['desks'][number] | undefined): TripState | null {
    const free = !!desk && canTakeBreak(a.status, now, since);
    const trip = this.trips.get(id);
    if (!free || this.reduced) {
      this.trips.delete(id);
      if (!free) this.breaks.delete(id);
      return null;
    }
    const seed = hashString(id);
    let b = this.breaks.get(id);
    if (!b) {
      b = { n: 0, at: now + breakDelay(seed, 0) };
      this.breaks.set(id, b);
    }
    if (trip) {
      const st = tripState(trip, now);
      if (st.phase !== 'over') return st;
      this.trips.delete(id);
      b.n++;
      b.at = now + breakDelay(seed, b.n);
      return null;
    }
    if (now < b.at || !this.layout || !desk) return null;
    if (!canStartTrip(this.trips.size, this.reduced)) {
      b.at = now + RETRY_MS;
      return null;
    }
    const used = new Set([...this.trips.values()].map((t) => t.slot));
    const slot = [0, 1, 2].find((n) => !used.has(n)) ?? 0;
    const path = walkPath(routeInput(this.layout, desk, (desk.boss ? BOSS_DESK : DESK).charX, slot));
    const t = { path, length: pathLength(path), startedAt: now, stayMs: stayDelay(seed, b.n), slot };
    this.trips.set(id, t);
    return tripState(t, now);
  }

  /** 하늘·시계·랙 LED·배전반·화이트보드: 키가 바뀔 때만 다시 그린다 */
  private tickAmbient(now: number, wall: number, reduced: boolean): void {
    const l = this.layout;
    if (!l) return;
    const amb = this.input.ambient;
    const skyKey = reduced ? 'still' : String(Math.floor(now / 400));
    if (skyKey !== this.drawn.sky) {
      this.drawn.sky = skyKey;
      drawSky(this.sky, l.objects.windows, wall, reduced);
    }
    const date = new Date(wall);
    const clockKey = reduced ? `${date.getHours()}:${date.getMinutes()}` : String(Math.floor(wall / 1000));
    if (clockKey !== this.drawn.clock) {
      this.drawn.clock = clockKey;
      drawClockHands(this.clockHands, l.objects.clock, date, !reduced);
    }
    if (this.ledRect) {
      const activity = amb && amb.buildingTotal > 0 ? amb.buildingWorking / amb.buildingTotal : 0;
      // 바쁠수록 빨리 깜빡인다 (700ms → 250ms)
      const period = 700 - 450 * activity;
      const frame = reduced ? 0 : Math.floor(now / period);
      const ledKey = `${frame}|${activity.toFixed(2)}`;
      if (ledKey !== this.drawn.leds) {
        this.drawn.leds = ledKey;
        drawRackLeds(this.leds, this.ledRect, frame, activity);
      }
    }
    const warn = (this.input.conflicts ?? 0) > 0;
    const lampKey = `${amb?.sources ?? 0}|${warn}`;
    if (lampKey !== this.drawn.lamps) {
      this.drawn.lamps = lampKey;
      drawPanelLamps(this.lamps, l.objects.panel, amb?.sources ?? 0, warn);
    }
    const info: BoardInfo = { tasksDone: amb?.tasksDone ?? 0, tasksTotal: amb?.tasksTotal ?? 0, working: amb?.working ?? 0, waiting: amb?.waiting ?? 0 };
    const boardKey = `${info.tasksDone}/${info.tasksTotal}|${info.working}|${info.waiting}`;
    if (boardKey !== this.drawn.board) {
      this.drawn.board = boardKey;
      drawBoardInfo(this.board, l.objects.whiteboard, info);
    }
    const repo = this.input.repo;
    const git: GitBoardInfo = repo
      ? { ...repo, branch: boardBranch(repo.branch, gitBoardChars(l.objects.gitBoard)) }
      : { changes: 0, ci: 'none', ahead: 0, behind: 0 };
    const gitKey = `${git.branch ?? ''}|${git.changes}|${git.ci}|${git.ahead}|${git.behind}`;
    if (gitKey !== this.drawn.git) {
      this.drawn.git = gitKey;
      drawGitBoardInfo(this.gitInfo, l.objects.gitBoard, git);
    }
  }
}
