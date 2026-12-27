import { useEffect, useMemo, useRef } from 'react';
import type { AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { buildOffices, type OfficeSummary } from '../offices.ts';
import { cssColor, hashString, lookFor, mixColor, OFFICE, shade, STATION, STATUS_COLORS } from '../office/palette.ts';
import { loungeColors } from '../office/station.ts';
import { isResting, starColor } from '../office/star.ts';
import { useNow } from '../hooks.ts';
import { CI_LABEL, repoSummary } from '../repo.ts';

const MINI_W = 128;
const MINI_H = 80;
const MINI_SCALE = 3;

function rect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, c: number, alpha = 1) {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = cssColor(c);
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
}

/** 미니어처 화면 색: 쉬는 화면은 어두운 푸른빛, 빈자리는 꺼짐 */
function screenColor(a: AgentState): number {
  if (a.status === 'offline') return STATION.screenOff;
  if (a.status === 'idle') return 0x56607a;
  return STATUS_COLORS[a.status];
}

/** 미니 별 요정: 중심 1px + 십자 빛 (메인은 토성 고리) */
function miniStar(ctx: CanvasRenderingContext2D, x: number, y: number, a: AgentState, master: boolean) {
  const c = starColor(a.status);
  rect(ctx, x - 1, y, 3, 1, c, 0.45);
  rect(ctx, x, y - 1, 1, 3, c, 0.45);
  rect(ctx, x, y, 1, 1, 0xffffff);
  if (master) {
    rect(ctx, x - 2, y + 1, 2, 1, 0xf5c542);
    rect(ctx, x + 1, y - 1, 2, 1, 0xb07d1e);
  }
  if (a.status === 'waiting-user' || a.status === 'error') rect(ctx, x + 2, y - 3, 1, 2, STATUS_COLORS[a.status]);
}

