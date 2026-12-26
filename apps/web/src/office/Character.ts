import { Container, Graphics, Rectangle } from 'pixi.js';
import type { AgentKind, AgentState } from '@oma/shared';
import { visualFor } from './anim.ts';
import { CELL_H } from './layout.ts';
import { hashString, lookFor, OFFICE, STATUS_COLORS, type Look } from './palette.ts';
import { FEET_Y, poseKey, seatedContext, smallContext, walkerContext } from './people.ts';
import {
  BOSS_DESK,
  DESK,
  drawBubble,
  drawChair,
  drawCrown,
  drawCrownGlow,
  drawDesk,
  drawGlow,
  drawMonitorFrame,
  drawRug,
  drawScreen,
  drawStool,
  type Bubble,
  type DeskGeom,
} from './sprites.ts';
import type { TripState } from './walk.ts';

interface Shown {
  pose: string;
  bubble: string;
  screen: string;
  glow: string;
  crown: string;
  walker: string;
}

/** 모니터 빛 세기 (0~1): 일하는 자리는 밝게, 쉬는 자리는 어둡게, 빈자리는 꺼짐 */
export function glowLevel(status: AgentKind | 'off'): number {
  switch (status) {
    case 'tool':
    case 'writing':
      return 1;
    case 'waiting-user':
      return 0.9;
    case 'thinking':
    case 'done':
      return 0.8;
    case 'error':
      return 0.75;
    case 'online':
      return 0.4;
    case 'idle':
      return 0.22;
    default:
      return 0;
  }
}

/** 빛 색: 상태 색, 쉬는 화면은 화면보호기의 푸른빛 */
function glowColor(status: AgentKind | 'off'): number {
  if (status === 'off' || status === 'offline') return OFFICE.screenOff;
  if (status === 'idle') return 0x56607a;
  return STATUS_COLORS[status];
}

export interface DeskUpdate {
  reduced: boolean;
  /** 라운지에 다녀오는 중이면 그 모습 (방 좌표) */
  trip: TripState | null;
}

/** 책상 하나 + 그 자리의 에이전트. 그림은 바뀐 부분만 다시 그린다 (사람은 캐시된 context를 바꿔 끼운다). */
export class DeskView {
  readonly root = new Container();
  /** 걷는 모습 — 장면이 책상들 위 레이어에 붙인다 (방 좌표) */
  readonly walker = new Graphics();
  private readonly select = new Graphics();
  private readonly glow = new Graphics();
  private readonly chair = new Graphics();
  private readonly person = new Graphics();
  private readonly screen = new Graphics();
  private readonly bubble = new Graphics();
  /** 메인 에이전트만 */
  private readonly crown = new Graphics();
  private readonly crownGlow = new Graphics();
  private readonly look: Look;
  private readonly phase: number;
  private readonly geom: DeskGeom;
  private shown: Shown = { pose: '', bubble: '', screen: '', glow: '', crown: '', walker: '' };

  constructor(
    readonly agentId: string,
    agent: AgentState,
    onSelect: (id: string) => void,
    readonly boss = false,
  ) {
    this.look = lookFor(agentId, agent.source);
    this.phase = hashString(agentId) % 5000;
    const g = (this.geom = boss ? BOSS_DESK : DESK);

    const rug = new Graphics();
    drawRug(rug, g.rug, boss ? OFFICE.rugs[1] : OFFICE.rugs[this.look.rug]!);
    this.select.rect(1, 2, g.hitW - 2, CELL_H - 4).fill({ color: OFFICE.white, alpha: 0.12 });
    this.select.visible = false;
    drawGlow(this.glow, g);
    this.glow.blendMode = 'add';
    this.crownGlow.blendMode = 'add';
    drawChair(this.chair, g);
    const desk = new Graphics();
    drawDesk(desk, g);
    const frame = new Graphics();
    for (const m of g.monitors) drawMonitorFrame(frame, m);
    this.root.addChild(rug, this.select, this.glow, this.chair, this.person, desk, frame, this.screen, this.crownGlow, this.crown, this.bubble);
    this.walker.visible = false;
    this.walker.eventMode = 'none';

    this.root.eventMode = 'static';
    this.root.cursor = 'pointer';
    this.root.hitArea = new Rectangle(0, 0, g.hitW, CELL_H);
    this.root.on('pointertap', () => onSelect(agentId));
  }

  setSelected(on: boolean): void {
    this.select.visible = on;
  }

