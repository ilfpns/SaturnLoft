import { useEffect, useRef } from 'react';

/**
 * Esc로 닫히는 겹(서랍·대화 상자). Esc 한 번은 맨 위 겹 하나만 닫는다 —
 * 그 아래 겹이나 "다른 뷰에서 Esc → 오피스" 전역 단축키까지 같이 움직이지 않게.
 */
interface Layer {
  close: () => void;
  /** 입력칸에서 Esc를 누르면 먼저 입력칸만 벗어난다 (서랍 편집 중 실수로 닫지 않게) */
  blurInputsFirst: boolean;
}

const stack: Layer[] = [];
let installed = false;

const isTyping = (el: EventTarget | null) => {
  const e = el as HTMLElement | null;
  return !!e && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT');
};

/** 맨 위 겹을 닫는다. 처리했으면 true (이벤트는 여기서 끝난다) */
export function handleEscape(e: Pick<KeyboardEvent, 'key' | 'target' | 'preventDefault' | 'stopImmediatePropagation'>): boolean {
  if (e.key !== 'Escape') return false;
  const top = stack.at(-1);
  if (!top) return false;
  if (top.blurInputsFirst && isTyping(e.target)) {
    (e.target as HTMLElement).blur();
  } else top.close();
  e.preventDefault();
  e.stopImmediatePropagation();
  return true;
}

/** 겹 하나를 올린다. 돌려준 함수로 내린다 */
export function pushEscLayer(close: () => void, opts: { blurInputsFirst?: boolean } = {}): () => void {
  // window 캡처 단계: 다른 keydown 처리(전역 단축키·패널별 Esc)보다 먼저 받는다
  if (!installed && typeof window !== 'undefined') {
    window.addEventListener('keydown', (e) => void handleEscape(e), true);
    installed = true;
  }
  const layer: Layer = { close, blurInputsFirst: !!opts.blurInputsFirst };
  stack.push(layer);
  return () => {
    const i = stack.lastIndexOf(layer);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** 지금 열린 겹 수 (테스트용) */
export function escLayerCount(): number {
  return stack.length;
}

/** 이 컴포넌트가 떠 있는 동안 Esc 겹으로 등록한다 (onClose가 바뀌어도 순서는 그대로) */
export function useEscLayer(onClose: () => void, opts: { active?: boolean; blurInputsFirst?: boolean } = {}): void {
  const ref = useRef(onClose);
  ref.current = onClose;
  const active = opts.active ?? true;
  const blur = !!opts.blurInputsFirst;
  useEffect(() => {
    if (!active) return;
    return pushEscLayer(() => ref.current(), { blurInputsFirst: blur });
  }, [active, blur]);
}
