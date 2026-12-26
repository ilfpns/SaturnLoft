import { Application, Container, Graphics, Rectangle, Text, TextureStyle, type TextStyleOptions } from 'pixi.js';
import type { AgentState } from '@oma/shared';
import type { View } from '../store.ts';
import { DeskView, SubView } from './Character.ts';
import {
  chooseColsStable,
  computeLayout,
  fitScaleStable,
  layoutKey,
  visibleInOffice,
  orderAgents,
  TILE,
  WALL_H,
  type LayoutAgent,
  type Rect,
  type RoomLayout,
} from './layout.ts';
import { OFFICE, STATUS_COLORS } from './palette.ts';
import { nameFont, PIXEL_FONT, UI_FONT } from './fonts.ts';
import { BOSS_DESK, DESK, drawDoor, drawFloor, drawPanel, drawPlant, drawRack, drawRackLeds, drawWall, drawWhiteboard, drawWindow } from './sprites.ts';

const NAME_MAX = 14;

export interface SceneInput {
  agents: Record<string, AgentState>;
  firstSeen: readonly string[];
  selectedAgentId: string | null;
  /** 메인 에이전트 (큰 책상·왕관) */
  mainId?: string | undefined;
}

export interface SceneCallbacks {
  onSelect: (id: string) => void;
  onView: (view: View) => void;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function parentOf(a: AgentState): string | undefined {
  const p = a.meta?.parent;
  return typeof p === 'string' && p ? p : undefined;
}

interface Label {
  name: Text;
  dot: Graphics;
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
  view: View;
}

/**
 * 픽셀 오피스. 방(논리 좌표, 정수 배율 확대)과 글자 레이어(확대하지 않음)로 나뉜다.
 * 에이전트 집합이 바뀔 때만 레이아웃을 다시 만들고, 매 프레임엔 애니메이션만 갱신한다.
 */
export class OfficeScene {
  private app: Application | undefined;
  private readonly room = new Container();
  private readonly text = new Container();
  private layout: RoomLayout | undefined;
  private key = '';
  private views = new Map<string, DeskView | SubView>();
  private labels = new Map<string, Label>();
  private hotspots: Hotspot[] = [];
  private emptyText: Text | undefined;
  private leds = new Graphics();
  private ledRect: Rect | undefined;
  private input: SceneInput = { agents: {}, firstSeen: [], selectedAgentId: null };
  /** agentId → 현재 상태가 시작된 시각 (done 반짝임용) */
  private since = new Map<string, { status: string; at: number }>();
  private fit = { scale: 1, x: 0, y: 0 };
  private cols = 0;
  /** 오래된 offline 숨기기를 주기적으로 다시 판단 */
  private lastRecheck = 0;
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
    this.rebuild(true);
  }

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
  hotspotPoint(view: View): { x: number; y: number } | null {
    const h = this.hotspots.find((s) => s.view === view);
    return h ? this.toScreen(h.rect.x + h.rect.w / 2, h.rect.y + h.rect.h / 2) : null;
  }

  private ordered(): (LayoutAgent & { agent: AgentState })[] {
    const now = Date.now();
    const list = Object.values(this.input.agents)
      .filter((a) => visibleInOffice(a, now))
      .map((agent) => {
        const parent = parentOf(agent);
        return { id: agent.id, offline: agent.status === 'offline', agent, ...(parent ? { parent } : {}) };
      });
    return orderAgents(list, this.input.firstSeen);
  }

  private rebuild(force: boolean): void {
    const ordered = this.ordered();
    const cols = chooseColsStable(Math.max(1, this.host.clientWidth), this.cols);
    const mainId = this.input.mainId && ordered.some((o) => o.id === this.input.mainId) ? this.input.mainId : undefined;
    const key = layoutKey(ordered, cols, mainId);
    if (!force && key === this.key) return;
    this.key = key;
    this.cols = cols;

    for (const v of this.views.values()) v.destroy();
    this.views.clear();
    this.room.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.text.removeChildren().forEach((c) => c.destroy());
    this.labels.clear();
    this.hotspots = [];
    this.emptyText = undefined;

    const layout = computeLayout(ordered, cols, mainId);
    this.layout = layout;
    this.drawRoom(layout);

    const byId = new Map(ordered.map((o) => [o.id, o.agent]));
    const onSelect = (id: string) => this.cb.onSelect(id);
    for (const d of layout.desks) {
      const agent = byId.get(d.agentId)!;
      const view = new DeskView(d.agentId, agent, onSelect, !!d.boss);
      view.root.position.set(d.x, d.y);
      this.room.addChild(view.root);
      this.views.set(d.agentId, view);
      const g = d.boss ? BOSS_DESK : DESK;
      this.labels.set(d.agentId, this.makeLabel(d.x + g.labelX, d.y + g.labelY, d.x + g.charX + 8, d.y + g.charY + 12));
    }
    for (const s of layout.subs) {
      const view = new SubView(s.agentId, byId.get(s.agentId)!, onSelect);
      view.root.position.set(s.x, s.y);
      this.room.addChild(view.root);
      this.views.set(s.agentId, view);
    }
    if (ordered.length === 0) {
      this.emptyText = new Text({
        text: '연결된 AI가 없습니다 — 배전반을 눌러 연결하세요',
        style: { fontFamily: UI_FONT, fontSize: 14, fill: 0xe8e4da, align: 'center' },
      });
      this.emptyText.anchor.set(0.5);
      this.text.addChild(this.emptyText);
    }
    for (const [id, v] of this.views) v.setSelected(id === this.input.selectedAgentId);
    this.refreshLabels();
    this.resize();
  }

