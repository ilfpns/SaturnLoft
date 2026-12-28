import { Container, Graphics, Rectangle, type Sprite } from 'pixi.js';
import type { AgentKind } from '@oma/shared';
import { glowLevel, type ScreenState } from './anim.ts';
import { OFFICE, STATUS_COLORS } from './palette.ts';
import { DESK_GEOM, type DeskSlot } from './station.ts';
import { CODE_LINES, drawDesk, drawScreen, drawScreenOverlay, drawScreensOff } from './sprites.ts';
import { glowSprite } from './space.ts';

/** 모니터 빛 최대 세기 */
const GLOW_K = 0.2;

/** 빛 색: 상태 색, 쉬는 화면은 화면보호기의 푸른빛 */
function glowColor(status: AgentKind | 'off'): number {
  if (status === 'off' || status === 'offline') return OFFICE.screenOff;
  if (status === 'idle') return 0x56607a;
  return STATUS_COLORS[status];
}

/** 편집 중인 줄·커서를 보여 주는 화면 (일하는 상태 + 대기·오류의 코드 화면) */
function editing(screen: AgentKind | 'off'): boolean {
  return screen === 'thinking' || screen === 'tool' || screen === 'writing';
}

/**
 * 금속 벤치 한 자리: 벤치·모니터 1대(왼쪽)·키보드(front, 별 앞)와 모니터 빛(back, 별 뒤).
 * 빈 자리(agentId 없음 또는 자리 비움)는 화면을 끄고 노란 메모지를 붙인다.
 * 화면 바탕은 상태가 바뀔 때만, 편집 줄·커서는 바뀔 때만 다시 그린다.
 */
export class DeskView {
  readonly back = new Container();
  readonly front = new Container();
  private readonly glow: Sprite;
  private readonly screen = new Graphics();
  private readonly overlay = new Graphics();
  private readonly select = new Graphics();
  private shown = '';
  private overlayKey = '';

  constructor(
    readonly slot: DeskSlot,
    readonly agentId: string | null,
    onSelect: (id: string) => void,
    /** 빈 자리 (에이전트 없음 또는 자리 비움) */
    readonly vacant = !agentId,
    /** 화면 코드 모양 시드 */
    private readonly seed = slot.index * 31 + 7,
    /** pointer over / out of this desk (office tooltip: kind + tool name, brief-15 §3-2) */
    onHover?: (id: string | null) => void,
  ) {
    const m = DESK_GEOM.monitor;
    this.glow = glowSprite(m.x + m.w / 2, m.y + m.h / 2 + 4, 34, 0xffffff, 0);
    this.glow.visible = false;
    this.back.addChild(this.glow);
    const desk = new Graphics();
    drawDesk(desk, slot, vacant);
    const h = DESK_GEOM.hit;
    this.select.rect(h.x, h.y, h.w, h.h).fill({ color: 0xffffff, alpha: 0.1 });
    this.select.visible = false;
    this.select.eventMode = 'none';
    this.front.addChild(desk, this.screen, this.overlay, this.select);
    if (vacant) drawScreensOff(this.screen);
    for (const c of [this.back, this.front]) c.position.set(slot.x, slot.y);
    if (agentId) {
      this.front.eventMode = 'static';
      this.front.cursor = 'pointer';
      this.front.hitArea = new Rectangle(h.x, h.y, h.w, h.h);
      this.front.on('pointertap', () => onSelect(agentId));
      if (onHover) {
        this.front.on('pointerover', () => onHover(agentId));
        this.front.on('pointerout', () => onHover(null));
      }
    }
  }

  setSelected(on: boolean): void {
    this.select.visible = on;
  }

  /** 모니터 화면. tSec = 편집 줄(0.6줄/s)·커서 깜빡임(약 1.1Hz) 시계, reduced면 멈춘다 */
  update(s: ScreenState, tSec: number, reduced: boolean): void {
    if (this.vacant) return;
    const key = `${s.screen}|${s.frame}`;
    if (key !== this.shown) {
      const kindChanged = this.shown.split('|')[0] !== s.screen;
      this.shown = key;
      drawScreen(this.screen, s.screen, s.frame, this.seed);
      if (kindChanged) {
        this.glow.tint = glowColor(s.screen);
        this.glow.alpha = glowLevel(s.screen) * GLOW_K;
        this.glow.visible = this.glow.alpha > 0;
      }
      if (s.screen === 'waiting-user') this.glow.alpha = (s.frame % 2 === 0 ? 0.9 : 0.45) * GLOW_K;
    }
    const t = reduced ? 0 : tSec;
    const line = editing(s.screen) ? Math.floor(t * 0.6 + this.seed) % CODE_LINES : -1;
    const cursor = line >= 0 && (reduced || Math.floor(t * 1.1) % 2 === 0);
    const ok = `${line}|${cursor ? 1 : 0}`;
    if (ok === this.overlayKey) return;
    this.overlayKey = ok;
    if (line < 0) this.overlay.clear();
    else drawScreenOverlay(this.overlay, line, cursor, this.seed);
  }

  destroy(): void {
    this.back.destroy({ children: true });
    this.front.destroy({ children: true });
  }
}
