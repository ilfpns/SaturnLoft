import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { agentsInOffice } from '../offices.ts';
import { pickMainAgent } from '../control.ts';
import { relTime } from '../time.ts';
import { useNow } from '../hooks.ts';
import { detailText, t, useLang } from '../i18n/index.ts';
import { StarIcon } from '../components/StarIcon.tsx';
import { StatusDot, toneOf, type Tone } from '../components/ui.tsx';
import { HarnessDialog } from '../components/HarnessDialog.tsx';
import { Icon, LogoMark } from '../components/shell/icons.tsx';
import { ZoomBar } from '../components/shell/ZoomBar.tsx';
import { buildBlocks, treeGroups, wirePath, type Block, type BlockGraph, type TreeGroupKey } from './blockModel.ts';

/**
 * 오피스 "블록 보기" (brief-13 §3-3, 시안 n8n 프레임 3): 점 격자 우주 위 블록 + 곡선 선.
 * 하네스가 없는 오피스는 메인 + 상태별 묶음 (§3-5). 끌기 = 이동, 휠·핀치 = 확대, 맞춤 버튼.
 */

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2;
const ZOOM_STEP = 1.2;
/** 맞춤 때 블록 둘레 여백 (화면 px) */
const FIT_PAD = 48;
/** 하네스 없는 오피스 그림 폭 (묶음 3개 × 330 + 틈 2 × 45) */
const TREE_W = 1080;

interface View {
  scale: number;
  x: number;
  y: number;
}

