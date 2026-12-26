import { useEffect, useRef } from 'react';
import type { AgentState } from '@oma/shared';
import { cssColor, lookFor, OFFICE } from '../office/palette.ts';

/** 에이전트 얼굴 8×8 픽셀 아바타 (오피스 캐릭터와 같은 머리·피부·옷 색) */
export function AgentAvatar({ agent, size = 16 }: { agent: Pick<AgentState, 'id' | 'source' | 'name'>; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    const look = lookFor(agent.id, agent.source);
    const px = (x: number, y: number, w: number, h: number, c: number) => {
      ctx.fillStyle = cssColor(c);
      ctx.fillRect(x, y, w, h);
    };
    ctx.clearRect(0, 0, 8, 8);
    px(1, 0, 6, 2, look.hair);
    px(1, 2, 1, 2, look.hair);
    px(6, 2, 1, 2, look.hair);
    px(2, 2, 4, 4, look.skin);
    px(2, 2, 4, 1, look.hair);
    px(3, 3, 1, 1, OFFICE.eye);
    px(5, 3, 1, 1, OFFICE.eye);
    px(1, 6, 6, 2, look.shirt);
  }, [agent.id, agent.source]);
  return <canvas ref={ref} className="agent-avatar" width={8} height={8} style={{ width: size, height: size }} title={agent.name} aria-label={agent.name} role="img" />;
}
