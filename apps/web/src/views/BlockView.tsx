import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { AgentState } from '@oma/shared';
import { REMOTE } from '../remote/mode.ts';
import { selectHasHarness, useStore } from '../store.ts';
import { agentsInOffice } from '../offices.ts';
import { pickMainAgent } from '../control.ts';
import { relTime } from '../time.ts';
import { useMedia, useNow } from '../hooks.ts';
import { detailText, t, useLang } from '../i18n/index.ts';
import { StarIcon } from '../components/StarIcon.tsx';
import { StatusDot, toneOf, type Tone } from '../components/ui.tsx';
import { HarnessDialog } from '../components/HarnessDialog.tsx';
import { Icon, LogoMark } from '../components/shell/icons.tsx';
import { ZoomBar } from '../components/shell/ZoomBar.tsx';
import { ConnTagChip, KindTile, kindName } from '../components/Kind.tsx';
import { agentKind, BETA_SOURCES } from '../connectors.ts';
import { sourceName } from '../easy.ts';
import { BLOCK_STAR_EYES, BLOCK_STAR_ROWS, BLOCK_V_TEXT_H, buildBlocks, fitTask, TREE, treeGroups, treeLayout, treeLinks, wirePath, wireStyle, type Block, type BlockGraph, type Box, type TreeGroupKey, type TreeLayout } from './blockModel.ts';

/**
 * 오피스 "블록 보기" (brief-13 §3-3, 시안 n8n 프레임 3): 점 격자 우주 위 블록 + 곡선 선.
 * 하네스가 없는 오피스는 메인 + 상태별 묶음 (§3-5). 끌기 = 이동, 휠·핀치 = 확대, 맞춤 버튼.
 */

const MIN_ZOOM = 0.4;
/** 좁은 화면(≤700): 글자가 읽히게 80% 아래로는 줄이지 않는다 (대신 위아래로 움직인다) */
const MIN_ZOOM_NARROW = 0.8;
const MAX_ZOOM = 2;
const ZOOM_STEP = 1.2;
/** 맞춤 때 블록 둘레 여백 (화면 px) */
const FIT_PAD = 48;
const FIT_PAD_NARROW = 20;
/** 블록 안 별: 11×10칸, 칸 4px = 44px (블록 한 변의 46%, brief-13 수정 §4) */
const BLOCK_STAR_CELL = 4;

interface View {
  scale: number;
  x: number;
  y: number;
}

const toneVar = (tone: Tone) => `var(--st-${tone})`;

/**
 * 끌기·휠·맞춤. fitEl = 가리지 않는 영역(셸 유리 요소를 뺀 자리), size = 그림 크기.
 * narrow(≤700 위→아래 배치, 그리고 하네스 없는 나무): 맞춤은 폭 기준·80% 이상, 넘치면 위(왼쪽)부터 보이고 휠은 이동.
 * pad = 맞춤 여백 (narrow일 때). fitH = narrow여도 높이까지 맞춘다(80% 아래로는 안 줄임) — 세로 블록 그래프의 마지막(합치기) 블록 글자가 아래 띠에 가리지 않게 (qa-11 P2-C)
 */