const toneVar = (tone: Tone) => `var(--st-${tone})`;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** 끌기·휠·맞춤. fitEl = 가리지 않는 영역(셸 유리 요소를 뺀 자리), size = 그림 크기 */
function usePanZoom(size: { w: number; h: number }, fitEl: React.RefObject<HTMLDivElement | null>, resetKey: string) {
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number; vx: number; vy: number } | null>(null);

  const fit = useCallback(() => {
    const el = fitEl.current;
    if (!el || size.w <= 0) return;
    const r = { x: el.offsetLeft, y: el.offsetTop, w: el.clientWidth, h: el.clientHeight };
    const scale = clampZoom(Math.min(1.15, (r.w - FIT_PAD * 2) / size.w, (r.h - FIT_PAD * 2) / size.h));
    setView({ scale, x: Math.round(r.x + (r.w - size.w * scale) / 2), y: Math.round(r.y + (r.h - size.h * scale) / 2) });
  }, [fitEl, size.w, size.h]);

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
  }, [fitEl]);

  const handlers = {
    onWheel: (e: React.WheelEvent<HTMLDivElement>) => {
      const box = e.currentTarget.getBoundingClientRect();
      // 트랙패드 두 손가락 이동(가로 성분 또는 작은 값)은 이동, 휠·핀치(ctrl)는 확대
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) / 2) {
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

/** 블록 하나: 96×96, 픽셀 별 + 오른쪽 위 상태 타일 + 아래 이름·보조 줄. 리더는 위 꼬리표와 이중 테두리 */
function BlockNode({ block, selected, onOpen }: { block: Block; selected: boolean; onOpen: (b: Block) => void }) {
  const style = { left: block.x, top: block.y, '--c': toneVar(block.tone) } as CSSProperties;
  return (
    <div className={`blk ${block.lead ? 'lead' : ''} blk-${block.tone} ${block.kind === 'merge' ? 'merge' : ''} ${selected ? 'sel' : ''}`} style={style}>
      <button type="button" className="blk-box" onClick={() => onOpen(block)} aria-label={`${block.name}, ${block.word}`} aria-pressed={block.kind === 'agent' ? selected : undefined}>
        {block.lead && (
          <span className="blk-lead" aria-hidden="true">
            ♛ {t('ez.roleLead')}
          </span>
        )}
        {block.kind === 'merge' ? <Icon name="git" size={44} className="blk-git" /> : block.agent && <StarIcon agent={block.agent} size={60} master={block.lead} />}
        <span className="blk-tile" aria-hidden="true">
          <StatusDot tone={block.tone} />
        </span>
        {!block.lead && <span className="blk-port in" aria-hidden="true" />}
        <span className="blk-port out" aria-hidden="true" />
      </button>
      <div className="blk-name ez-ell" title={block.name}>
        {block.name}
      </div>
      <div className="blk-sub ez-ell" title={block.sub}>
        {block.sub}
      </div>
    </div>
  );
}

function Wires({ graph }: { graph: BlockGraph }) {
  const byId = new Map(graph.blocks.map((b) => [b.id, b]));
  return (
    <>
      <svg className="blk-wires" width={graph.width + 40} height={graph.height + 40} aria-hidden="true">
        {graph.wires.map((w) => {
          const a = byId.get(w.from);
          const b = byId.get(w.to);
          if (!a || !b) return null;
          const p = wirePath(a, b);
          const color = w.blocked ? 'var(--st-err)' : w.live ? toneVar(w.tone) : '#3a3f4c';
          return (
            <g key={w.id}>
              <path d={p.d} stroke={color} className={w.live && !w.blocked ? 'wire flow' : 'wire'} strokeDasharray={w.live && !w.blocked ? '6 5' : undefined} />
              <path d={`M${p.end.x - 7} ${p.end.y - 4.5} L${p.end.x + 1} ${p.end.y} L${p.end.x - 7} ${p.end.y + 4.5}z`} fill={color} />
            </g>
          );
        })}
      </svg>
      {graph.wires.map((w) => {
        if (!w.label) return null;
        const a = byId.get(w.from);
        const b = byId.get(w.to);
        if (!a || !b) return null;
        const { mid } = wirePath(a, b);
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

/** 하네스 없는 오피스 (§3-5): 메인 카드 → 직각 선 → 상태별 묶음 3개 + 하네스 안내 카드 */
function TreeView({ agents, mainId, onHarness }: { agents: Record<string, AgentState>; mainId: string | undefined; onHarness: () => void }) {
  const now = useNow(15_000);
  const selected = useStore((s) => s.selectedAgentId);
  const main = mainId ? agents[mainId] : undefined;
  const groups = treeGroups(agents, mainId);
  const line = (a: AgentState) => detailText(a.detail) ?? relTime(a.lastTs, now);
  const card = (a: AgentState, wide = false) => {
    const tone = toneOf(a.status);
    return (
      <button
        key={a.id}
        type="button"
        className={`tree-card ${wide ? 'main' : ''} ${selected === a.id ? 'sel' : ''}`}
        style={{ '--c': toneVar(tone) } as CSSProperties}
        onClick={() => useStore.getState().select(a.id)}
        aria-pressed={selected === a.id}
        aria-label={`${a.name}, ${a.status === 'waiting-user' ? t('blk.waitMe') : ''}${line(a)}`}
      >
        <StarIcon agent={a} size={wide ? 45 : 30} master={wide} />
        <span className="tree-card-text">
          <span className="tree-card-name">
            <b className="ez-ell">{a.name}</b>
            {wide && <span className="tree-main-tag">♛ {t('team.main')}</span>}
          </span>
          <span className="tree-card-sub ez-ell">{line(a)}</span>
        </span>
        {!wide && <StatusDot tone={tone} />}
      </button>
    );
  };
  return (
    <div className="tree" style={{ width: TREE_W }}>
      {/* 메인이 없으면(예: 웹훅만 있는 오피스) 묶음만 */}
      {main && (
        <>
          <div className="tree-root">{card(main, true)}</div>
          <svg className="tree-lines" width={TREE_W} height={64} aria-hidden="true">
            <path d={`M${TREE_W / 2} 0 V32 M165 32 H${TREE_W - 165} M165 32 V64 M${TREE_W / 2} 32 V64 M${TREE_W - 165} 32 V64`} />
          </svg>
        </>
      )}
      <div className="tree-groups">
        {groups.map((g) => (
          <section key={g.key} className="tree-group glass-card" aria-label={GROUP_LABEL[g.key]()}>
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
        <button type="button" className="btn" onClick={onHarness}>
          {t('blk.hintAction')}
        </button>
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

  const agents = useMemo(() => (officeId ? agentsInOffice(allAgents, officeId) : {}), [allAgents, officeId]);
  const mainId = pickMainAgent(agents, pinned);
  const tasks = useMemo(() => allTasks.filter((x) => x.office === officeId), [allTasks, officeId]);
  const graph = useMemo(() => buildBlocks({ agents, tasks, mainId, gatesPending: runtime?.gatesPending ?? 0, firstSeen }), [agents, tasks, mainId, runtime?.gatesPending, firstSeen]);
  const harness = !!runtime;
  const treeH = 560;
  // 그림 크기: 블록 그래프(이름 줄 + 리더 꼬리표 여백) 또는 하네스 없는 오피스
  const size = harness ? { w: graph.width + 40, h: graph.height + 60 } : { w: TREE_W, h: treeH };
  const { view, fit, zoomAt, handlers } = usePanZoom(size, fitEl, `${officeId}|${harness}|${graph.blocks.length}`);

  const open = (b: Block) => {
    const s = useStore.getState();
    if (b.kind === 'merge') {
      if (officeId) s.openTask(officeId, undefined, 'gates');
    } else s.select(b.id);
  };

  return (
    <div className="block-view" {...handlers}>
      <div ref={fitEl} className="stage-fit" aria-hidden />
      <div className="block-layer" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
        {harness ? (
          <div className="blk-graph" role="group" aria-label={t('shell.viewBlock')} style={{ width: size.w, height: size.h }}>
            <Wires graph={graph} />
            {graph.blocks.map((b) => (
              <BlockNode key={b.id} block={b} selected={b.id === selected} onOpen={open} />
            ))}
          </div>
        ) : (
          <TreeView agents={agents} mainId={mainId} onHarness={() => setHarnessOpen(true)} />
        )}
      </div>
      {harness && (
        <div className="block-tools">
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
          <button type="button" className="btn add-agent glass-rim" onClick={() => officeId && useStore.getState().openTask(officeId, undefined, 'roles')}>
            <Icon name="plus" size={15} />
            {t('blk.addAgent')}
          </button>
        </div>
      )}
      <ZoomBar percent={view.scale * 100} onFit={fit} onIn={() => zoomAt(ZOOM_STEP)} onOut={() => zoomAt(1 / ZOOM_STEP)} />
      {harnessOpen && officeId && <HarnessDialog officeId={officeId} onClose={() => setHarnessOpen(false)} />}
    </div>
  );
}

