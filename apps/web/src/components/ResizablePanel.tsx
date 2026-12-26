import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useStore } from '../store.ts';
import { clampPanelWidth, defaultPanelWidth, loadPanelWidth, PANEL_STEP, savePanelWidth, type PanelKind } from '../panel.ts';
import { panelMode, type PanelMode } from '../panelLayout.ts';

const viewport = () => window.innerWidth;

const PanelModeContext = createContext<PanelMode>('medium');
/** 패널 자기 폭 단계 (좁음 < 440 ≤ 보통 ≤ 760 < 넓음). 단계가 바뀔 때만 다시 그린다. */
export const usePanelMode = () => useContext(PanelModeContext);

/** 오피스 캔버스가 비켜 설 폭 — React를 거치지 않고 CSS 변수로 (드래그 중 리렌더 없음) */
function setInsetVar(px: number) {
  document.documentElement.style.setProperty('--panel-inset', `${Math.round(px)}px`);
}

/**
 * 오른쪽 패널: 왼쪽 가장자리 핸들을 끌어 폭 조절 (최소 320px, 최대 화면 75%).
 * 드래그 중에는 CSS 변수(--panel-w, --panel-inset)만 바꾸고, 놓았을 때 한 번만 상태·저장에 반영한다
 * → 패널 내용이 매 프레임 다시 렌더되지 않는다. 더블클릭 = 기본 폭, 포커스 후 ←/→ = 16px.
 */
export function ResizablePanel({ kind, className, label, children }: { kind: PanelKind; className: string; label: string; children: ReactNode }) {
  const [width, setWidth] = useState(() => loadPanelWidth(kind, viewport()));
  const [mode, setMode] = useState<PanelMode>(() => panelMode(width));
  const [dragging, setDragging] = useState(false);
  const setPanelInset = useStore((s) => s.setPanelInset);
  const aside = useRef<HTMLElement>(null);
  const live = useRef(width);
  const frame = useRef(0);

  // 확정된 폭 → CSS 변수·스토어
  useEffect(() => {
    live.current = width;
    aside.current?.style.setProperty('--panel-w', `${width}px`);
    setInsetVar(width);
    setPanelInset(width);
  }, [width, setPanelInset]);
  useEffect(
    () => () => {
      setInsetVar(0);
      setPanelInset(0);
    },
    [setPanelInset],
  );

  // 자기 폭 단계: ResizeObserver로 재되 단계가 바뀔 때만 setState
  useEffect(() => {
    const el = aside.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const next = panelMode(entry!.contentRect.width);
      setMode((m) => (m === next ? m : next));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onResize = () => setWidth((w) => clampPanelWidth(w, viewport()));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  /** 드래그 중: rAF로 한 프레임에 한 번 CSS 변수만 */
  const preview = (w: number) => {
    live.current = clampPanelWidth(w, viewport());
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      aside.current?.style.setProperty('--panel-w', `${live.current}px`);
      setInsetVar(live.current);
    });
  };
  const commit = (w: number) => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    const c = clampPanelWidth(w, viewport());
    aside.current?.style.setProperty('--panel-w', `${c}px`);
    setInsetVar(c);
    setWidth(c);
    savePanelWidth(kind, c);
  };

  return (
    <aside ref={aside} className={`${className} resizable`} style={{ '--panel-w': `${width}px` } as CSSProperties} aria-label={label}>
      <div
        className={`resize-handle ${dragging ? 'active' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="패널 폭 조절 (←/→, 더블클릭 = 기본 폭)"
        aria-valuenow={width}
        aria-valuemin={320}
        aria-valuemax={Math.floor(viewport() * 0.75)}
        tabIndex={0}
        title="끌어서 폭 조절 · 더블클릭 = 기본 폭"
        onPointerDown={(e) => {
          e.preventDefault();
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          setDragging(true);
        }}
        onPointerMove={(e) => {
          if (dragging) preview(viewport() - e.clientX);
        }}
        onPointerUp={(e) => {
          if (!dragging) return;
          setDragging(false);
          commit(viewport() - e.clientX);
        }}
        onDoubleClick={() => commit(defaultPanelWidth(kind, viewport()))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') commit(live.current + PANEL_STEP);
          else if (e.key === 'ArrowRight') commit(live.current - PANEL_STEP);
          else return;
          e.preventDefault();
        }}
      />
      <PanelModeContext.Provider value={mode}>
        <div className={`panel-body mode-${mode}`}>{children}</div>
      </PanelModeContext.Provider>
    </aside>
  );
}
