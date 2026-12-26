import { useEffect, useRef } from 'react';
import { useStore } from '../store.ts';
import { OfficeScene } from './OfficeScene.ts';
import { pickMainAgent } from '../control.ts';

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
        const push = (s: ReturnType<typeof useStore.getState>) =>
          scene.setInput({
            agents: s.agents,
            firstSeen: s.firstSeen,
            selectedAgentId: s.selectedAgentId,
            mainId: pickMainAgent(s.agents, s.mainPinned),
          });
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

  return <div ref={host} className="office" style={{ visibility: active ? 'visible' : 'hidden' }} />;
}
