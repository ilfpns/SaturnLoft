import { Application, Container, Graphics, Rectangle, Text, TextureStyle, type TextStyleOptions } from 'pixi.js';
import type { AgentState } from '@oma/shared';
import type { View } from '../store.ts';
import { DeskView } from './Character.ts';
import { screenFor } from './anim.ts';
import { hideOfflineDuplicates, layoutKey, orderAgents, visibleInOffice, type LayoutAgent, type Rect } from './layout.ts';
import { hashString, OFFICE, STATION, STATUS_COLORS, STATUS_LABELS } from './palette.ts';
import { nameFont, PIXEL_FONT, truncateName, UI_FONT } from './fonts.ts';
import {
  assignLounge,
  computeStation,
  contentHeight,
  DESK_GEOM,
  loungeColors,
  placeKey,
  placePoint,
  routeFor,
  stationFit,
  stationOffset,
  type Place,
  type Station,
} from './station.ts';
import { fadeAlpha, isResting, isWorking, poseFor, poseFrame, starColor, type StarPose } from './star.ts';
import { OfflineView, StarView } from './StarView.ts';
import { glowSprite, SpaceBackdrop } from './space.ts';
import {
  DESK_PROPS,
  drawAirlock,
  drawBar,
  drawBoardInfo,
  drawComms,
  drawCommsLamps,
  drawFloor,
  drawGitScreen,
  drawGitScreenInfo,
  drawHull,
  drawPendants,
  drawProp,
  drawRack,
  drawRackLeds,
  drawSofaUnit,
  drawWall,
  drawWhiteboard,
  drawWindows,
  gitBoardChars,
  neonPoint,
  sofaLampPoint,
  type BoardInfo,
  type GitBoardInfo,
} from './sprites.ts';
import { boardBranch } from '../repo.ts';
import { makeMove, moveState, reverseMove, walkPath, type Move, type Pt } from './walk.ts';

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
  private desks = new Map<string, DeskView>();
  private deskList: DeskView[] = [];
  private stars = new Map<string, StarView>();
  private offline = new Map<string, OfflineView>();
  private deskOf = new Map<string, number>();
  private outsideOf = new Map<string, number>();
  private lounge = new Map<string, number>();
  private restKey = '';
  private motion = new Map<string, Motion>();
  private labels = new Map<string, Label>();
  private hotspots: Hotspot[] = [];
  private emptyText: Text | undefined;
  private emptyPlate: Graphics | undefined;
  private leds = new Graphics();
  private lamps = new Graphics();
  private board = new Graphics();
  private gitInfo = new Graphics();
  private drawn = { leds: '', lamps: '', board: '', git: '' };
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
  private contentH = 0;
  private lastRecheck = 0;
  private relayouts = 0;
  private poses = new Map<string, StarPose | 'outside'>();
  /** 정거장이 화면보다 길 때 휠로 내린 양 (CSS px) */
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
    this.host.appendChild(app.canvas);
    app.stage.addChild(this.backdrop.root, this.room, this.text);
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

  /** 디버그·스크린샷용: 정거장 크기와 배율 */
  roomInfo(): { scale: number; cols: number; rows: number; width: number; height: number; offsetX: number; offsetY: number; loungeSeats: number; relayouts: number } | null {
    const st = this.station;
    if (!st) return null;
    return { scale: this.fit.scale, cols: st.cols, rows: st.rows, width: st.width, height: st.height, offsetX: this.fit.x, offsetY: this.fit.y, loungeSeats: st.loungeSeats.length, relayouts: this.relayouts };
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
    return n;
  }

  /** 디버그·스크린샷용: 에이전트별 지금 포즈 */
  poseMap(): Record<string, StarPose | 'outside'> {
    return Object.fromEntries(this.poses);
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
   * 에이전트 집합·열·줄이 바뀌면 전부 다시 만든다. 배율만 바뀌면 applyFit만 한다.
   * 다시 만들었으면 true.
   */
  private rebuild(force: boolean): boolean {
    const mainId = this.input.mainId && this.input.agents[this.input.mainId]?.status !== 'offline' ? this.input.mainId : undefined;
    const ordered = this.ordered(mainId);
    const prev = this.cols > 0 ? { scale: this.fit.scale, cols: this.cols } : undefined;
    const fit = stationFit(this.host.clientWidth, this.host.clientHeight, ordered.length, prev);
    const seed = this.input.officeId ?? '';
    const key = `${layoutKey(ordered, fit.cols, fit.rows, mainId)}|${seed}`;
    const scaleChanged = fit.scale !== this.fit.scale;
    this.fit.scale = fit.scale;
    this.cols = fit.cols;
    if (!force && key === this.key) {
      if (scaleChanged) this.applyFit();
      return scaleChanged;
    }
    this.key = key;
    this.relayouts++;

    const offlineIds = ordered.filter((o) => o.offline).map((o) => o.id);
    const st = computeStation(fit.cols, fit.rows, offlineIds.length);
    this.station = st;
    this.contentH = contentHeight(st, offlineIds.length);

    for (const d of this.deskList) d.destroy();
    for (const s of this.stars.values()) s.destroy();
    for (const o of this.offline.values()) o.destroy();
    this.desks.clear();
    this.deskList = [];
    this.stars.clear();
    this.offline.clear();
    this.deskOf.clear();
    this.outsideOf.clear();
    this.motion.clear();
    this.poses.clear();
    this.lounge.clear();
    this.restKey = '';
    this.drawn = { leds: '', lamps: '', board: '', git: '' };
    this.room.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.text.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.labels.clear();
    this.emptyText = undefined;
    this.emptyPlate = undefined;
    this.staticLayer = new Container();
    this.chairLayer = new Container();
    this.starLayer = new Container();
    this.deskLayer = new Container();
    this.glowLayer = new Container();
    this.glowLayer.eventMode = 'none';
    this.spotText = new Container();
    this.room.addChild(this.staticLayer, this.chairLayer, this.starLayer, this.deskLayer, this.glowLayer);
    this.text.addChild(this.spotText);
    const seedN = hashString(seed || 'office');
    this.drawStatic(st, seedN);

    const onSelect = (id: string) => this.cb.onSelect(id);
    ordered.forEach((o, i) => this.deskOf.set(o.id, i));
    offlineIds.forEach((id, i) => this.outsideOf.set(id, i));
    for (const slot of st.desks) {
      const o = ordered[slot.index];
      const prop = DESK_PROPS[(seedN + slot.index * 7 + (o ? hashString(o.id) : 0)) % DESK_PROPS.length]!;
      const view = new DeskView(slot, o?.id ?? null, prop, onSelect, !o || o.offline);
      this.chairLayer.addChild(view.back);
      this.deskLayer.addChild(view.front);
      this.deskList.push(view);
      if (o) {
        this.desks.set(o.id, view);
        this.labels.set(o.id, this.makeLabel(o.id === mainId));
      }
    }
    for (const o of ordered) {
      if (o.offline) {
        const v = new OfflineView(o.id, o.agent.source, onSelect);
        const p = st.outside[this.outsideOf.get(o.id)!]!;
        v.root.position.set(p.x, p.y);
        this.starLayer.addChild(v.root);
        this.offline.set(o.id, v);
      } else {
        const v = new StarView(o.id, o.agent.source, o.id === mainId, onSelect);
        this.starLayer.addChild(v.root);
        this.stars.set(o.id, v);
      }
    }
    this.placeLabels(st);
    if (ordered.length === 0) {
      this.emptyText = new Text({
        text: '연결된 AI가 없습니다 — 통신 패널을 눌러 연결하세요',
        style: { fontFamily: UI_FONT, fontSize: 14, fill: 0xe8e4da, align: 'center' },
      });
      this.emptyText.anchor.set(0.5);
      this.emptyPlate = new Graphics();
      this.text.addChild(this.emptyPlate, this.emptyText);
    }
    this.applySelection();
    this.refreshLabels();
    this.tick();
    this.applyFit();
    return true;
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

  /** 정거장 고정 그림: 헐·벽·창·바닥·조명·라운지·커피 바·슬롯 소품·핫스팟 */
  private drawStatic(st: Station, seed: number): void {
    const layer = this.staticLayer;
    this.hotspots = [];
    const g = new Graphics();
    drawHull(g, st.width, st.height);
    drawWall(g, st);
    drawWindows(g, st);
    drawFloor(g, st);
    drawPendants(g, st);
    const colors = loungeColors(seed);
    for (const u of st.sofas) drawSofaUnit(g, u, colors);
    drawBar(g, st);
    for (const p of st.props) drawProp(g, p);
    g.eventMode = 'none';
    layer.addChild(g);

    // 빛: 펜던트·플로어 램프·커피 머신·네온 (맨 위, 아주 옅게)
    for (const x of st.pendants) this.glowLayer.addChild(glowSprite(x, st.floorY + 4, 40, STATION.pendantGlow, 0.16));
    for (const u of st.sofas) {
      const p = sofaLampPoint(u);
      this.glowLayer.addChild(glowSprite(p.x, p.y + 6, 72, STATION.warmGlow, 0.22));
    }
    this.glowLayer.addChild(glowSprite(st.bar.x + 57, st.floorY - 46, 30, 0xffd27a, 0.1));
    const n = neonPoint(st);
    this.glowLayer.addChild(glowSprite(n.x, n.y, 28, STATION.neonGlow, 0.18));

    const spot = (rect: Rect, label: string, view: SpotTarget, draw: (g: Graphics, r: Rect) => void) => {
      const sg = new Graphics();
      draw(sg, rect);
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
      c.on('pointertap', () => (view === 'repo' ? this.cb.onRepo?.() : this.cb.onView(view)));
      layer.addChild(c);
      this.hotspots.push({ rect, label: text, view, glow });
    };
    const hs = st.hotspots;
    spot(hs.whiteboard, 'TASK GRAPH', 'graph', drawWhiteboard);
    this.board = new Graphics();
    this.board.eventMode = 'none';
    layer.addChild(this.board);
    spot(hs.gitScreen, 'GIT BOARD', 'repo', drawGitScreen);
    this.gitInfo = new Graphics();
    this.gitInfo.eventMode = 'none';
    layer.addChild(this.gitInfo);
    spot(hs.rack, 'DASHBOARD', 'dashboard', drawRack);
    this.leds = new Graphics();
    this.leds.eventMode = 'none';
    layer.addChild(this.leds);
    spot(hs.airlock, 'LOBBY', 'lobby', drawAirlock); // 에어록 = 로비(건물 지도)로
    spot(hs.comms, 'CONNECTIONS', 'connections', drawComms);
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
    const scale = this.fit.scale;
    this.fit = { scale, x: stationOffset(w, st.width, scale), y: stationOffset(h, this.contentH, scale) };
    this.maxScroll = Math.max(0, this.contentH * scale - h);
    this.scrollY = Math.min(this.scrollY, this.maxScroll);
    this.room.scale.set(scale);
    this.room.position.set(this.fit.x, this.fit.y - this.scrollY);
    this.backdrop?.fit(w, h, scale);
    this.placeText();
    // renderer.resize()는 캔버스를 비운다. 다음 프레임의 ticker를 기다리면 빈 캔버스가 한 번 화면에 나가 깜빡이므로
    // (ResizeObserver는 rAF 뒤·그리기 전에 불린다) 같은 프레임 안에서 바로 다시 그린다.
    if (resized) app.render();
  }

  private toScreen(x: number, y: number): { x: number; y: number } {
    return { x: this.fit.x + x * this.fit.scale, y: this.fit.y - this.scrollY + y * this.fit.scale };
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
    if (this.emptyText && this.station) {
      const wk = this.station.work;
      const p = this.toScreen(wk.x + wk.w / 2, this.station.floorY + 70);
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
      out.push({ key: `spot:${h.view}`, label: SPOT_LABELS[h.view] ?? h.view, spot: h.view, ...box(r) });
    }
    const hit = DESK_GEOM.hit;
    for (const [id, d] of this.deskOf) {
      const a = this.input.agents[id];
      const slot = st.desks[d]!;
      const label = (a ? `에이전트 ${a.name} — ${STATUS_LABELS[a.status]}` : `에이전트 ${id}`) + (id === this.input.mainId ? ' (메인)' : a && parentOf(a) ? ' (서브에이전트)' : '');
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

  /** 포커스 간 버튼이 화면 밖이면 정거장을 스크롤해서 보이게 한다 (화면 CSS px) */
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

  /** 쉬는 에이전트의 라운지 자리 (쉬는 집합이 바뀔 때만 다시 나눈다) */
  private updateLounge(st: Station): void {
    const resting: string[] = [];
    for (const id of this.deskOf.keys()) {
      const a = this.input.agents[id];
      if (a && this.stars.has(id) && isResting(a.status)) resting.push(id);
    }
    const k = resting.join(',');
    if (k === this.restKey) return;
    this.restKey = k;
    this.lounge = assignLounge(this.lounge, resting, st.loungeSeats.length);
  }

  /** 목표 자리가 바뀌면 걷기(또는 reduced-motion이면 fade)를 시작한다 */
  private retarget(st: Station, m: Motion, target: Place, now: number): void {
    const key = placeKey(target);
    const to = placePoint(st, target);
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
    if (m.move && m.move.from === key) {
      // 가던 길을 되돌아간다
      m.move = { m: reverseMove(m.move.m, now), from: fromKey };
      return;
    }
    let path: Pt[];
    if (fromPlace.kind === 'desk' && target.kind === 'lounge') path = walkPath(routeFor(st, fromPlace.desk, target.seat));
    else if (fromPlace.kind === 'lounge' && target.kind === 'desk') path = walkPath(routeFor(st, target.desk, fromPlace.seat)).reverse();
    else {
      const front = target.kind === 'lounge' ? st.loungeSeats[target.seat]!.frontY : m.pos.y;
      path = [m.pos, { x: m.pos.x, y: front }, { x: to.x, y: front }, to];
    }
    // 걷던 중이면 지금 자리에서 출발
    if (m.move) path = [{ ...m.pos }, { x: path[0]!.x, y: m.pos.y }, ...path];
    const pts = path.filter((p, i) => i === 0 || p.x !== path[i - 1]!.x || p.y !== path[i - 1]!.y);
    m.move = { m: makeMove(pts, now), from: fromKey };
  }

  private tick(): void {
    const st = this.station;
    if (!st) return;
    const now = performance.now();
    const wall = Date.now();
    if (now - this.lastRecheck > 5000) {
      this.lastRecheck = now;
      if (this.rebuild(false)) return;
    }
    const reduced = this.reduced;
    const tSec = now / 1000;
    this.updateLounge(st);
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
      desk.update(screenFor(a.status, now, since, hashString(id) % 5000, reduced));
      const view = this.stars.get(id);
      if (!view) {
        this.poses.set(id, 'outside');
        continue;
      }
      const seat = this.lounge.get(id);
      const target: Place = seat !== undefined ? { kind: 'lounge', seat } : { kind: 'desk', desk: this.deskOf.get(id)! };
      let m = this.motion.get(id);
      if (!m) {
        // 처음 보는 별은 걷지 않고 제자리에 둔다
        m = { place: target, key: placeKey(target), pos: placePoint(st, target), dir: 1 };
        this.motion.set(id, m);
      } else if (placeKey(target) !== m.key) this.retarget(st, m, target, now);
      let alpha = 1;
      if (m.move) {
        if (reduced) {
          m.fade = { from: { ...m.pos }, to: placePoint(st, m.place), at: now };
          m.move = undefined;
        } else {
          const ms = moveState(m.move.m, now);
          m.pos = ms.pos;
          if (ms.dx) m.dir = ms.dx;
          if (ms.done) m.move = undefined;
        }
      }
      if (m.fade) {
        const f = fadeAlpha(now - m.fade.at);
        alpha = f.alpha;
        m.pos = f.atTarget ? m.fade.to : m.fade.from;
        if (now - m.fade.at >= 150) m.fade = undefined;
      }
      const pose: StarPose = m.move ? 'walk' : poseFor(a.status, now - since);
      this.poses.set(id, pose);
      view.update(poseFrame(view.base, pose, a.status, tSec, view.seed, reduced, m.dir), starColor(a.status), isWorking(a.status));
      view.root.position.set(m.pos.x, m.pos.y);
      view.root.alpha = alpha;
    }
    this.tickAmbient(now, reduced);
  }

  /** 랙 LED·통신 패널·화이트보드·소형 화면: 키가 바뀔 때만 다시 그린다 */
  private tickAmbient(now: number, reduced: boolean): void {
    const st = this.station;
    if (!st) return;
    const amb = this.input.ambient;
    const hs = st.hotspots;
    const activity = amb && amb.buildingTotal > 0 ? amb.buildingWorking / amb.buildingTotal : 0;
    // 바쁠수록 빨리 깜빡인다 (700ms → 250ms)
    const period = 700 - 450 * activity;
    const frame = reduced ? 0 : Math.floor(now / period);
    const ledKey = `${frame}|${activity.toFixed(2)}`;
    if (ledKey !== this.drawn.leds) {
      this.drawn.leds = ledKey;
      drawRackLeds(this.leds, hs.rack, frame, activity);
    }
    const lampKey = String(amb?.sources ?? 0);
    if (lampKey !== this.drawn.lamps) {
      this.drawn.lamps = lampKey;
      drawCommsLamps(this.lamps, hs.comms, amb?.sources ?? 0);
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
