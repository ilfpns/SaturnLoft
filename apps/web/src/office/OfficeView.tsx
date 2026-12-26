import { useEffect, useRef } from 'react';
import { useStore } from '../store.ts';
import { OfficeScene } from './OfficeScene.ts';
import { pickMainAgent } from '../control.ts';
import { agentsInOffice } from '../offices.ts';

const FONT_WAIT_MS = 1500;

/** 픽셀 폰트가 준비될 때까지 잠깐 기다린다 (없으면 대체 글꼴로 진행). */
function waitForFont(): Promise<void> {
  if (!('fonts' in document)) return Promise.resolve();
  return Promise.race([
    document.fonts.load('10px Silkscreen').then(() => undefined, () => undefined),
    new Promise<void>((r) => setTimeout(r, FONT_WAIT_MS)),
  ]);
}

export function OfficeView({ active }: { active: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<OfficeScene | null>(null);

  useEffect(() => {
    const el = host.current!;
    const { select, setView } = useStore.getState();
    const scene = new OfficeScene(el, { onSelect: (id) => select(id), onView: (v) => setView(v) });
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
        let scoped: ReturnType<typeof agentsInOffice> = {};
        const push = (s: ReturnType<typeof useStore.getState>) => {
          if (s.agents !== lastAll || s.officeId !== lastOffice) {
            lastAll = s.agents;
            lastOffice = s.officeId;
            scoped = s.officeId ? agentsInOffice(s.agents, s.officeId) : {};
          }
          scene.setInput({
            agents: scoped,
            firstSeen: s.firstSeen,
            selectedAgentId: s.selectedAgentId,
            mainId: pickMainAgent(scoped, s.mainPinned),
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

  // 오른쪽 패널이 열려 있으면 캔버스가 남은 폭에 맞춰 줄어든다 (ResizeObserver가 다시 배치).
  // 폭은 ResizablePanel이 CSS 변수(--panel-inset)로 직접 바꾼다 → 드래그 중 React 리렌더 없음
  return <div ref={host} className="office" style={{ visibility: active ? 'visible' : 'hidden', right: active ? 'var(--panel-inset, 0px)' : 0 }} />;
}