function usePanZoom(size: { w: number; h: number }, fitEl: React.RefObject<HTMLDivElement | null>, resetKey: string, narrow: boolean, pad = FIT_PAD_NARROW, fitH = false) {
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number; vx: number; vy: number } | null>(null);
  const minZoom = narrow ? MIN_ZOOM_NARROW : MIN_ZOOM;
  const clampZoom = useCallback((z: number) => Math.min(MAX_ZOOM, Math.max(minZoom, z)), [minZoom]);

  const fit = useCallback(() => {
    const el = fitEl.current;
    if (!el || size.w <= 0) return;
    const r = { x: el.offsetLeft, y: el.offsetTop, w: el.clientWidth, h: el.clientHeight };
    if (narrow) {
      const scale = clampZoom(Math.min(1, (r.w - pad * 2) / size.w, fitH ? (r.h - pad * 2) / size.h : Infinity));
      const w = size.w * scale;
      const h = size.h * scale;
      const x = w <= r.w - pad * 2 ? r.x + (r.w - w) / 2 : r.x + pad;
      const y = h <= r.h - pad * 2 ? r.y + (r.h - h) / 2 : r.y + pad;
      setView({ scale, x: Math.round(x), y: Math.round(y) });
      return;
    }
    const scale = clampZoom(Math.min(1.15, (r.w - FIT_PAD * 2) / size.w, (r.h - FIT_PAD * 2) / size.h));
    setView({ scale, x: Math.round(r.x + (r.w - size.w * scale) / 2), y: Math.round(r.y + (r.h - size.h * scale) / 2) });
  }, [fitEl, size.w, size.h, narrow, clampZoom, pad, fitH]);

  // 처음·오피스가 바뀌면·화면 크기가 바뀌면 맞춘다 (블록 수가 바뀌어도)
  useLayoutEffect(() => fit(), [fit, resetKey]);
  useEffect(() => {
    const el = fitEl.current;
    if (!el) return;
    const ro = new ResizeObserver(() => fit());
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit, fitEl]);

  /** 화면 점(cx, cy)을 고정한 채 배율을 바꾼다 */
  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    setView((v) => {
      const scale = clampZoom(v.scale * factor);
      const el = fitEl.current;
      const px = cx ?? (el ? el.offsetLeft + el.clientWidth / 2 : 0);
      const py = cy ?? (el ? el.offsetTop + el.clientHeight / 2 : 0);
      const k = scale / v.scale;
      return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    });
  }, [fitEl, clampZoom]);

  const handlers = {
    onWheel: (e: React.WheelEvent<HTMLDivElement>) => {
      const box = e.currentTarget.getBoundingClientRect();
      // 트랙패드 두 손가락 이동(가로 성분 또는 작은 값)은 이동, 휠·핀치(ctrl)는 확대. 좁은 화면은 휠도 이동 (위아래로 읽는다)
      if (!e.ctrlKey && (narrow || Math.abs(e.deltaX) > Math.abs(e.deltaY) / 2)) {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
        return;
      }
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - box.left, e.clientY - box.top);
    },
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button, a, input')) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
      e.currentTarget.classList.add('panning');
    },
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }));
    },
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (drag.current?.id !== e.pointerId) return;
      drag.current = null;
      e.currentTarget.classList.remove('panning');
    },
  };
  return { view, fit, zoomAt, handlers };
}

/** 요소 아래 끝 (부모 기준 offsetTop + 높이, ResizeObserver). 좁은 화면 목표 칩 줄 아래에서 그래프를 시작한다 */
function useBottom(ref: React.RefObject<HTMLElement | null>, active: boolean): number {
  const [b, setB] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setB(el.offsetTop + el.offsetHeight);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, active]);
  return b;
}

