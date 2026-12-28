import { useEffect, useMemo, useRef } from 'react';
import type { AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { mainAgentIds } from '../offices.ts';
import { cssColor, STATUS_LABELS } from '../office/palette.ts';
import { ICON_GRID, starIconPixels } from '../office/starIcon.ts';

type IconAgent = Pick<AgentState, 'id' | 'source' | 'name' | 'status'>;

/** 잘라 그리기: 그림이 있는 칸만 남기고 칸 하나를 `cell` CSS px(정수)로, 전체가 `max` px를 넘으면 칸을 줄인다 */
export interface StarCrop {
  cell: number;
  max: number;
}

/** 그림이 있는 칸의 범위 (격자 칸) */
export function iconBounds(pixels: readonly { x: number; y: number }[]): { x0: number; y0: number; w: number; h: number } {
  if (pixels.length === 0) return { x0: 0, y0: 0, w: ICON_GRID, h: ICON_GRID };
  const xs = pixels.map((p) => p.x);
  const ys = pixels.map((p) => p.y);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  return { x0, y0, w: Math.max(...xs) - x0 + 1, h: Math.max(...ys) - y0 + 1 };
}

/** 잘라 그릴 때 칸 크기 (CSS px, 정수 ≥ 1) */
export function cropCell(span: number, crop: StarCrop): number {
  return Math.max(1, Math.min(crop.cell, Math.floor(crop.max / Math.max(1, span))));
}

/**
 * 에이전트 별 아이콘 (오피스 별 요정과 같은 공급자 모양·시드·상태 색, 메인은 토성 고리).
 * 15칸 격자를 기기 픽셀 기준 정수 배율로 그려 흐려지지 않는다.
 * master를 안 주면 스토어에서 오피스의 메인인지 알아낸다. crop을 주면 빈 칸을 잘라 크게 그린다 (블록 보기).
 */
export function StarIcon({ agent, size = 16, master, crop }: { agent: IconAgent; size?: number; master?: boolean; crop?: StarCrop }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const isMain = useStore((s) => master ?? mainAgentIds(s.agents, s.mainPinned).has(agent.id));
  const dpr = typeof window === 'undefined' ? 1 : Math.max(1, Math.round(window.devicePixelRatio || 1));
  const pixels = useMemo(() => starIconPixels(agent.source, agent.id, agent.status, isMain), [agent.source, agent.id, agent.status, isMain]);
  const box = crop ? iconBounds(pixels) : undefined;
  const cropPx = box && crop ? cropCell(Math.max(box.w, box.h), crop) : 0;
  const cssW = box ? box.w * cropPx : size;
  const cssH = box ? box.h * cropPx : size;
  const pw = cssW * dpr;
  const ph = cssH * dpr;
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, pw, ph);
    const cell = box ? cropPx * dpr : Math.max(1, Math.floor(pw / ICON_GRID));
    const ox = box ? -box.x0 * cell : Math.floor((pw - cell * ICON_GRID) / 2);
    const oy = box ? -box.y0 * cell : ox;
    for (const p of pixels) {
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = cssColor(p.color);
      ctx.fillRect(ox + p.x * cell, oy + p.y * cell, cell, cell);
    }
    ctx.globalAlpha = 1;
  }, [pixels, pw, ph, dpr, cropPx, box?.x0, box?.y0]);
  const label = `${agent.name} · ${STATUS_LABELS[agent.status]}`;
  return <canvas ref={ref} className={crop ? 'star-icon cropped' : 'star-icon'} width={pw} height={ph} style={{ width: cssW, height: cssH }} title={label} aria-label={label} role="img" />;
}