  private drawRoom(l: RoomLayout): void {
    const bg = new Graphics();
    drawFloor(bg, l.floor, TILE);
    drawWall(bg, l.width, WALL_H);
    const o = l.objects;
    o.windows.forEach((w, i) => drawWindow(bg, w, i + 3));
    drawPlant(bg, o.windows[1]!.x + o.windows[1]!.w + 2, WALL_H - 10);
    this.room.addChild(bg);

    const spot = (rect: Rect, label: string, view: View, draw: (g: Graphics, r: Rect) => void) => {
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
      this.text.addChild(text);
      c.on('pointerover', () => {
        glow.visible = true;
        text.visible = true;
      });
      c.on('pointerout', () => {
        glow.visible = false;
        text.visible = false;
      });
      c.on('pointertap', () => this.cb.onView(view));
      this.room.addChild(c);
      this.hotspots.push({ rect, label: text, view });
      return c;
    };
    spot(o.whiteboard, 'TASK GRAPH', 'graph', drawWhiteboard);
    spot(o.rack, 'DASHBOARD', 'dashboard', drawRack);
    this.ledRect = o.rack;
    this.leds = new Graphics();
    this.leds.eventMode = 'none';
    this.room.addChild(this.leds);
    spot(o.door, 'LOBBY', 'lobby', drawDoor); // 문 = 로비(건물 지도)로
    spot(o.panel, 'CONNECTIONS', 'connections', drawPanel);
  }

  private tagStyle(): TextStyleOptions {
    return {
      fontFamily: PIXEL_FONT,
      fontSize: 11,
      fill: 0xfff6d8,
      stroke: { color: 0x121318, width: 3 },
    };
  }

  private makeLabel(x: number, y: number, awayX: number, awayY: number): Label {
    const name = new Text({ text: '', style: { fontFamily: PIXEL_FONT, fontSize: 10, fill: 0xf0ebe0, stroke: { color: 0x1a1612, width: 3 } } });
    name.anchor.set(0, 0);
    const dot = new Graphics();
    const away = new Text({
      text: '자리 비움',
      style: { fontFamily: UI_FONT, fontSize: 10, fill: 0xf0ebe0, stroke: { color: 0x1a1612, width: 3 } },
    });
    away.anchor.set(0.5);
    away.alpha = 0.75;
    this.text.addChild(dot, name, away);
    return { name, dot, away, x, y, awayX, awayY };
  }

  /** 이름·상태 점 내용 갱신 (위치는 resize에서) */
  private refreshLabels(): void {
    for (const [id, l] of this.labels) {
      const a = this.input.agents[id];
      if (!a) continue;
      const text = truncate(a.name, NAME_MAX);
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
      l.away.visible = a.status === 'offline';
    }
    this.placeText();
  }

  private resize(): void {
    const app = this.app;
    const l = this.layout;
    if (!app || !l) return;
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    if (chooseColsStable(w, this.cols) !== this.cols) {
      this.rebuild(false); // 열 수가 바뀌면 다시 배치 (그 안에서 resize를 다시 부른다)
      return;
    }
    const resized = app.renderer.width !== w || app.renderer.height !== h;
    if (resized) app.renderer.resize(w, h);
    this.fit = fitScaleStable(w, h, l.width, l.height, this.fit.scale);
    this.maxScroll = Math.max(0, l.height * this.fit.scale - h);
    this.scrollY = Math.min(this.scrollY, this.maxScroll);
    this.room.scale.set(this.fit.scale);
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
      const p = this.toScreen(l.x, l.y);
      const total = 6 + 4 + l.name.width;
      const left = Math.round(p.x - total / 2);
      l.dot.position.set(left, Math.round(p.y + (l.name.height - 6) / 2));
      l.name.position.set(left + 10, Math.round(p.y));
      // 빈 의자 위 (모니터와 겹치지 않게 캐릭터 자리 가운데)
      const away = this.toScreen(l.awayX, l.awayY);
      l.away.position.set(Math.round(away.x), Math.round(away.y));
      // 배율이 작으면 이름표가 겹치므로 줄인다
      l.name.scale.set(s >= 2 ? 1 : 0.8);
    }
    for (const h of this.hotspots) {
      const p = this.toScreen(h.rect.x + h.rect.w / 2, h.rect.y + h.rect.h + 3);
      h.label.position.set(Math.round(p.x), Math.round(p.y));
    }
    if (this.emptyText && this.layout) {
      const f = this.layout.floor;
      const p = this.toScreen(f.x + f.w / 2, f.y + f.h / 2);
      this.emptyText.position.set(Math.round(p.x), Math.round(p.y));
    }
  }

  private tick(): void {
    const now = performance.now();
    const wall = Date.now();
    if (now - this.lastRecheck > 5000) {
      this.lastRecheck = now;
      this.rebuild(false);
    }
    for (const [id, v] of this.views) {
      const a = this.input.agents[id];
      if (!a) continue;
      let s = this.since.get(id);
      if (!s || s.status !== a.status) {
        // 상태가 시작된 시각 = 그 상태를 만든 이벤트 시각. 새로고침 직후 오래된 done이 다시 반짝이지 않게.
        s = { status: a.status, at: Math.min(wall, a.statusSince ?? a.lastTs) };
        this.since.set(id, s);
      }
      v.update(a, now, s.at - wall + now);
    }
    if (this.ledRect) {
      const frame = Math.floor(now / 500);
      if (this.leds.label !== String(frame)) {
        this.leds.label = String(frame);
        drawRackLeds(this.leds, this.ledRect, frame);
      }
    }
  }
}
