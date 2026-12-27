import { useEffect, useRef } from 'react';
import type { AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { mainAgentIds } from '../offices.ts';
import { cssColor, STATUS_LABELS } from '../office/palette.ts';
import { ICON_GRID, starIconPixels } from '../office/starIcon.ts';

type IconAgent = Pick<AgentState, 'id' | 'source' | 'name' | 'status'>;

/**
 * 에이전트 별 아이콘 (오피스 별 요정과 같은 공급자 모양·시드·상태 색, 메인은 토성 고리).
 * 15칸 격자를 기기 픽셀 기준 정수 배율로 그려 흐려지지 않는다.
 * master를 안 주면 스토어에서 오피스의 메인인지 알아낸다.
 */
export function StarIcon({ agent, size = 16, master }: { agent: IconAgent; size?: number; master?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const isMain = useStore((s) => master ?? mainAgentIds(s.agents, s.mainPinned).has(agent.id));
  const dpr = typeof window === 'undefined' ? 1 : Math.max(1, Math.round(window.devicePixelRatio || 1));
  const px = size * dpr;
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, px, px);
    const cell = Math.max(1, Math.floor(px / ICON_GRID));
    const off = Math.floor((px - cell * ICON_GRID) / 2);
    for (const p of starIconPixels(agent.source, agent.id, agent.status, isMain)) {
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = cssColor(p.color);
      ctx.fillRect(off + p.x * cell, off + p.y * cell, cell, cell);
    }
    ctx.globalAlpha = 1;
  }, [agent.id, agent.source, agent.status, isMain, px]);
  const label = `${agent.name} · ${STATUS_LABELS[agent.status]}`;
  return <canvas ref={ref} className="star-icon" width={px} height={px} style={{ width: size, height: size }} title={label} aria-label={label} role="img" />;
}
