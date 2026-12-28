import { useEffect, useLayoutEffect, useReducer, useRef, useState, type AnimationEvent, type RefObject } from 'react';

/**
 * 열고 닫기 움직임 (brief-12 §3-6): 조건부 렌더로 바로 사라지지 않게, 닫기 애니메이션이 끝날 때까지 남겨 둔다.
 * 상태: open(열림·들어오는 중) → closing(나가는 중) → gone(내림).
 * closing은 animationend 또는 안전 타임아웃(400ms) 뒤 gone. 닫는 중에 다시 열면 바로 open (깜빡임 없이).
 */
export type PresenceState = 'open' | 'closing';
export type PresencePhase = PresenceState | 'gone';

/** 나가는 애니메이션이 끝나지 않아도(탭이 숨겨짐·animation:none 등) 이만큼 뒤에는 내린다 */
export const PRESENCE_TIMEOUT_MS = 400;

export interface PresenceTimers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (id: unknown) => void;
}

const realTimers: PresenceTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/** React 없이 도는 상태 기계 — 시간 동작을 테스트로 고정한다 */
export class PresenceController {
  phase: PresencePhase;
  private timer: unknown = null;
  constructor(
    show: boolean,
    private readonly onChange: (phase: PresencePhase) => void,
    private readonly timeout = PRESENCE_TIMEOUT_MS,
    private readonly timers: PresenceTimers = realTimers,
  ) {
    this.phase = show ? 'open' : 'gone';
  }
  private go(phase: PresencePhase) {
    if (this.phase === phase) return;
    this.phase = phase;
    this.onChange(phase);
  }
  private stopTimer() {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }
  /** 열기 (닫는 중이면 바로 되돌린다) */
  show() {
    this.stopTimer();
    this.go('open');
  }
  /** 닫기. animate=false면 바로 내린다 (다른 뷰로 넘어갈 때 등) */
  hide(animate = true) {
    if (this.phase === 'gone') return;
    if (!animate) {
      this.stopTimer();
      this.go('gone');
      return;
    }
    if (this.phase === 'closing') return;
    this.go('closing');
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.done();
    }, this.timeout);
  }
  /** 나가는 애니메이션이 끝났다 (animationend). 열려 있을 때 들어오는 애니메이션 끝은 무시 */
  done() {
    if (this.phase !== 'closing') return;
    this.stopTimer();
    this.go('gone');
  }
  dispose() {
    this.stopTimer();
  }
}

export interface Presence {
  /** 그려야 하나 (열림 + 나가는 중) */
  mounted: boolean;
  state: PresenceState;
  /** 움직이는 요소에 붙인다 — 자식에서 번진 애니메이션(계단식 등장 등)은 무시 */
  onAnimationEnd: (e: AnimationEvent<Element>) => void;
}

/**
 * show가 false가 돼도 닫기 애니메이션 동안 mounted를 유지한다.
 * animateExit=false면 바로 내린다.
 */
export function usePresence(show: boolean, opts: { animateExit?: boolean; timeout?: number } = {}): Presence {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [ctl] = useState(() => new PresenceController(show, () => rerender(), opts.timeout));
  const animateExit = opts.animateExit ?? true;
  // 렌더 중에 바로 반영: 닫힐 때 한 프레임이라도 내려갔다 다시 올라오지 않게 (layout effect는 그린 뒤라 늦다)
  if (show && ctl.phase !== 'open') ctl.phase = 'open';
  useLayoutEffect(() => {
    if (show) ctl.show();
    else ctl.hide(animateExit);
  }, [show, animateExit, ctl]);
  useEffect(() => () => ctl.dispose(), [ctl]);
  const ref = useRef(ctl);
  ref.current = ctl;
  return {
    mounted: show || ctl.phase !== 'gone',
    state: show || ctl.phase === 'open' ? 'open' : 'closing',
    onAnimationEnd: (e) => {
      if (e.target === e.currentTarget) ref.current.done();
    },
  };
}

/** 사용자가 움직임 줄이기를 켰나 (JS로 움직이는 곳만 — 나머지는 CSS @media가 맡는다) */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 열린 채 내용만 바뀔 때 (brief-12 §3-2): opacity 0 / translateX(8px) → 제자리, 220ms */
const SWAP_FRAMES: Keyframe[] = [
  { opacity: 0, transform: 'translateX(8px)' },
  { opacity: 1, transform: 'none' },
];
const SWAP_OPTS: KeyframeAnimationOptions = { duration: 220, easing: 'cubic-bezier(.16, 1, .3, 1)' };