  update(agent: AgentState, now: number, since: number, u: DeskUpdate = { reduced: false, trip: null }): void {
    const v = visualFor(agent.status, now, since, this.phase, u.reduced);
    const g = this.geom;
    const away = !!u.trip && u.trip.phase !== 'over';
    const present = v.present && !away;

    const pk = present ? `${poseKey(v.pose)}|${v.rise}` : 'none';
    if (pk !== this.shown.pose) {
      this.shown.pose = pk;
      this.person.visible = present;
      if (present) this.person.context = seatedContext(this.look, v.pose);
      this.person.y = g.charY - v.rise;
      // 일어서면 의자가 뒤로 조금 밀린다
      this.chair.y = v.rise || away ? -2 : 0;
    }
    this.person.x = g.charX + v.shakeX;

    if (this.boss) {
      const frame = u.reduced ? 0 : Math.floor((now + this.phase) / 300);
      const ck = present ? `${v.rise}|${v.pose.bob}|${frame % 4}` : 'none';
      if (ck !== this.shown.crown) {
        this.shown.crown = ck;
        if (present) {
          const cx = g.charX + 2;
          const cy = g.charY - 5 - v.rise + v.pose.bob;
          drawCrown(this.crown, cx, cy, frame);
          drawCrownGlow(this.crownGlow, cx, cy);
        } else {
          this.crown.clear();
          this.crownGlow.clear();
        }
      }
      this.crown.x = v.shakeX;
      this.crownGlow.x = v.shakeX;
      // 후광은 천천히 숨쉬듯
      this.crownGlow.alpha = u.reduced ? 0.8 : 0.65 + 0.35 * Math.sin((now + this.phase) / 500);
    }

    const bubble: Bubble = present ? v.bubble : 'none';
    const bk = `${bubble}|${v.bubbleBob}|${v.rise}`;
    if (bk !== this.shown.bubble) {
      this.shown.bubble = bk;
      // 메인은 왕관이 있으니 말풍선을 옆으로
      drawBubble(this.bubble, bubble, g.charX + (this.boss ? 15 : 11), g.charY - 11 - v.rise - v.bubbleBob);
    }

    const screenKind = away ? 'idle' : v.screen;
    const sk = `${screenKind}|${v.screenFrame}`;
    if (sk !== this.shown.screen) {
      this.shown.screen = sk;
      // 두 번째 모니터는 한 박자 어긋나게
      g.screens.forEach((scr, i) => drawScreen(this.screen, screenKind, v.screenFrame + i, scr, i === 0));
    }

    if (screenKind !== this.shown.glow) {
      this.shown.glow = screenKind;
      this.glow.tint = glowColor(screenKind);
      this.glow.alpha = glowLevel(screenKind);
      this.glow.visible = this.glow.alpha > 0;
    }
    // 사용자 대기는 모니터와 같이 깜빡인다
    if (screenKind === 'waiting-user') this.glow.alpha = v.screenFrame % 2 === 0 ? 0.9 : 0.45;

    const t = u.trip;
    const wk = t && away ? `${t.frame}|${t.dir}|${t.carrying ? 1 : 0}` : 'none';
    if (wk !== this.shown.walker) {
      this.shown.walker = wk;
      this.walker.visible = !!t && away;
      if (t && away) this.walker.context = walkerContext(this.look, t.frame, t.dir === 'up', t.carrying);
    }
    if (t && away) this.walker.position.set(t.pos.x - 8, t.pos.y - FEET_Y);
  }

  destroy(): void {
    this.walker.destroy();
    this.root.destroy({ children: true });
  }
}

/** 부모 책상 옆 보조 의자의 작은 서브에이전트 */
export class SubView {
  readonly root = new Container();
  private readonly select = new Graphics();
  private readonly person = new Graphics();
  private readonly bubble = new Graphics();
  private readonly look: Look;
  private readonly phase: number;
  private shown = { pose: '', bubble: '' };

  constructor(
    readonly agentId: string,
    agent: AgentState,
    onSelect: (id: string) => void,
  ) {
    this.look = lookFor(agentId, agent.source);
    this.phase = hashString(agentId) % 5000;
    this.select.rect(-2, -10, 14, 28).fill({ color: OFFICE.white, alpha: 0.15 });
    this.select.visible = false;
    const stool = new Graphics();
    drawStool(stool, 0, 12);
    this.root.addChild(this.select, stool, this.person, this.bubble);
    this.root.eventMode = 'static';
    this.root.cursor = 'pointer';
    this.root.hitArea = new Rectangle(-1, -10, 12, 30);
    this.root.on('pointertap', () => onSelect(agentId));
  }

  setSelected(on: boolean): void {
    this.select.visible = on;
  }

  update(agent: AgentState, now: number, since: number, u: DeskUpdate = { reduced: false, trip: null }): void {
    const v = visualFor(agent.status, now, since, this.phase, u.reduced);
    const pk = v.present ? `${poseKey(v.pose)}|${v.rise}` : 'none';
    if (pk !== this.shown.pose) {
      this.shown.pose = pk;
      this.person.visible = v.present;
      if (v.present) this.person.context = smallContext(this.look, v.pose);
      this.person.y = -Math.min(v.rise, 2);
    }
    this.person.x = v.shakeX;
    // 작은 자리에선 말풍선을 눈에 띄는 것만
    const bubble: Bubble = v.bubble === 'question' || v.bubble === 'bang' || v.bubble.startsWith('check') ? v.bubble : 'none';
    const bk = `${bubble}|${v.bubbleBob}`;
    if (bk !== this.shown.bubble) {
      this.shown.bubble = bk;
      drawBubble(this.bubble, bubble, -1, -13 - v.bubbleBob);
    }
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }
}
