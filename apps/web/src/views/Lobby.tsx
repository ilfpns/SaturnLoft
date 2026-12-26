import { useEffect, useMemo, useRef } from 'react';
import type { AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { buildOffices, type OfficeSummary } from '../offices.ts';
import { lookFor, OFFICE, STATUS_COLORS, cssColor } from '../office/palette.ts';
import { useNow } from '../hooks.ts';

const MINI_W = 88;
const MINI_H = 52;
const MINI_SCALE = 3;

function rect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, c: number) {
  ctx.fillStyle = cssColor(c);
  ctx.fillRect(x, y, w, h);
}

/** 오피스 미니어처: 벽·창문·바닥, 책상마다 상태색 모니터와 머리, 메인은 앞쪽 큰 책상 + 왕관 */
function drawMini(canvas: HTMLCanvasElement, office: OfficeSummary, agents: Record<string, AgentState>) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;
  rect(ctx, 0, 0, MINI_W, MINI_H, OFFICE.floorA);
  for (let y = 10; y < MINI_H; y += 4) for (let x = (y / 4) % 2 ? 0 : 4; x < MINI_W; x += 8) rect(ctx, x, y, 4, 4, OFFICE.floorB);
  rect(ctx, 0, 0, MINI_W, 10, OFFICE.wall);
  rect(ctx, 0, 9, MINI_W, 1, OFFICE.baseboard);
  for (const x of [6, 30, 62]) {
    rect(ctx, x, 2, 8, 5, OFFICE.windowFrame);
    rect(ctx, x + 1, 3, 6, 3, OFFICE.windowSky);
  }
  rect(ctx, 76, 2, 6, 8, OFFICE.door);

  const desk = (x: number, y: number, a: AgentState, wide = false) => {
    const w = wide ? 18 : 10;
    rect(ctx, x, y + 4, w, 3, OFFICE.desk);
    rect(ctx, x, y + 4, w, 1, OFFICE.deskTop);
    const look = lookFor(a.id, a.source);
    const offline = a.status === 'offline';
    // 모니터(상태색) + 사람 머리
    rect(ctx, x + 1, y + 1, 3, 3, offline ? OFFICE.screenOff : STATUS_COLORS[a.status]);
    if (wide) rect(ctx, x + w - 4, y + 1, 3, 3, offline ? OFFICE.screenOff : STATUS_COLORS[a.status]);
    if (!offline) {
      const hx = wide ? x + 7 : x + 5;
      rect(ctx, hx, y + 1, 3, 3, look.skin);
      rect(ctx, hx, y + 1, 3, 1, look.hair);
      rect(ctx, hx, y + 4, 3, 1, look.shirt);
      if (wide) {
        rect(ctx, hx, y - 1, 3, 1, 0xf2c14e); // 왕관
        rect(ctx, hx, y - 2, 1, 1, 0xf2c14e);
        rect(ctx, hx + 2, y - 2, 1, 1, 0xf2c14e);
      }
    }
  };
  const ids = office.agentIds.filter((id) => id !== office.mainId);
  if (office.mainId && agents[office.mainId]) desk(35, 12, agents[office.mainId]!, true);
  const top = office.mainId ? 22 : 13;
  ids.slice(0, 18).forEach((id, i) => {
    const a = agents[id];
    if (a) desk(4 + (i % 6) * 14, top + Math.floor(i / 6) * 10, a);
  });
  if (ids.length > 18) {
    ctx.fillStyle = '#fff6d8';
    ctx.font = '6px sans-serif';
    ctx.fillText(`+${ids.length - 18}`, MINI_W - 14, MINI_H - 2);
  }
}

function MiniOffice({ office, agents }: { office: OfficeSummary; agents: Record<string, AgentState> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) drawMini(ref.current, office, agents);
  }, [office, agents]);
  return <canvas ref={ref} className="mini" width={MINI_W} height={MINI_H} style={{ width: MINI_W * MINI_SCALE, height: MINI_H * MINI_SCALE }} />;
}

/** 메인 에이전트 얼굴 (작은 픽셀 아바타) */
function Avatar({ agent }: { agent: AgentState }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    const look = lookFor(agent.id, agent.source);
    ctx.clearRect(0, 0, 8, 8);
    rect(ctx, 2, 0, 1, 1, 0xf2c14e);
    rect(ctx, 4, 0, 1, 1, 0xf2c14e);
    rect(ctx, 2, 1, 4, 1, 0xf2c14e);
    rect(ctx, 1, 2, 6, 2, look.hair);
    rect(ctx, 2, 3, 4, 3, look.skin);
    rect(ctx, 3, 4, 1, 1, OFFICE.eye);
    rect(ctx, 5, 4, 1, 1, OFFICE.eye);
    rect(ctx, 1, 6, 6, 2, look.shirt);
  }, [agent.id, agent.source]);
  return <canvas ref={ref} className="avatar" width={8} height={8} />;
}

/** 로비: 건물 안의 오피스(작업)들을 방 카드로 보여 주고, 누르면 그 오피스로 들어간다 */
export function Lobby() {
  const agents = useStore((s) => s.agents);
  const pinned = useStore((s) => s.mainPinned);
  const current = useStore((s) => s.officeId);
  const enterOffice = useStore((s) => s.enterOffice);
  const now = useNow(5000);
  const offices = useMemo(() => buildOffices(agents, now, pinned), [agents, now, pinned]);

  return (
    <section className="view view-scroll lobby">
      <div className="backbar">
        <h1 className="view-title">로비 · 오피스 {offices.length}곳</h1>
        <div className="backbar-extra muted small">작업(git 저장소)마다 오피스가 하나 · [ ] 로 이전/다음 오피스</div>
      </div>
      <div className="office-cards">
        {offices.map((o) => {
          const main = o.mainId ? agents[o.mainId] : undefined;
          return (
            <button key={o.id} className={`office-card ${o.id === current ? 'current' : ''} ${o.waiting + o.errors > 0 ? 'attention' : ''}`} onClick={() => enterOffice(o.id)} title={o.path || o.name}>
              <MiniOffice office={o} agents={agents} />
              <div className="oc-head">
                <span className="oc-name">{o.name}</span>
                {o.waiting > 0 && <span className="pill warn">대기 {o.waiting}</span>}
                {o.errors > 0 && <span className="pill err">오류 {o.errors}</span>}
              </div>
              <div className="oc-meta">
                <span>
                  에이전트 <b>{o.total}</b> · 일하는 중 <b>{o.working}</b>
                </span>
                {main && (
                  <span className="oc-main">
                    <Avatar agent={main} />
                    {main.name}
                  </span>
                )}
              </div>
              {o.path && <div className="oc-path mono">{o.path}</div>}
            </button>
          );
        })}
        {offices.length === 0 && <p className="muted">아직 오피스가 없습니다 — 연결된 AI가 생기면 작업별로 방이 생깁니다.</p>}
      </div>
    </section>
  );
}
