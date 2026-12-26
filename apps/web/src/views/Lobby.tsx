import { useEffect, useMemo, useRef } from 'react';
import type { AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { buildOffices, type OfficeSummary } from '../offices.ts';
import { lookFor, OFFICE, STATUS_COLORS, cssColor } from '../office/palette.ts';
import { shade } from '../office/people.ts';
import { useNow } from '../hooks.ts';
import { CI_LABEL, repoSummary } from '../repo.ts';

const MINI_W = 128;
const MINI_H = 80;
const MINI_SCALE = 3;
/** 미니어처 책상 칸 */
const CELL_W = 20;
const CELL_H = 16;
const COLS = 6;

function rect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, c: number, alpha = 1) {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = cssColor(c);
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
}

/** 미니어처 화면 색: 쉬는 화면은 어두운 푸른빛, 빈자리는 꺼짐 */
function screenColor(a: AgentState): number {
  if (a.status === 'offline') return OFFICE.screenOff;
  if (a.status === 'idle') return 0x56607a;
  return STATUS_COLORS[a.status];
}

/** 미니어처 사람: 외곽선 + 머리(5×4) + 몸(7×3) + source 소품. (x, y)는 머리 왼쪽 위 */
function miniPerson(ctx: CanvasRenderingContext2D, x: number, y: number, a: AgentState) {
  const look = lookFor(a.id, a.source);
  rect(ctx, x - 1, y - 1, 7, 6, OFFICE.outline);
  rect(ctx, x - 2, y + 3, 9, 5, OFFICE.outline);
  rect(ctx, x, y, 5, 4, look.skin);
  rect(ctx, x, y, 5, 1, look.hair);
  if (look.hairStyle === 'long' || look.hairStyle === 'bob' || look.hairStyle === 'curly') {
    rect(ctx, x, y + 1, 1, 2, look.hair);
    rect(ctx, x + 4, y + 1, 1, 2, look.hair);
  }
  rect(ctx, x + 1, y + 2, 1, 1, OFFICE.eye);
  rect(ctx, x + 3, y + 2, 1, 1, OFFICE.eye);
  rect(ctx, x - 1, y + 4, 7, 3, look.shirt);
  rect(ctx, x + 5, y + 4, 1, 3, shade(look.shirt, 0.74));
  if (look.prop === 'headset') {
    rect(ctx, x - 1, y + 1, 1, 2, OFFICE.headsetCup);
    rect(ctx, x + 5, y + 1, 1, 2, OFFICE.headsetCup);
  } else if (look.prop === 'cap') {
    rect(ctx, x, y - 1, 5, 2, OFFICE.capTop);
    rect(ctx, x - 1, y + 1, 7, 1, OFFICE.capBrim);
  } else if (look.prop === 'glasses') {
    rect(ctx, x, y + 2, 5, 1, OFFICE.glassFrame);
    rect(ctx, x + 1, y + 2, 1, 1, OFFICE.glassLens);
    rect(ctx, x + 3, y + 2, 1, 1, OFFICE.glassLens);
  } else if (look.prop === 'tie') {
    rect(ctx, x + 2, y + 4, 1, 3, OFFICE.tieRed);
  } else {
    rect(ctx, x + 3, y + 5, 1, 1, OFFICE.badgeCard);
  }
}

/** 상태 표시 작은 풍선 (대기·오류·완료를 상태 색으로) */
function miniBubble(ctx: CanvasRenderingContext2D, x: number, y: number, a: AgentState) {
  const c = a.status === 'waiting-user' || a.status === 'error' || a.status === 'done' ? STATUS_COLORS[a.status] : undefined;
  if (c === undefined) return;
  rect(ctx, x - 1, y - 1, 5, 5, OFFICE.outline);
  rect(ctx, x, y, 3, 3, c);
  rect(ctx, x, y, 1, 1, OFFICE.white, 0.5);
}