/** 오피스 미니어처: 오피스와 같은 정거장을 축소 — 우주, 헐, 통창, 작업 모듈 · 라운지 · 커피 바. 러그·소파 색은 오피스마다 시드 */
function drawMini(canvas: HTMLCanvasElement, office: OfficeSummary, agents: Record<string, AgentState>) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, MINI_W, MINI_H);
  // 우주
  for (let k = 0; k < 4; k++) rect(ctx, 0, k * 20, MINI_W, 20, mixColor(STATION.spaceTop, STATION.spaceLow, k / 3));
  for (let i = 0; i < 40; i++) {
    const h = hashString(`${office.id}:${i}`);
    rect(ctx, h % MINI_W, (h >>> 8) % MINI_H, 1, 1, i % 4 ? STATION.starDim : STATION.star, i % 4 ? 0.6 : 1);
  }
  // 헐 + 안쪽 (위 하이라이트)
  const X = 4;
  const Y = 6;
  const W = MINI_W - 8;
  const H = MINI_H - 12;
  rect(ctx, X, Y, W, H, STATION.hull);
  rect(ctx, X + 1, Y, W - 2, 1, STATION.hullLight);
  const ix = X + 2;
  const iy = Y + 2;
  const iw = W - 4;
  const ih = H - 4;
  const wallH = 16;
  const floorY = iy + wallH;
  rect(ctx, ix, iy, iw, wallH, STATION.wall);
  rect(ctx, ix, iy, iw, 2, STATION.ceiling);
  rect(ctx, ix, floorY, iw, ih - wallH, STATION.tileA);
  for (let y = floorY; y < iy + ih; y += 4) rect(ctx, ix, y, iw, 1, STATION.grout, 0.7);
  // 모듈: 입구 · 작업 · 라운지 · 커피 바
  const entryW = 7;
  const loungeW = 26;
  const barW = 18;
  const workX = ix + entryW;
  const workW = iw - entryW - loungeW - barW;
  const loungeX = workX + workW;
  const barX = loungeX + loungeW;
  // 에어록 + 통신 패널
  rect(ctx, ix + 1, floorY - 9, 5, 9, STATION.airlock);
  rect(ctx, ix + 3, floorY - 7, 1, 1, STATION.airlockGlass);
  rect(ctx, ix + 2, iy + 3, 3, 3, STATION.comms);
  // 통창 (offline은 창밖 희미한 별)
  rect(ctx, workX + 2, iy + 3, workW - 4, 9, STATION.frame);
  rect(ctx, workX + 3, iy + 4, workW - 6, 7, STATION.spaceTop);
  rect(ctx, workX + 3, iy + 12, workW - 6, 1, STATION.led);
  // 화이트보드·소형 화면 (라운지 벽), 네온·카운터·랙 (커피 바)
  rect(ctx, loungeX + 2, iy + 4, 9, 6, STATION.whiteboard);
  rect(ctx, loungeX + 14, iy + 4, 9, 6, STATION.screenBezel);
  rect(ctx, loungeX + 15, iy + 5, 7, 3, STATION.screenText, 0.5);
  rect(ctx, barX + 5, iy + 4, 4, 4, STATION.neon, 0.9);
  rect(ctx, barX + 6, iy + 5, 2, 2, STATION.wall);
  rect(ctx, barX + 1, floorY - 4, 11, 4, STATION.barCabinet);
  rect(ctx, barX + 1, floorY - 4, 11, 1, STATION.barTop);
  rect(ctx, barX + 13, floorY - 10, 3, 11, STATION.rack);
  for (let i = 0; i < 3; i++) rect(ctx, barX + 14, floorY - 8 + i * 3, 1, 1, i < office.working ? STATION.rackLed : STATION.rackLedOff);
  // 라운지: 러그 + 소파 (시드 색)
  const colors = loungeColors(hashString(office.id || 'office'));
  rect(ctx, loungeX + 2, floorY + 10, 22, 7, shade(colors.rug, 0.87));
  rect(ctx, loungeX + 3, floorY + 11, 20, 5, colors.rug);
  rect(ctx, loungeX + 3, floorY + 5, 20, 5, colors.sofa);
  rect(ctx, loungeX + 3, floorY + 5, 20, 1, shade(colors.sofa, 1.3));

  // 책상: 메인 먼저, 쉬는 에이전트는 소파로 (세 자리), offline은 창밖
  const ids = [...(office.mainId ? [office.mainId] : []), ...office.agentIds.filter((id) => id !== office.mainId)].filter((id) => agents[id]);
  const cols = Math.max(3, Math.min(6, Math.ceil(ids.length / 2)));
  const cellW = Math.floor((workW - 4) / cols);
  const rowH = 11;
  const rows = Math.max(2, Math.floor((iy + ih - floorY - 4) / rowH));
  const max = cols * rows;
  let sofa = 0;
  let outside = 0;
  for (let i = 0; i < Math.min(max, Math.max(ids.length, cols * 2)); i++) {
    const a = ids[i] ? agents[ids[i]!] : undefined;
    const dx = workX + 2 + (i % cols) * cellW + Math.floor((cellW - 8) / 2);
    const dy = floorY + 6 + Math.floor(i / cols) * rowH;
    const vacant = !a || a.status === 'offline';
    rect(ctx, dx, dy - 2, 3, 2, vacant ? STATION.screenOff : screenColor(a));
    rect(ctx, dx + 5, dy - 2, 3, 2, vacant ? STATION.screenOff : screenColor(a));
    rect(ctx, dx, dy, 8, 2, STATION.deskTop);
    rect(ctx, dx, dy + 2, 8, 1, STATION.deskFront);
    if (vacant) rect(ctx, dx + 3, dy - 1, 2, 1, STATION.note);
    if (!a) continue;
    const master = a.id === office.mainId;
    if (a.status === 'offline') {
      if (outside < 8) rect(ctx, workX + 5 + outside * 5, iy + 6 + (outside % 2) * 2, 1, 1, STATION.starDim, 0.6);
      outside++;
    } else if (isResting(a.status) && sofa < 3) {
      miniStar(ctx, loungeX + 7 + sofa * 6, floorY + 6, a, master);
      sofa++;
    } else miniStar(ctx, dx + 4, dy - 4, a, master);
  }
  if (ids.length > max) {
    rect(ctx, MINI_W - 18, MINI_H - 8, 17, 7, STATION.outline, 0.8);
    ctx.fillStyle = '#fff6d8';
    ctx.font = '6px sans-serif';
    ctx.fillText(`+${ids.length - max}`, MINI_W - 16, MINI_H - 2);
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
    rect(ctx, 2, 0, 1, 1, OFFICE.crown);
    rect(ctx, 5, 0, 1, 1, OFFICE.crown);
    rect(ctx, 2, 1, 4, 1, OFFICE.crown);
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
  const repos = useStore((s) => s.repos);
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
          const git = repoSummary(repos[o.id]);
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
              {git && (
                <div className="oc-repo">
                  <span className="mono-sm oc-branch" title="현재 브랜치">
                    ⎇ {git.branch}
                  </span>
                  <span className={git.changes ? 'warn-text' : 'muted'}>변경 {git.changes}</span>
                  {git.ci !== 'none' && (
                    <span className="oc-ci" title={CI_LABEL[git.ci]}>
                      <span className={`ci-dot ci-${git.ci}`} aria-hidden />
                      {CI_LABEL[git.ci]}
                    </span>
                  )}
                </div>
              )}
              {o.path && <div className="oc-path mono">{o.path}</div>}
            </button>
          );
        })}
        {offices.length === 0 && <p className="muted">아직 오피스가 없습니다 — 연결된 AI가 생기면 작업별로 방이 생깁니다.</p>}
      </div>
    </section>
  );
}
