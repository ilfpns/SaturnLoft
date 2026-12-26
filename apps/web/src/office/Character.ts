import { Container, Graphics, Rectangle } from 'pixi.js';
import type { AgentState } from '@oma/shared';
import { visualFor } from './anim.ts';
import { CELL_H } from './layout.ts';
import type { DeskGeom } from './sprites.ts';
import { hashString, lookFor, OFFICE, type Look } from './palette.ts';
import {
  BOSS_DESK,
  DESK,
  drawBubble,
  drawCrown,
  drawChair,
  drawCharacter,
  drawDesk,
  drawMonitorFrame,
  drawScreen,
  drawSmallCharacter,
  drawStool,
  poseKey,
  type Bubble,
} from './sprites.ts';

interface Shown {
  pose: string;
  bubble: string;
  screen: string;
}

/** 책상 하나 + 그 자리의 에이전트. 그림은 바뀐 부분만 다시 그린다. */
export class DeskView {
  readonly root = new Container();
  private readonly select = new Graphics();
  private readonly chair = new Graphics();
  private readonly person = new Graphics();
  private readonly screen = new Graphics();
  private readonly bubble = new Graphics();
  /** 메인 에이전트만 */
  private readonly crown = new Graphics();
  private readonly look: Look;
  private readonly phase: number;
  private readonly geom: DeskGeom;
  private shown: Shown = { pose: '', bubble: '', screen: '' };

  constructor(
    readonly agentId: string,
    agent: AgentState,
    onSelect: (id: string) => void,
    readonly boss = false,
  ) {
    this.look = lookFor(agentId, agent.source);
    this.phase = hashString(agentId) % 5000;
    const g = (this.geom = boss ? BOSS_DESK : DESK);

    this.select.rect(1, 6, g.hitW - 2, CELL_H - 6).fill({ color: OFFICE.white, alpha: 0.12 });
    this.select.visible = false;
    drawChair(this.chair, g.charX, g.charY);
    const desk = new Graphics();
    drawDesk(desk, g);
    const frame = new Graphics();
    for (const m of g.monitors) drawMonitorFrame(frame, m);
    this.root.addChild(this.select, this.chair, this.person, desk, frame, this.screen, this.crown, this.bubble);

    this.root.eventMode = 'static';
    this.root.cursor = 'pointer';
    this.root.hitArea = new Rectangle(0, 0, g.hitW, CELL_H);
    this.root.on('pointertap', () => onSelect(agentId));
  }

  setSelected(on: boolean): void {
    this.select.visible = on;
  }

  update(agent: AgentState, now: number, since: number): void {
    const v = visualFor(agent.status, now, since, this.phase);

    const g = this.geom;
    const pk = v.present ? `${poseKey(v.pose)}|${v.rise}` : 'none';
    if (pk !== this.shown.pose) {
      this.shown.pose = pk;
      if (v.present) drawCharacter(this.person, this.look, v.pose);
      else this.person.clear();
      this.person.y = g.charY - v.rise;
      // 일어서면 의자가 뒤로 조금 밀린다
      this.chair.y = v.rise ? -2 : 0;
      // 왕관은 머리 위 (모자·뾰족 머리보다 한 칸 위)
      if (this.boss && v.present) drawCrown(this.crown, g.charX + 4, g.charY - v.rise - 5 + v.pose.bob);
      else this.crown.clear();
    }
    this.person.x = g.charX + v.shakeX;
    this.crown.x = v.shakeX;

    const bk = `${v.bubble}|${v.bubbleBob}`;
    if (bk !== this.shown.bubble) {
      this.shown.bubble = bk;
      // 메인은 왕관이 있으니 말풍선을 옆으로
      drawBubble(this.bubble, v.bubble, g.charX + (this.boss ? 13 : 10), g.charY - 11 - v.rise - v.bubbleBob);
    }

    const sk = `${v.screen}|${v.screenFrame}`;
    if (sk !== this.shown.screen) {
      this.shown.screen = sk;
      // 두 번째 모니터는 한 박자 어긋나게
      g.screens.forEach((scr, i) => drawScreen(this.screen, v.screen, v.screenFrame + i, scr, i === 0));
    }
  }

  destroy(): void {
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
    this.select.rect(-1, -9, 12, 26).fill({ color: OFFICE.white, alpha: 0.15 });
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

  update(agent: AgentState, now: number, since: number): void {
    const v = visualFor(agent.status, now, since, this.phase);
    const pk = v.present ? `${poseKey(v.pose)}|${v.rise}` : 'none';
    if (pk !== this.shown.pose) {
      this.shown.pose = pk;
      if (v.present) drawSmallCharacter(this.person, this.look, v.pose);
      else this.person.clear();
      this.person.y = -Math.min(v.rise, 2);
    }
    this.person.x = v.shakeX;
    // 작은 자리에선 말풍선을 눈에 띄는 것만
    const bubble: Bubble = v.bubble === 'question' || v.bubble === 'bang' || v.bubble.startsWith('check') ? v.bubble : 'none';
    const bk = `${bubble}|${v.bubbleBob}`;
    if (bk !== this.shown.bubble) {
      this.shown.bubble = bk;
      drawBubble(this.bubble, bubble, -1, -12 - v.bubbleBob);
    }
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }
}
