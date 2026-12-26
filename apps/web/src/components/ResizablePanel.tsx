import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useStore } from '../store.ts';
import { clampPanelWidth, defaultPanelWidth, loadPanelWidth, PANEL_STEP, savePanelWidth, type PanelKind } from '../panel.ts';

const viewport = () => window.innerWidth;

/**
 * 오른쪽 패널: 왼쪽 가장자리 핸들을 끌어 폭 조절 (최소 320px, 최대 화면 75%).
 * 더블클릭 = 기본 폭, 핸들에 포커스 후 ←/→ = 16px씩. 폭은 패널 종류별로 기억한다.
 * 열려 있는 동안 오피스 캔버스가 패널 폭만큼 비켜 선다 (panelInset).
 */
export function ResizablePanel({ kind, className, label, children }: { kind: PanelKind; className: string; label: string; children: ReactNode }) {
  const [width, setWidth] = useState(() => loadPanelWidth(kind, viewport()));
  const [dragging, setDragging] = useState(false);
  const setPanelInset = useStore((s) => s.setPanelInset);
  const frame = useRef(0);
  const pending = useRef(width);

  // 캔버스에 폭 알리기 (드래그 중에는 rAF로 한 프레임에 한 번)
  useEffect(() => {
    setPanelInset(width);
  }, [width, setPanelInset]);
  useEffect(() => () => setPanelInset(0), [setPanelInset]);

  // 창 크기가 바뀌면 다시 범위 안으로
  useEffect(() => {
    const onResize = () => setWidth((w) => clampPanelWidth(w, viewport()));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const apply = (w: number, save: boolean) => {
    const c = clampPanelWidth(w, viewport());
    pending.current = c;
    if (!frame.current) {
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        setWidth(pending.current);
      });
    }
    if (save) savePanelWidth(kind, c);
  };

  return (
    <aside className={`${className} resizable`} style={{ width }} aria-label={label}>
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
          if (!dragging) return;
          // 패널은 화면 오른쪽 끝에 붙어 있다
          apply(viewport() - e.clientX, false);
        }}
        onPointerUp={(e) => {
          if (!dragging) return;
          setDragging(false);
          apply(viewport() - e.clientX, true);
        }}
        onDoubleClick={() => apply(defaultPanelWidth(kind, viewport()), true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') apply(width + PANEL_STEP, true);
          else if (e.key === 'ArrowRight') apply(width - PANEL_STEP, true);
          else return;
          e.preventDefault();
        }}
      />
      {children}
    </aside>
  );
}