/** 오피스 미니어처: 오피스와 같은 밤 팔레트 — 판자 바닥, 몰딩 벽, 창밖 별, 라운지, 책상마다 러그·모니터 빛·사람 */
function drawMini(canvas: HTMLCanvasElement, office: OfficeSummary, agents: Record<string, AgentState>) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, MINI_W, MINI_H);
  // 바닥: 판자 4px, 줄마다 이음매를 어긋나게
  rect(ctx, 0, 12, MINI_W, MINI_H - 12, OFFICE.plank[0]);
  for (let j = 0, y = 12; y < MINI_H; j++, y += 4) {
    for (let x = -((j * 13) % 24), k = 0; x < MINI_W; k++) {
      const len = 20 + ((j * 7 + k * 5) % 3) * 6;
      rect(ctx, Math.max(0, x), y, len, 4, OFFICE.plank[(j + k) % OFFICE.plank.length]!);
      if (x > 0) rect(ctx, x, y, 1, 4, OFFICE.plankSeam, 0.8);
      x += len;
    }
    rect(ctx, 0, y, MINI_W, 1, OFFICE.plankSeam, 0.5);
  }
  // 벽: 몰딩, 징두리, 걸레받이
  rect(ctx, 0, 0, MINI_W, 12, OFFICE.wall);
  rect(ctx, 0, 0, MINI_W, 1, OFFICE.molding);
  rect(ctx, 0, 8, MINI_W, 1, OFFICE.molding);
  rect(ctx, 0, 9, MINI_W, 2, OFFICE.wallLow);
  rect(ctx, 0, 11, MINI_W, 1, OFFICE.baseboard);
  for (const [i, x] of [6, 36, 84].entries()) {
    rect(ctx, x - 1, 1, 12, 7, OFFICE.windowFrame);
    rect(ctx, x, 2, 10, 5, OFFICE.skyTop);
    rect(ctx, x, 5, 10, 2, OFFICE.skyLow);
    rect(ctx, x + 2 + i, 3, 1, 1, OFFICE.windowStar);
    rect(ctx, x + 7 - i, 4, 1, 1, OFFICE.starDim);
    rect(ctx, x + 4, 2, 1, 5, OFFICE.windowFrame);
  }
  rect(ctx, 19, 1, 14, 7, OFFICE.whiteboardFrame);
  rect(ctx, 20, 2, 12, 5, OFFICE.whiteboard);
  rect(ctx, 21, 3, 4, 1, OFFICE.ink[0]);
  rect(ctx, 26, 5, 4, 1, OFFICE.ink[2]);
  // 서버랙: 일하는 수만큼 LED
  rect(ctx, 50, 1, 7, 12, OFFICE.rack);
  for (let i = 0; i < 6; i++) rect(ctx, 51 + (i % 2) * 3, 4 + Math.floor(i / 2) * 3, 2, 1, i < office.working ? OFFICE.rackLed : OFFICE.rackLedOff);
  // 라운지: 정수기 + 커피 카운터, 화분
  rect(ctx, 60, 4, 3, 3, OFFICE.water);
  rect(ctx, 60, 7, 3, 6, OFFICE.metalLight);
  rect(ctx, 64, 9, 7, 4, OFFICE.shelf);
  rect(ctx, 64, 9, 7, 1, OFFICE.deskTop);
  rect(ctx, 65, 5, 4, 4, OFFICE.metalDark);
  rect(ctx, 68, 6, 1, 1, STATUS_COLORS.error);
  rect(ctx, 73, 9, 3, 4, OFFICE.potA);
  rect(ctx, 72, 6, 5, 3, OFFICE.leaf);
  // 문
  rect(ctx, 115, 1, 10, 12, OFFICE.wallTrim);
  rect(ctx, 116, 2, 8, 11, OFFICE.door);
  rect(ctx, 122, 7, 1, 1, OFFICE.doorKnob);

  const desk = (cx: number, cy: number, a: AgentState) => {
    const look = lookFor(a.id, a.source);
    const offline = a.status === 'offline';
    rect(ctx, cx + 1, cy + 1, 18, 14, shade(OFFICE.rugs[look.rug]!, 0.75));
    rect(ctx, cx + 2, cy + 2, 16, 12, OFFICE.rugs[look.rug]!);
    if (!offline) {
      // 모니터 빛 (상태 색)
      rect(ctx, cx + 2, cy + 13, 16, 2, screenColor(a), 0.35);
      rect(ctx, cx + 3, cy + 3, 8, 7, screenColor(a), 0.25);
    }
    rect(ctx, cx + 11, cy + 3, 7, 7, OFFICE.chair);
    const rise = a.status === 'waiting-user' ? 1 : 0;
    if (!offline) miniPerson(ctx, cx + 12, cy + 3 - rise, a);
    rect(ctx, cx + 4, cy + 4, 6, 5, OFFICE.monitorFrame);
    rect(ctx, cx + 5, cy + 5, 4, 3, screenColor(a));
    rect(ctx, cx + 2, cy + 9, 17, 4, OFFICE.desk);
    rect(ctx, cx + 2, cy + 9, 17, 1, OFFICE.deskTop);
    rect(ctx, cx + 3, cy + 13, 1, 1, OFFICE.deskDark);
    rect(ctx, cx + 17, cy + 13, 1, 1, OFFICE.deskDark);
    if (!offline) miniBubble(ctx, cx + 17, cy - rise, a);
  };
  const bossDesk = (cx: number, cy: number, a: AgentState) => {
    const offline = a.status === 'offline';
    rect(ctx, cx, cy + 1, 36, 15, shade(OFFICE.rugs[1], 0.75));
    rect(ctx, cx + 1, cy + 2, 34, 13, OFFICE.rugs[1]);
    if (!offline) rect(ctx, cx + 2, cy + 13, 32, 2, screenColor(a), 0.35);
    rect(ctx, cx + 14, cy, 9, 10, OFFICE.bossChair);
    rect(ctx, cx + 15, cy, 7, 1, OFFICE.bossTrim);
    if (!offline) {
      miniPerson(ctx, cx + 16, cy + 4, a);
      // 왕관 + 후광
      rect(ctx, cx + 14, cy - 1, 9, 4, OFFICE.crown, 0.3);
      rect(ctx, cx + 16, cy + 1, 5, 2, OFFICE.crown);
      rect(ctx, cx + 16, cy, 1, 1, OFFICE.crown);
      rect(ctx, cx + 18, cy, 1, 1, OFFICE.crown);
      rect(ctx, cx + 20, cy, 1, 1, OFFICE.crown);
      rect(ctx, cx + 18, cy + 2, 1, 1, OFFICE.gem);
    }
    for (const mx of [cx + 3, cx + 27]) {
      rect(ctx, mx, cy + 4, 6, 5, OFFICE.monitorFrame);
      rect(ctx, mx + 1, cy + 5, 4, 3, screenColor(a));
    }
    rect(ctx, cx + 1, cy + 9, 34, 4, OFFICE.bossDesk);
    rect(ctx, cx + 1, cy + 9, 34, 1, OFFICE.bossDeskTop);
    rect(ctx, cx + 1, cy + 10, 34, 1, OFFICE.bossTrim);
    if (!offline) miniBubble(ctx, cx + 24, cy, a);
  };
  const ids = office.agentIds.filter((id) => id !== office.mainId);
  const main = office.mainId ? agents[office.mainId] : undefined;
  if (main) bossDesk(Math.floor((MINI_W - 36) / 2), 14, main);
  const top = main ? 31 : 15;
  const rows = Math.floor((MINI_H - top) / CELL_H);
  const max = rows * COLS;
  const left = Math.floor((MINI_W - COLS * CELL_W) / 2);
  ids.slice(0, max).forEach((id, i) => {
    const a = agents[id];
    if (a) desk(left + (i % COLS) * CELL_W, top + Math.floor(i / COLS) * CELL_H, a);
  });
  if (ids.length > max) {
    rect(ctx, MINI_W - 18, MINI_H - 8, 17, 7, OFFICE.outline, 0.8);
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