/**
 * key가 바뀔 때마다 ref 요소(내용)를 살짝 미끄러져 바뀌게 한다. 껍데기는 그대로.
 * onMount = 처음 그릴 때도 (다른 패널 자리에 붙은 경우). 움직임 줄이기면 하지 않는다
 */
export function useSwapMotion(ref: RefObject<HTMLElement | null>, key: unknown, opts: { onMount?: boolean; children?: boolean } = {}): void {
  // 이전 key와 비교 (개발 모드 StrictMode가 효과를 두 번 돌려도 한 번만 움직인다)
  const prev = useRef<{ key: unknown } | null>(null);
  useLayoutEffect(() => {
    const run = prev.current ? prev.current.key !== key : !!opts.onMount;
    prev.current = { key };
    const el = ref.current;
    if (!run || !el || prefersReducedMotion() || typeof el.animate !== 'function') return;
    // children = 껍데기가 곧 ref 요소일 때(작업 상세) 안쪽 블록만 움직인다
    for (const n of opts.children ? [...el.children] : [el]) n.animate(SWAP_FRAMES, SWAP_OPTS);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** 닫는 중 복제본 표시 (스크린 리더·클릭·중복 검사에서 빼는 표시) */
export const GHOST_CLASS = 'exit-ghost';

/**
 * 부모가 조건부 렌더로 바로 내리는 대화 상자용 (brief-12 §3-3): 내려가는 순간 DOM을 복제해 같은 자리에 두고
 * data-state="closing" 애니메이션이 끝나면 지운다. 닫는 길(✕·Esc·덮개·취소·부모가 닫음)이 몇 개든 한 곳에서 처리된다.
 * 복제본은 inert·aria-hidden — 누를 수 없고 읽히지 않는다.
 */
export function useExitGhost(ref: RefObject<HTMLElement | null>, timeout = PRESENCE_TIMEOUT_MS): void {
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.parentNode;
    if (!el || !parent) return;
    // 내리는 순간(레이아웃 정리 단계)에는 아직 붙어 있다 — 스크롤 위치를 그때 읽어 복제본에 옮긴다
    return () => {
      if (!parent.isConnected) return;
      const scrolls = [el, ...el.querySelectorAll<HTMLElement>('*')].map((n) => n.scrollTop);
      const ghost = el.cloneNode(true) as HTMLElement;
      ghost.classList.add(GHOST_CLASS);
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      ghost.removeAttribute('id');
      for (const n of ghost.querySelectorAll('[id]')) n.removeAttribute('id');
      for (const n of [ghost, ...ghost.querySelectorAll('[data-state]')]) n.setAttribute('data-state', 'closing');
      // 커밋이 끝난 뒤에도 붙어 있으면 진짜로 내려간 게 아니다 (개발 모드 StrictMode의 가짜 내림)
      queueMicrotask(() => {
        if (el.isConnected || !parent.isConnected) return;
        parent.appendChild(ghost);
        const nodes = [ghost, ...ghost.querySelectorAll<HTMLElement>('*')];
        scrolls.forEach((top, i) => {
          if (top && nodes[i]) nodes[i].scrollTop = top;
        });
        const remove = () => ghost.remove();
        ghost.addEventListener('animationend', (e) => e.target === ghost && remove());
        setTimeout(remove, timeout);
      });
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}

/** 처음 열 때 내용 계단식 등장이 끝나는 시간 (60 + 5×35 + 300ms) — 그 뒤 새로 붙는 블록은 떠오르지 않는다 */
export const ENTER_MS = 560;
export type EnterPhase = 'enter' | 'swap' | 'idle';

/**
 * 패널 껍데기 들어오기 단계 (data-enter): enter(미끄러져 들어옴 + 계단식) → idle.
 * swap = 이미 열린 자리에 붙음 (껍데기는 움직이지 않는다). 닫는 중에 다시 열리면 다시 enter
 */
export function useEnterPhase(closing: boolean, initial: EnterPhase = 'enter'): EnterPhase {
  const [phase, setPhase] = useState<EnterPhase>(initial);
  useEffect(() => {
    if (phase !== 'enter' || closing) return;
    const timer = setTimeout(() => setPhase('idle'), ENTER_MS);
    return () => clearTimeout(timer);
  }, [phase, closing]);
  // 그리기 전에 — 닫히다 멈춘 모습이 한 프레임도 보이지 않게
  const wasClosing = useRef(false);
  useLayoutEffect(() => {
    if (wasClosing.current && !closing) setPhase('enter');
    wasClosing.current = closing;
  }, [closing]);
  return phase;
}
