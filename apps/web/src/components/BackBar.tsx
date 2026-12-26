import type { ReactNode } from 'react';
import { useStore } from '../store.ts';

/** 각 뷰 좌상단: "← 오피스로" + 제목 + 오른쪽 부가 요소 */
export function BackBar({ title, children }: { title: string; children?: ReactNode }) {
  const setView = useStore((s) => s.setView);
  return (
    <div className="backbar">
      <button className="back" onClick={() => setView('office')} title="오피스로 (Esc)">
        ← 오피스로
      </button>
      <h1 className="view-title">{title}</h1>
      <div className="backbar-extra">{children}</div>
    </div>
  );
}
