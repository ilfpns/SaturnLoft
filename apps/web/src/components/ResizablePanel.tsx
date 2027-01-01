import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useStore } from '../store.ts';
import { clampPanelWidth, defaultPanelWidth, panelWidthFor, PANEL_STEP, savePanelWidth, storedPanelWidth, type PanelKind } from '../panel.ts';
import { panelMode, type PanelMode } from '../panelLayout.ts';
import { t } from '../i18n/index.ts';
import { useEnterPhase, useSwapMotion } from '../presence.ts';
import { usePresenceCtx } from './Presence.tsx';
import { useMedia } from '../hooks.ts';
import { pushTrap, trapTab } from '../focusTrap.ts';

const viewport = () => window.innerWidth;
/** 이만큼(px) 움직여야 드래그로 본다 — 더블클릭의 첫 클릭이 폭을 바꾸지 않게 */
const DRAG_THRESHOLD = 3;
/** 이 폭 이하에서는 패널이 화면 전체 시트 (styles.css ≤700 규칙과 같은 경계) — 머리 줄 위에 덮고 Tab을 가둔다 */
export const SHEET_QUERY = '(max-width: 700px)';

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
 * Presence 안에 두면 열기·닫기 움직임(data-state)과 내용 바꿈을 맡는다 (brief-12).
 */
export function ResizablePanel({ kind, className, label, children }: { kind: PanelKind; className: string; label: string; children: ReactNode }) {
  // the width the user wants (saved drag / keys), or null = the default for the window; what shows is that, fitted (qa-38 A5)
  const wanted = useRef<number | null>(storedPanelWidth(kind));
  const [width, setWidth] = useState(() => panelWidthFor(wanted.current, kind, viewport()));
  const [mode, setMode] = useState<PanelMode>(() => panelMode(width));
  const [dragging, setDragging] = useState(false);
  const setPanelInset = useStore((s) => s.setPanelInset);
  const aside = useRef<HTMLElement>(null);
  const live = useRef(width);
  const frame = useRef(0);
  /** 드래그 시작점 (포인터 x, 그때 폭) — 움직인 만큼만 바꾼다 (그냥 클릭하면 폭 그대로) */
  const start = useRef<{ x: number; w: number } | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const sheet = useMedia(SHEET_QUERY);
  // 열고 닫기 (brief-12): Presence 안이면 닫는 동안 남아 있다. 이미 열린 껍데기에 붙으면(관제 ↔ 에이전트) 내용만 바꾼다
  const presence = usePresenceCtx();
  const closing = presence?.state === 'closing';
  // 시트인 동안 덫으로 올린다 — 시트에서 연 대화 상자(포털)는 나중에 올라가 Tab을 가져간다 (qa-14 N1).
  // 시트는 늘 가장 바깥 덫: 대화 상자가 열린 채 좁아져 시트가 되면 그 밑에 깐다 (sec-14 S14-1)
  useEffect(() => {
    const el = aside.current;
    if (!sheet || closing || !el) return;
    return pushTrap(el, { under: true });
  }, [sheet, closing]);
  const enter = useEnterPhase(closing, presence?.entered ? 'swap' : 'enter');
  // 열린 채 다른 에이전트로: 껍데기는 그대로, 내용만 (brief-12 §3-2)
  useSwapMotion(body, presence?.swapKey, { onMount: enter === 'swap' });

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

  // 열리면 패널 자체(tabindex -1, 테두리 없음)로 포커스 — 제목에 초점 테두리가 생기지 않게.
  // 닫히면(닫기 애니메이션 시작 때) 연 버튼(캔버스 위 버튼·표 줄 등)으로 되돌린다
  const restoreFocus = useRef<(() => void) | null>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const el = aside.current;
    el?.focus({ preventScroll: true });
    const restore = () => {
      restoreFocus.current = null;
      // 다른 곳으로 이미 포커스가 갔으면(입력 등) 건드리지 않는다
      const now = document.activeElement;
      const lost = !now || now === document.body || !now.isConnected || !!el?.contains(now);
      if (lost && opener?.isConnected) opener.focus({ preventScroll: true });
    };
    restoreFocus.current = restore;
    return () => restoreFocus.current?.();
  }, []);
  useEffect(() => {
    if (closing) restoreFocus.current?.();
  }, [closing]);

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
    const onResize = () => setWidth(panelWidthFor(wanted.current, kind, viewport()));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  /** 드래그 중: rAF로 한 프레임에 한 번 CSS 변수만 */
  const preview = (w: number) => {
    live.current = clampPanelWidth(w, viewport(), kind);
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      aside.current?.style.setProperty('--panel-w', `${live.current}px`);
      setInsetVar(live.current);
    });
  };
  /** keep = only put the preview back (a click without a drag): the wanted width stays as it was */
  const commit = (w: number, keep = false) => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    const c = clampPanelWidth(w, viewport(), kind);
    aside.current?.style.setProperty('--panel-w', `${c}px`);
    setInsetVar(c);
    setWidth(c);
    if (keep) return;
    wanted.current = c;
    savePanelWidth(kind, c);
  };

  return (
    <aside
      ref={aside}
      tabIndex={-1}
      className={`${className} resizable`}
      style={{ '--panel-w': `${width}px` } as CSSProperties}
      aria-label={label}
      // 시트일 때는 뒤(머리 줄·정거장)를 덮는 대화 상자 — 닫기는 머리의 ✕ 버튼과 Esc
      role={sheet ? 'dialog' : undefined}
      aria-modal={sheet ? true : undefined}
      onKeyDown={
        sheet
          ? (e) => {
              // 포털(대화 상자)에서 React 트리를 따라 올라온 키는 시트 것이 아니다
              if (e.target instanceof Node && e.currentTarget.contains(e.target)) trapTab(e.currentTarget, e.nativeEvent);
            }
          : undefined
      }
      data-state={presence?.state ?? 'open'}
      data-enter={enter}
      inert={closing}
      onAnimationEnd={presence?.onAnimationEnd}
    >
      <div
        className={`resize-handle ${dragging ? 'active' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label={t('panel.resizeLabel')}
        aria-valuenow={width}
        aria-valuemin={320}
        aria-valuemax={clampPanelWidth(1e6, viewport(), kind)}
        tabIndex={0}
        title={t('panel.resizeTitle')}
        onPointerDown={(e) => {
          e.preventDefault();
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          start.current = { x: e.clientX, w: live.current };
          setDragging(true);
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (s && Math.abs(e.clientX - s.x) >= DRAG_THRESHOLD) preview(s.w + s.x - e.clientX);
        }}
        onPointerUp={(e) => {
          const s = start.current;
          if (!s) return;
          start.current = null;
          setDragging(false);
          if (Math.abs(e.clientX - s.x) >= DRAG_THRESHOLD) commit(s.w + s.x - e.clientX);
          else if (frame.current || live.current !== width) commit(width, true); // 미리보기만 하고 제자리로
        }}
        onPointerCancel={() => {
          if (!start.current) return;
          start.current = null;
          setDragging(false);
          commit(width, true);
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
        {/* 스크롤은 안쪽에서 — 핸들(왼쪽 가장자리 밖 4px)이 잘리지 않게 aside는 overflow를 두지 않는다 */}
        <div className="panel-scroll">
          <div ref={body} className={`panel-body mode-${mode}`}>
            {children}
          </div>
        </div>
      </PanelModeContext.Provider>
    </aside>
  );
}
