import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store.ts';
import { OfficeScene, type A11yTarget, type Ambient } from './OfficeScene.ts';
import { pickMainAgent } from '../control.ts';
import { agentsInOffice } from '../offices.ts';
import { WORKING_KINDS } from '../views/dashboardModel.ts';
import type { AgentState, Task } from '@oma/shared';
import { repoSummary } from '../repo.ts';
import { openConflictCount } from '../harness.ts';
import { t } from '../i18n/index.ts';
import { ZoomBar } from '../components/shell/ZoomBar.tsx';
import { ConnTagChip, KindTile } from '../components/Kind.tsx';
import { agentKind, BETA_SOURCES } from '../connectors.ts';
import { sourceName } from '../easy.ts';

/** 방 분위기 숫자: 이 오피스의 일하는/대기 수와 작업 진행, 건물 전체 활동량과 연결된 source 수 */
export function ambientFor(all: Record<string, AgentState>, scoped: Record<string, AgentState>, tasks: readonly Task[]): Ambient {
  let buildingWorking = 0;
  let buildingTotal = 0;
  const sources = new Set<string>();
  for (const a of Object.values(all)) {
    if (a.status === 'offline') continue;
    buildingTotal++;
    sources.add(a.source);
    if (WORKING_KINDS.has(a.status)) buildingWorking++;
  }
  let working = 0;
  let waiting = 0;
  for (const a of Object.values(scoped)) {
    if (WORKING_KINDS.has(a.status)) working++;
    if (a.status === 'waiting-user') waiting++;
  }
  return {
    tasksDone: tasks.filter((t) => t.status === 'done').length,
    tasksTotal: tasks.length,
    working,
    waiting,
    buildingWorking,
    buildingTotal,
    sources: sources.size,
  };
}

const FONT_WAIT_MS = 1500;

/** 픽셀 폰트가 준비될 때까지 잠깐 기다린다 (없으면 대체 글꼴로 진행). */
function waitForFont(): Promise<void> {
  if (!('fonts' in document)) return Promise.resolve();
  return Promise.race([
    document.fonts.load('10px Silkscreen').then(() => undefined, () => undefined),
    new Promise<void>((r) => setTimeout(r, FONT_WAIT_MS)),
  ]);
}

/** Desk hover tooltip: "[kind] tool name" above the desk (nameplate stays the status square) */
function DeskTip({ agent, target }: { agent: AgentState; target: A11yTarget | undefined }) {
  if (!target) return null;
  const kind = agentKind(agent);
  return (
    <div className="desk-tip" style={{ left: target.x + target.w / 2, top: target.y }} aria-hidden>
      <KindTile kind={kind} size={16} />
      <span>{sourceName(agent.source)}</span>
      {BETA_SOURCES.has(agent.source) && <ConnTagChip tag="beta" />}
    </div>
  );
}