/** 요소 폭 (ResizeObserver) */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/** 보조 줄 툴팁: 도구 이름 · 작업 · 상태 (+ 연결 종류가 도구 이름과 다르면 괄호로) — 블록에서 뺀 종류 타일 대신 */
function subTip(block: Block): string {
  const kind = block.connKind && kindName(block.connKind);
  return kind && !block.tip.startsWith(`${kind} ·`) ? `${block.tip} (${kind})` : block.tip;
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
/** 글자 폭 재기 (캔버스 한 장을 같이 쓴다). 캔버스가 없으면(테스트) null */
function textMeasurer(font: string): ((s: string) => number) | null {
  if (measureCtx === undefined) measureCtx = typeof document === 'undefined' ? null : (document.createElement('canvas').getContext('2d') ?? null);
  const ctx = measureCtx;
  if (!ctx) return null;
  ctx.font = font;
  return (s) => ctx.measureText(s).width;
}

/**
 * 보조 줄의 작업 부분: 남는 폭(줄 폭 − 상태 단어·꼬리표)에 맞춰 글자를 직접 잘라 "…" 바로 뒤에 " · 상태"가 붙게.
 * 잴 수 없으면 CSS 말줄임(ez-ell)이 그대로 맡는다.
 */
function BlockTask({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(text);
  useLayoutEffect(() => {
    const el = ref.current;
    const line = el?.parentElement;
    if (!el || !line) return;
    const fit = () => {
      const measure = textMeasurer(getComputedStyle(el).font);
      if (!measure) return setShown(text);
      let rest = line.clientWidth;
      for (const sib of line.children) {
        if (sib === el) continue;
        const cs = getComputedStyle(sib);
        // 확대·축소(transform) 전 레이아웃 폭으로 — clientWidth와 같은 단위. 상태 단어가 줄어 있어도 원래 글자 폭으로 잰다
        const box = sib as HTMLElement;
        rest -= Math.max(box.offsetWidth, box.scrollWidth) + parseFloat(cs.marginLeft) + parseFloat(cs.marginRight);
      }
      // 캔버스와 DOM 글자 폭의 소수점 차이 여유 1px
      setShown(fitTask(text, rest - 1, measure));
    };
    fit();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
    ro?.observe(line);
    let live = true;
    void document.fonts?.ready.then(() => live && fit());
    return () => {
      live = false;
      ro?.disconnect();
    };
  }, [text]);
  return (
    <span ref={ref} className="blk-task ez-ell">
      {shown}
    </span>
  );
}

/** 블록 안 납작한 상태색 픽셀 별 (f3): 칸마다 사각형, 가운데 하이라이트 눈 2개, crispEdges */
function BlockStar() {
  const c = BLOCK_STAR_CELL;
  return (
    <svg className="blk-star" width={11 * c} height={10 * c} viewBox="0 0 11 10" shapeRendering="crispEdges" aria-hidden="true">
      {BLOCK_STAR_ROWS.map((spans, y) => spans.map(([from, to]) => <rect key={`${y}:${from}`} x={from} y={y} width={to - from + 1} height={1} fill="var(--c)" />))}
      {BLOCK_STAR_EYES.map(([x, y]) => (
        <rect key={`e${x}`} x={x} y={y} width={1} height={1} className="blk-star-eye" />
      ))}
    </svg>
  );
}

/** 블록 하나: 96×96, 픽셀 별 + 오른쪽 위 상태 타일 + 아래 이름·보조 줄. 리더는 위 꼬리표와 이중 테두리 */
function BlockNode({ block, selected, onOpen }: { block: Block; selected: boolean; onOpen: (b: Block) => void }) {
  // 별 그림은 오피스 별 요정을 잘라 정수 배율로 크게 (약 44px 몸통 + 위성), 둘레에 상태색 빛 (brief-13 리뷰 P1-1)
  const style = { left: block.x, top: block.y, '--c': toneVar(block.tone) } as CSSProperties;
  return (
    <div className={`blk ${block.lead ? 'lead' : ''} blk-${block.tone} ${block.kind === 'merge' ? 'merge' : ''} ${selected ? 'sel' : ''}`} style={style}>
      <button type="button" className="blk-box" onClick={() => onOpen(block)} aria-label={`${block.name}, ${block.tip}`} aria-pressed={block.kind === 'agent' ? selected : undefined}>
        {block.lead && (
          <span className="blk-lead" aria-hidden="true">
            ♛ {t('ez.roleLead')}
          </span>
        )}
        {block.kind === 'merge' ? <Icon name="git" size={44} className="blk-git" /> : block.agent && <BlockStar />}
        <span className="blk-tile" aria-hidden="true">
          <StatusDot tone={block.tone} />
        </span>
        {!block.lead && <span className="blk-port in" aria-hidden="true" />}
        <span className="blk-port out" aria-hidden="true" />
      </button>
      <div className="blk-name ez-ell" title={block.name}>
        {block.name}
      </div>
      <div className="blk-sub" title={subTip(block)}>
        {/* "작업 · 상태 단어": 작업 부분만 말줄임 (brief-13 f3) */}
        {block.task ? (
          <>
            <BlockTask text={block.task} />
            <span className="blk-word">· {block.word}</span>
          </>
        ) : (
          <span className="ez-ell">{block.sub}</span>
        )}
        {block.agent && BETA_SOURCES.has(block.agent.source) && <ConnTagChip tag="beta" />}
      </div>
    </div>
  );
}

function Wires({ graph, vertical }: { graph: BlockGraph; vertical: boolean }) {
  const byId = new Map(graph.blocks.map((b) => [b.id, b]));
  return (
    <>
      <svg className="blk-wires" width={graph.width + 40} height={graph.height + 40} aria-hidden="true">
        {graph.wires.map((w) => {
          const a = byId.get(w.from);
          const b = byId.get(w.to);
          if (!a || !b) return null;
          const p = wirePath(a, b, vertical);
          const { color, dashed, arrow: arrowColor } = wireStyle(w);
          const { x, y } = p.end;
          const arrow = vertical ? `M${x - 4.5} ${y - 7} L${x} ${y + 1} L${x + 4.5} ${y - 7}z` : `M${x - 7} ${y - 4.5} L${x + 1} ${y} L${x - 7} ${y + 4.5}z`;
          return (
            <g key={w.id}>
              <path d={p.d} stroke={color} className={dashed ? 'wire flow' : 'wire'} strokeDasharray={dashed ? '6 5' : undefined} />
              <path d={arrow} fill={arrowColor} />
              {/* 위→아래: 연결점은 이름 줄 아래 (블록 옆 점 대신) */}
              {vertical && <circle cx={p.start.x} cy={p.start.y - 3} r={4} className="wire-port" />}
            </g>
          );
        })}
      </svg>
      {graph.wires.map((w) => {
        if (!w.label) return null;
        const a = byId.get(w.from);
        const b = byId.get(w.to);
        if (!a || !b) return null;
        const { mid } = wirePath(a, b, vertical);
        return (
          <span key={`l:${w.id}`} className="wire-label" style={{ left: mid.x, top: mid.y }} aria-hidden="true">
            {w.label}
          </span>
        );
      })}
    </>
  );
}

const GROUP_LABEL: Record<TreeGroupKey, () => string> = {
  attention: () => t('dash.fAttention'),
  working: () => t('dash.fWorking'),
  resting: () => t('dash.fResting'),
};

/** 요소 상자 (나무 기준 좌표 — offset은 확대 transform의 영향을 받지 않는다) */
const boxOf = (el: HTMLElement | null | undefined): Box | undefined => (el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : undefined);

/**
 * 하네스 없는 오피스 (§3-5, 시안 n8n/b-fF): 메인 카드(고정 240×72) → 직각 선 → 상태별 묶음 3개 + 하네스 안내 카드.
 * 선은 실제 요소 상자로 그린다 (ResizeObserver). 좁은 화면은 위→아래로 쌓는다.
 */
function TreeView({ agents, mainId, layout, onHarness, onSize }: { agents: Record<string, AgentState>; mainId: string | undefined; layout: TreeLayout; onHarness: () => void; onSize: (w: number, h: number) => void }) {
  const now = useNow(15_000);
  const selected = useStore((s) => s.selectedAgentId);
  const main = mainId ? agents[mainId] : undefined;
  const groups = treeGroups(agents, mainId);
  const treeRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLButtonElement>(null);
  const groupRefs = useRef<(HTMLElement | null)[]>([]);
  const [links, setLinks] = useState({ d: '', w: 0, h: 0 });
  const onSizeRef = useRef(onSize);
  onSizeRef.current = onSize;

  useLayoutEffect(() => {
    const tree = treeRef.current;
    if (!tree) return;
    const measure = () => {
      const w = tree.offsetWidth;
      const h = tree.offsetHeight;
      const d = treeLinks(boxOf(rootRef.current), groupRefs.current.flatMap((g) => boxOf(g) ?? []), layout.mode);
      setLinks((p) => (p.d === d && p.w === w && p.h === h ? p : { d, w, h }));
      onSizeRef.current(w, h);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(tree);
    if (rootRef.current) ro.observe(rootRef.current);
    for (const g of groupRefs.current) if (g) ro.observe(g);
    return () => ro.disconnect();
  }, [layout.mode, layout.width, !!main]);

  const line = (a: AgentState) => detailText(a.detail) ?? relTime(a.lastTs, now);
  const card = (a: AgentState, root = false) => {
    const tone = toneOf(a.status);
    return (
      <button
        key={a.id}
        ref={root ? rootRef : undefined}
        type="button"
        // 'main' 대신 'root': 셸의 .shell .main(절대 위치, inset 0) 규칙에 걸리지 않게 (모드 클래스도 tree- 접두사 — 전역 .stack 피함)
        className={`tree-card ${root ? 'root' : ''} ${selected === a.id ? 'sel' : ''}`}
        style={{ '--c': toneVar(tone) } as CSSProperties}
        onClick={() => useStore.getState().select(a.id)}
        aria-pressed={selected === a.id}
        aria-label={`${a.name}, ${a.status === 'waiting-user' ? t('blk.waitMe') : ''}${line(a)}`}
      >
        <StarIcon agent={a} size={root ? 40 : 30} master={root} />
        <span className="tree-card-text">
          <span className="tree-card-name">
            <b className="ez-ell">{a.name}</b>
            <KindTile kind={agentKind(a)} size={16} label={`${kindName(agentKind(a))} · ${sourceName(a.source)}`} />
            {root && <span className="tree-main-tag">♛ {t('team.main')}</span>}
          </span>
          <span className="tree-card-sub ez-ell">{line(a)}</span>
        </span>
        {!root && <StatusDot tone={tone} />}
      </button>
    );
  };
  const style = { width: layout.width, '--tree-group-w': `${layout.groupW}px`, '--tree-root-w': `${TREE.rootW}px`, '--tree-root-h': `${TREE.rootH}px`, '--tree-line-gap': `${TREE.lineGap}px`, '--tree-indent': `${TREE.indent}px` } as CSSProperties;
  return (
    <div ref={treeRef} className={`tree tree-${layout.mode}`} style={style}>
      {links.d && (
        <svg className="tree-lines" width={links.w} height={links.h} aria-hidden="true">
          <path d={links.d} />
        </svg>
      )}
      {/* 메인이 없으면(예: 웹훅만 있는 오피스) 묶음만 */}
      {main && <div className="tree-root">{card(main, true)}</div>}
      <div className="tree-groups">
        {groups.map((g, i) => (
          <section
            key={g.key}
            ref={(el) => {
              groupRefs.current[i] = el;
            }}
            className="tree-group glass-card"
            aria-label={GROUP_LABEL[g.key]()}
          >
            <h3>
              <StatusDot tone={g.tone} /> {GROUP_LABEL[g.key]()} <span className="muted">{g.agents.length}</span>
            </h3>
            <div className="tree-list">{g.agents.length ? g.agents.map((a) => card(a)) : <p className="muted small tree-none">{t('blk.groupEmpty')}</p>}</div>
          </section>
        ))}
      </div>
      <div className="tree-hint glass-card">
        <span className="tree-hint-logo">
          <LogoMark size={30} anim />
        </span>
        <div className="ez-grow">
          <b>{t('blk.hintTitle')}</b>
          <p className="muted">{t('blk.hintBody')}</p>
        </div>
        {!REMOTE && (
          <button type="button" className="btn" onClick={onHarness}>
            {t('blk.hintAction')}
          </button>
        )}
      </div>
    </div>
  );
}

export function BlockView() {
  useLang();
  const officeId = useStore((s) => s.officeId);
  const allAgents = useStore((s) => s.agents);
  const allTasks = useStore((s) => s.tasks);
  const pinned = useStore((s) => s.mainPinned);
  const firstSeen = useStore((s) => s.firstSeen);
  const runtime = useStore((s) => (s.officeId ? s.runtimes[s.officeId] : undefined));
  const selected = useStore((s) => s.selectedAgentId);
  const [harnessOpen, setHarnessOpen] = useState(false);
  const fitEl = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const narrow = useMedia('(max-width: 700px)');

  const agents = useMemo(() => (officeId ? agentsInOffice(allAgents, officeId) : {}), [allAgents, officeId]);
  const mainId = pickMainAgent(agents, pinned);
  const tasks = useMemo(() => allTasks.filter((x) => x.office === officeId), [allTasks, officeId]);
  const graph = useMemo(() => buildBlocks({ agents, tasks, mainId, gatesPending: runtime?.gatesPending ?? 0, firstSeen, vertical: narrow }), [agents, tasks, mainId, runtime?.gatesPending, firstSeen, narrow]);
  const harness = useStore(selectHasHarness);
  const toolsBottom = useBottom(toolsRef, harness);
  // 하네스 없는 나무: 맞춤 영역 폭에 맞춰 배치 (줄이지 않는다), 크기는 실제 요소에서 잰다. row가 80%로도 안 들어가면 쌓는다
  const fitW = useWidth(fitEl);
  const treePad = narrow ? FIT_PAD_NARROW : FIT_PAD;
  const layout = useMemo(() => treeLayout(fitW - treePad * 2, narrow, fitW > 0 ? MIN_ZOOM_NARROW : 0), [fitW, treePad, narrow]);
  const [treeSize, setTreeSize] = useState({ w: 0, h: 0 });
  const onTreeSize = useCallback((w: number, h: number) => setTreeSize((p) => (p.w === w && p.h === h ? p : { w, h })), []);
  const vertical = narrow && harness;
  // 그림 크기: 블록 그래프(이름 줄 + 리더 꼬리표 여백) 또는 하네스 없는 오피스. 세로는 마지막 줄 블록 아래 이름·상태 글자까지
  const size = harness ? { w: graph.width + 40, h: graph.height + (vertical ? 20 + BLOCK_V_TEXT_H + 10 : 60) } : treeSize;
  const { view, fit, zoomAt, handlers } = usePanZoom(size, fitEl, `${officeId}|${harness}|${graph.blocks.length}|${narrow}`, vertical || !harness, harness ? FIT_PAD_NARROW : treePad, vertical);

  const open = (b: Block) => {
    const s = useStore.getState();
    if (b.kind === 'merge') {
      // the gates panel approves merges — laptop only in slice 1
      if (officeId && !REMOTE) s.openTask(officeId, undefined, 'gates');
    } else s.select(b.id);
  };

  return (
    <div className={`block-view ${vertical ? 'vert' : ''}`} style={toolsBottom ? ({ '--tools-h': `${toolsBottom}px` } as CSSProperties) : undefined} {...handlers}>
      <div ref={fitEl} className="stage-fit" aria-hidden />
      <div className="block-layer" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
        {harness ? (
          <div className="blk-graph" role="group" aria-label={t('shell.viewBlock')} style={{ width: size.w, height: size.h }}>
            <Wires graph={graph} vertical={narrow} />
            {graph.blocks.map((b) => (
              <BlockNode key={b.id} block={b} selected={b.id === selected} onOpen={open} />
            ))}
          </div>
        ) : (
          <TreeView agents={agents} mainId={mainId} layout={layout} onHarness={() => setHarnessOpen(true)} onSize={onTreeSize} />
        )}
      </div>
      {harness && (
        <div ref={toolsRef} className="block-tools">
          {graph.goal ? (
            <div className="goal-chip glass-rim">
              <span className="muted">{t('blk.goal')}</span>
              <b className="ez-ell">{graph.goal.title}</b>
              <span className="goal-progress">
                <StatusDot tone={graph.goal.done >= graph.goal.total ? 'done' : 'work'} />
                {t('blk.progress', { done: graph.goal.done, total: graph.goal.total })}
              </span>
            </div>
          ) : (
            <span />
          )}
          {!REMOTE && (
            <button type="button" className="btn add-agent glass-rim" onClick={() => officeId && useStore.getState().openTask(officeId, undefined, 'roles')}>
              <Icon name="plus" size={15} />
              {t('blk.addAgent')}
            </button>
          )}
        </div>
      )}
      <ZoomBar percent={view.scale * 100} onFit={fit} onIn={() => zoomAt(ZOOM_STEP)} onOut={() => zoomAt(1 / ZOOM_STEP)} />
      {harnessOpen && officeId && <HarnessDialog officeId={officeId} onClose={() => setHarnessOpen(false)} />}
    </div>
  );
}

