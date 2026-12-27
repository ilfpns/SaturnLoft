import { Container, Graphics, Rectangle, type Sprite } from 'pixi.js';
import type { AgentKind } from '@oma/shared';
import { glowLevel, type ScreenState } from './anim.ts';
import { OFFICE, STATUS_COLORS } from './palette.ts';
import { DESK_GEOM, type DeskSlot } from './station.ts';
import { drawChair, drawDesk, drawScreen, drawScreensOff, type DeskProp } from './sprites.ts';
import { glowSprite } from './space.ts';

/** 모니터 빛 최대 세기 */
const GLOW_K = 0.22;

/** 빛 색: 상태 색, 쉬는 화면은 화면보호기의 푸른빛 */
function glowColor(status: AgentKind | 'off'): number {
  if (status === 'off' || status === 'offline') return OFFICE.screenOff;
  if (status === 'idle') return 0x56607a;
  return STATUS_COLORS[status];
}

/**
 * 책상 한 칸: 의자 등받이(back, 별 뒤)와 책상·듀얼 모니터(front, 별 앞).
 * 빈 책상(agentId 없음)은 모니터를 끄고 노란 메모지를 붙인다. 화면은 바뀔 때만 다시 그린다.
 */
export class DeskView {
  readonly back = new Container();
  readonly front = new Container();
  private readonly glow: Sprite;
  private readonly screen = new Graphics();
  private readonly select = new Graphics();
  private shown = '';

  constructor(
    readonly slot: DeskSlot,
    readonly agentId: string | null,
    prop: DeskProp,
    onSelect: (id: string) => void,
    /** 빈 책상 (에이전트 없음 또는 자리 비움) */
    readonly vacant = !agentId,
  ) {
    this.glow = glowSprite(DESK_GEOM.core.x + 1, DESK_GEOM.core.y + 3, 40, 0xffffff, 0);
    this.glow.visible = false;
    const chair = new Graphics();
    drawChair(chair);
    this.back.addChild(this.glow, chair);
    const desk = new Graphics();
    drawDesk(desk, prop, vacant);
    const h = DESK_GEOM.hit;
    this.select.rect(h.x, h.y, h.w, h.h).fill({ color: 0xffffff, alpha: 0.1 });
    this.select.visible = false;
    this.select.eventMode = 'none';
    this.front.addChild(desk, this.screen, this.select);
    if (vacant) drawScreensOff(this.screen);
    for (const c of [this.back, this.front]) c.position.set(slot.x, slot.y);
    if (agentId) {
      this.front.eventMode = 'static';
      this.front.cursor = 'pointer';
      this.front.hitArea = new Rectangle(h.x, h.y, h.w, h.h);
      this.front.on('pointertap', () => onSelect(agentId));
    }
  }

  setSelected(on: boolean): void {
    this.select.visible = on;
  }

  /** 모니터 화면 (기존 무늬 유지). 두 번째 모니터는 한 박자 어긋나게 */
  update(s: ScreenState): void {
    if (this.vacant) return;
    const key = `${s.screen}|${s.frame}`;
    if (key === this.shown) return;
    const kindChanged = this.shown.split('|')[0] !== s.screen;
    this.shown = key;
    DESK_GEOM.screens.forEach((scr, i) => drawScreen(this.screen, s.screen, s.frame + i, scr, i === 0));
    if (kindChanged) {
      this.glow.tint = glowColor(s.screen);
      this.glow.alpha = glowLevel(s.screen) * GLOW_K;
      this.glow.visible = this.glow.alpha > 0;
    }
    if (s.screen === 'waiting-user') this.glow.alpha = (s.frame % 2 === 0 ? 0.9 : 0.45) * GLOW_K;
  }

  destroy(): void {
    this.back.destroy({ children: true });
    this.front.destroy({ children: true });
  }
}