export function OfficeView({ active }: { active: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const fitBox = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<OfficeScene | null>(null);
  const [targets, setTargets] = useState<A11yTarget[]>([]);
  const [zoomPct, setZoomPct] = useState(100);
  const [hover, setHover] = useState<string | null>(null);
  const hoverAgent = useStore((s) => (hover ? s.agents[hover] : undefined));
  const selected = useStore((s) => s.selectedAgentId);

  useEffect(() => {
    const el = host.current!;
    const { select, setView, setRepoOpen } = useStore.getState();
    const scene = new OfficeScene(el, {
      onSelect: (id) => select(id),
      onView: (v) => setView(v),
      onRepo: () => setRepoOpen(true),
      onTargets: setTargets,
      onHover: setHover,
    }, fitBox.current ?? undefined);
    sceneRef.current = scene;
    let unsub: (() => void) | undefined;
    let disposed = false;

    void waitForFont()
      .then(() => scene.init())
      .then(() => {
        if (disposed) return;
        // 지금 오피스의 에이전트만 그린다 (오피스를 고르기 전에는 비워 둔다)
        let lastAll: unknown;
        let lastOffice: string | null = null;
        let lastTasks: unknown;
        let scoped: ReturnType<typeof agentsInOffice> = {};
        let ambient: Ambient | undefined;
        const push = (s: ReturnType<typeof useStore.getState>) => {
          if (s.agents !== lastAll || s.officeId !== lastOffice || s.tasks !== lastTasks) {
            lastAll = s.agents;
            lastOffice = s.officeId;
            lastTasks = s.tasks;
            scoped = s.officeId ? agentsInOffice(s.agents, s.officeId) : {};
            ambient = ambientFor(s.agents, scoped, s.tasks);
          }
          scene.setInput({
            agents: scoped,
            firstSeen: s.firstSeen,
            selectedAgentId: s.selectedAgentId,
            mainId: pickMainAgent(scoped, s.mainPinned),
            ambient,
            repo: s.officeId ? repoSummary(s.repos[s.officeId]) : undefined,
            officeId: s.officeId,
            conflicts: s.officeId ? openConflictCount(s.conflicts[s.officeId]) : 0,
          });
        };
        push(useStore.getState());
        unsub = useStore.subscribe(push);
        if (import.meta.env.DEV) (window as unknown as { __omaScene: unknown }).__omaScene = scene;
      });

    return () => {
      disposed = true;
      unsub?.();
      scene.destroy();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.setActive(active);
  }, [active]);

  // 맞춤 배율은 화면 크기에 따라 바뀐다 → 도구 막대 % 다시 읽기
  useEffect(() => {
    const el = fitBox.current;
    if (!el) return;
    const ro = new ResizeObserver(() => requestAnimationFrame(() => sceneRef.current && setZoomPct(sceneRef.current.zoomPercent())));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 캔버스는 언제나 전체 폭 (떠 있는 유리 패널 뒤로 정거장이 비친다, brief-9). 정거장은 패널을 뺀 폭(.office-fit)
  // 가운데에 놓인다 — 폭은 ResizablePanel이 CSS 변수(--panel-inset)로 직접 바꾸고 ResizeObserver가 다시 배치 → 드래그 중 React 리렌더 없음
  const style = { visibility: active ? 'visible' : 'hidden' } as const;
  const activate = (t: A11yTarget) => {
    const s = useStore.getState();
    if (t.agentId) s.select(t.agentId);
    else if (t.spot === 'repo') s.setRepoOpen(true);
    else if (t.spot) s.setView(t.spot);
  };
  return (
    <>
      <div ref={fitBox} className="office-fit" aria-hidden />
      <div ref={host} className="office" style={style} />
      {/* 정거장 가장자리에 우주와 같은 성운 빛 (brief-13 §3-6, mix-blend-mode: screen) */}
      <div className="office-nebula" style={style} aria-hidden />
      {/* 키보드·스크린 리더용: 캔버스의 오브젝트·책상 위에 겹친 투명 버튼 (마우스는 캔버스가 받는다) */}
      <div className="office-a11y" style={style} role="group" aria-label={t('tab.office')}>
        {targets.map((t) => (
          <button
            key={t.key}
            type="button"
            className="office-target"
            style={{ left: t.x, top: t.y, width: t.w, height: t.h }}
            aria-label={t.label}
            aria-pressed={t.agentId ? t.agentId === selected : undefined}
            tabIndex={active ? 0 : -1}
            onClick={() => activate(t)}
            onFocus={() => {
              sceneRef.current?.highlight(t.key);
              sceneRef.current?.reveal(t.y, t.y + t.h, t.x, t.x + t.w);
            }}
            onBlur={() => sceneRef.current?.highlight(null)}
          />
        ))}
      </div>
      {active && hoverAgent && <DeskTip agent={hoverAgent} target={targets.find((x) => x.agentId === hoverAgent.id)} />}
      {active && (
        <ZoomBar
          percent={zoomPct}
          onFit={() => sceneRef.current && setZoomPct(sceneRef.current.zoomFit())}
          onIn={() => sceneRef.current && setZoomPct(sceneRef.current.zoomBy(1))}
          onOut={() => sceneRef.current && setZoomPct(sceneRef.current.zoomBy(-1))}
        />
      )}
    </>
  );
}
