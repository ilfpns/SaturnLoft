import { useEffect, useMemo, useRef } from 'react';
import { KindTile, kindName } from '../components/Kind.tsx';
import { kindsOf } from '../connectors.ts';
import type { AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { buildOffices, projectStatusLine, type OfficeSummary } from '../offices.ts';
import { cssColor, hashString, mixColor, STATION, STATUS_COLORS } from '../office/palette.ts';
import { StatusPill } from '../components/ui.tsx';
import { isResting, starColor } from '../office/star.ts';
import { useNow, useStationEmpty } from '../hooks.ts';
import { EmptyState } from '../components/EmptyState.tsx';
import { t } from '../i18n/index.ts';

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

/**
 * 관제 모듈 축소판 (x, y, w, h = 휴식 구역 바닥 칸): 운영 보드(상태 막대 + 초록 그래프) · 모니터 2대 + 곡선 콘솔(상태등) ·
 * 어항(물 그라데이션 · 모래 · 수초 · 물고기) · 보라 조명 수경 선반. 색은 office/rest.ts와 같다.
 */
function drawMiniControl(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, office: OfficeSummary) {
  // 운영 보드: 테두리 · 어두운 유리 · 왼쪽 막대 3줄(일하는 중이면 길게) · 오른쪽 초록 선
  rect(ctx, x, y, w, 9, 0x2a2f3a);
  rect(ctx, x, y, w, 1, 0x56607a);
  rect(ctx, x + 1, y + 1, w - 2, 7, 0x0b1018);
  const bars = [STATUS_COLORS.tool, STATUS_COLORS.thinking, STATUS_COLORS.idle];
  bars.forEach((c, i) => rect(ctx, x + 3, y + 2 + i * 2, 3 + ((office.working + i) % 3) * 3, 1, mixColor(0x0b1018, c, 0.7)));
  const sx = x + Math.floor(w / 2) + 2;
  for (let i = 0; i < w - (sx - x) - 3; i++) rect(ctx, sx + i, y + 4 + Math.round(Math.sin(i * 0.9) * 1), 1, 1, 0x6fd08c);
  // 모니터 2대 + 곡선 콘솔 (가운데가 1px 높은 호) + 상태등
  const cy = y + 14;
  for (const m of [x + 3, x + w - 10]) {
    rect(ctx, m, cy - 4, 7, 3, 0x15171c);
    rect(ctx, m + 1, cy - 3, 4, 1, 0x5b6a90);
  }
  for (let i = 0; i < w; i++) {
    const lift = i > 3 && i < w - 4 ? 1 : 0;
    rect(ctx, x + i, cy - lift, 1, 1, 0xa0a8b8);
    rect(ctx, x + i, cy + 1 - lift, 1, 3 + lift, 0x3a4050);
  }
  const leds = [0x6fd08c, 0x5b8def, 0xf2c14e];
  for (let i = 0, lx = x + 3; lx < x + w - 2; i++, lx += 5) rect(ctx, lx, cy + 2, 1, 1, leds[i % 3]!);
  // 어항: 덮개 · 물(위 밝게) · 모래 · 수초 · 물고기 · 프레임
  const ay = cy + 7;
  const ah = 7;
  rect(ctx, x, ay - 1, w, 1, 0x3a4252);
  for (let k = 0; k < ah; k++) rect(ctx, x + 1, ay + k, w - 2, 1, mixColor(0x1b5a7a, 0x0a2238, k / ah));
  rect(ctx, x + 1, ay + ah - 1, w - 2, 1, 0xd8c49a);
  rect(ctx, x, ay, 1, ah, 0x56607a);
  rect(ctx, x + w - 1, ay, 1, ah, 0x343c4c);
  rect(ctx, x, ay + ah, w, 1, 0x3a4252);
  for (const p of [4, 13, w - 6]) rect(ctx, x + p, ay + 3, 1, ah - 4, 0x4f9a4a);
  const fx = x + 6 + (hashString(office.id || 'office') % Math.max(1, w - 14));
  rect(ctx, fx, ay + 2, 2, 1, 0xf2d45c);
  rect(ctx, fx + 6, ay + 4, 2, 1, 0x7fd8ff);
  // 수경 선반: 보라 조명 띠 + 초록 줄기, 남는 높이만큼 칸을 쌓는다
  for (let sy = ay + ah + 3; sy + 6 <= y + h; sy += 8) {
    rect(ctx, x, sy, w, 7, 0x2e3440);
    rect(ctx, x + 1, sy + 1, w - 2, 1, 0xd6a8ff, 0.85);
    for (let p = x + 3; p < x + w - 2; p += 4) rect(ctx, p, sy + 3, 1, 3, p % 8 < 4 ? 0x6fbf58 : 0x3f8a46);
    rect(ctx, x, sy + 6, w, 1, 0x14161c);
  }
}

/** 오피스 미니어처: 오피스와 같은 정거장을 축소 — 우주, 헐, 통창, 작업 모듈 · 관제 모듈 휴식 구역 · 갤리. 창밖 행성 자리는 오피스마다 시드 */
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
  // 벽: 왼쪽 금속 패널 · 오른쪽 어두운 격벽, 천장 조명 띠
  const entryW = 7;
  const restW = 28;
  const galleyW = 14;
  const workX = ix + entryW;
  const workW = iw - entryW - restW - galleyW;
  const restX = workX + workW;
  const galleyX = restX + restW;
  rect(ctx, ix, iy, restX - ix, wallH, STATION.wall);
  rect(ctx, restX, iy, ix + iw - restX, wallH, STATION.bulkhead);
  for (let x = restX; x < ix + iw; x += 5) rect(ctx, x, iy + 2, 1, wallH - 2, STATION.bulkheadRib);
  rect(ctx, ix, iy, iw, 2, STATION.ceiling);
  for (let x = ix + 4; x < ix + iw - 8; x += 22) rect(ctx, x, iy, 14, 1, STATION.ceilingLight, 0.8);
  rect(ctx, ix, floorY - 3, iw, 1, STATION.pipe);
  // 바닥: 금속 갑판 + 가로·세로 통로 경고선
  rect(ctx, ix, floorY, iw, ih - wallH, STATION.deckA);
  for (let y = floorY + 5; y < iy + ih; y += 6) rect(ctx, ix, y, iw, 1, STATION.deckSeam);
  for (let x = ix; x < ix + iw; x += 10) rect(ctx, x, floorY, 1, ih - wallH, STATION.deckSeam);
  rect(ctx, ix, floorY, iw, 2, STATION.walkway);
  rect(ctx, ix, floorY + 2, iw, 1, STATION.hazard, 0.8);
  rect(ctx, restX, floorY, 2, ih - wallH, STATION.walkway);
  rect(ctx, restX + 2, floorY, 1, ih - wallH, STATION.hazard, 0.6);
  // 에어록 (경고 틀) + 제어 패널
  rect(ctx, ix + 1, floorY - 10, 6, 10, STATION.hazard);
  rect(ctx, ix + 2, floorY - 9, 4, 9, STATION.door);
  rect(ctx, ix + 3, floorY - 7, 2, 2, STATION.porthole);
  rect(ctx, ix + 2, iy + 3, 4, 4, STATION.panel);
  rect(ctx, ix + 3, iy + 4, 2, 1, STATION.gitDot);
  // 통창 (offline은 창밖 희미한 별) — 고리 행성 자리는 오피스마다 시드
  rect(ctx, workX + 2, iy + 3, workW - 4, 10, STATION.frame);
  rect(ctx, workX + 3, iy + 4, workW - 6, 8, STATION.spaceTop);
  const seed = hashString(office.id || 'office');
  const px = workX + 6 + (seed % Math.max(1, workW - 16));
  rect(ctx, px, iy + 8, 5, 4, STATION.planetB);
  rect(ctx, px - 2, iy + 9, 9, 1, STATION.planetRingFront);
  // 작업 보드·네온·git 화면 (격벽), 갤리 카운터·랙
  rect(ctx, restX + 4, iy + 5, 9, 7, STATION.boardFrame);
  rect(ctx, restX + 5, iy + 6, 7, 5, STATION.boardGlass);
  rect(ctx, restX + 6, iy + 7, 2, 1, STATION.memos[0]);
  rect(ctx, restX + 9, iy + 7, 2, 1, STATION.memos[1]);
  rect(ctx, restX + 7, iy + 3, 3, 1, STATION.neon, 0.9);
  rect(ctx, restX + 16, iy + 5, 8, 6, STATION.boardFrame);
  rect(ctx, restX + 17, iy + 6, 6, 4, STATION.gitBg);
  rect(ctx, restX + 18, iy + 7, 3, 1, STATION.gitText, 0.8);
  rect(ctx, galleyX + 1, floorY - 5, 8, 5, STATION.galleyCabinet);
  rect(ctx, galleyX + 1, floorY - 5, 8, 1, STATION.galleyTop);
  rect(ctx, galleyX + 10, floorY - 11, 3, 11, STATION.rack);
  for (let i = 0; i < 3; i++) rect(ctx, galleyX + 11, floorY - 9 + i * 3, 1, 1, i < office.working ? STATION.rackLed : STATION.rackLedOff);
  // 휴식 구역: 관제 모듈 축소판 (오피스 rest.ts와 같은 순서) — 운영 보드 · 곡선 콘솔 · 어항 · 수경 선반
  const mx = restX + 5;
  const mw = ix + iw - 2 - mx;
  drawMiniControl(ctx, mx, floorY + 2, mw, iy + ih - floorY - 3, office);
  const seatY = floorY + 14;

  // 책상: 메인 먼저, 쉬는 에이전트는 콘솔 자리로 (세 자리), offline은 창밖
  const ids = [...(office.mainId ? [office.mainId] : []), ...office.agentIds.filter((id) => id !== office.mainId)].filter((id) => agents[id]);
  const cols = Math.max(3, Math.min(6, Math.ceil(ids.length / 2)));
  const cellW = Math.floor((workW - 4) / cols);
  const rowH = 11;
  const rows = Math.max(2, Math.floor((iy + ih - floorY - 6) / rowH));
  const max = cols * rows;
  let resting = 0;
  let outside = 0;
  for (let i = 0; i < Math.min(max, Math.max(ids.length, cols * 2)); i++) {
    const a = ids[i] ? agents[ids[i]!] : undefined;
    const dx = workX + 2 + (i % cols) * cellW + Math.floor((cellW - 9) / 2);
    const dy = floorY + 9 + Math.floor(i / cols) * rowH;
    const vacant = !a || a.status === 'offline';
    // 모니터 1대는 왼쪽, 별 요정은 오른쪽
    rect(ctx, dx, dy - 3, 4, 3, vacant ? STATION.screenOff : screenColor(a));
    rect(ctx, dx, dy, 9, 1, STATION.benchTop);
    rect(ctx, dx, dy + 1, 9, 2, STATION.benchFront);
    if (vacant) rect(ctx, dx + 1, dy - 3, 1, 1, STATION.note);
    if (!a) continue;
    const master = a.id === office.mainId;
    if (a.status === 'offline') {
      if (outside < 8) rect(ctx, workX + 5 + outside * 5, iy + 6 + (outside % 2) * 2, 1, 1, STATION.starDim, 0.6);
      outside++;
    } else if (isResting(a.status) && resting < 3) {
      miniStar(ctx, mx + 7 + resting * 10, seatY, a, master);
      resting++;
    } else miniStar(ctx, dx + 7, dy - 3, a, master);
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

/** 오피스 안 도구 종류: 작은 기호 줄 (최대 4개 + "+N", brief-15 §3-2) */
function OfficeKinds({ ids, agents }: { ids: readonly string[]; agents: Record<string, AgentState> }) {
  const { shown, more } = kindsOf(ids.flatMap((id) => (agents[id] ? [agents[id]] : [])));
  if (!shown.length) return null;
  const label = shown.map(kindName).join(', ');
  return (
    <div className="ez-office-kinds" role="img" aria-label={label} title={label}>
      {shown.map((k) => (
        <KindTile key={k} kind={k} size={16} />
      ))}
      {more > 0 && <span className="ez-dim">+{more}</span>}
    </div>
  );
}

/** 로비: 건물 안의 오피스(작업)들을 방 카드로 보여 주고, 누르면 그 오피스로 들어간다 */
export function Lobby() {
  const agents = useStore((s) => s.agents);
  const pinned = useStore((s) => s.mainPinned);
  const current = useStore((s) => s.officeId);
  const enterOffice = useStore((s) => s.enterOffice);
  const now = useNow(5000);
  const kept = useStore((s) => s.projects);
  const offices = useMemo(() => buildOffices(agents, now, pinned, kept), [agents, now, pinned, kept]);
  const empty = useStationEmpty();
  // 확인이 필요한 오피스가 맨 앞 (그 안에서는 원래 순서)
  const sorted = useMemo(() => [...offices].sort((a, b) => Number(b.waiting + b.errors > 0) - Number(a.waiting + a.errors > 0)), [offices]);

  return (
    <section className="view view-scroll lobby ez-page">
      <div className="backbar">
        <h1 className="view-title">{t('tab.lobby')}</h1>
        <span className="backbar-sub">{t('ez.lobbySub', { n: offices.length })}</span>
      </div>
      <div className="office-cards">
        {sorted.map((o) => {
          const attention = o.waiting + o.errors > 0;
          return (
            <button key={o.id} className={`office-card ez-office ${o.id === current ? 'current' : ''} ${attention ? 'attention' : ''}`} onClick={() => enterOffice(o.id)} title={o.path || o.name}>
              <MiniOffice office={o} agents={agents} />
              <div className="ez-office-body">
                <div className="ez-row">
                  <b className="ez-grow ez-ell ez-office-name">{o.name}</b>
                  <span className="ez-dim">{projectStatusLine(o)}</span>
                </div>
                <OfficeKinds ids={o.agentIds} agents={agents} />
                <div className="ez-row ez-wrap">
                  {o.waiting > 0 && <StatusPill tone="wait" aria={t('chip.aria.waiting', { n: o.waiting })}>{t('ez.nWaiting', { n: o.waiting })}</StatusPill>}
                  {o.errors > 0 && <StatusPill tone="err" aria={t('chip.aria.failing', { n: o.errors })}>{t('ez.nStuck', { n: o.errors })}</StatusPill>}
                  {!attention && <StatusPill tone="done">{t('ez.allGood')}</StatusPill>}
                </div>
              </div>
            </button>
          );
        })}
      </div>
      {empty && <EmptyState />}
    </section>
  );
}
