import { Children, cloneElement, createContext, Fragment, isValidElement, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { LucideIcon } from '../../universe/icons.tsx';
import { t } from '../../i18n/index.ts';

/**
 * A dashboard row whose neighbouring cards trade width through a 12 px gutter (brief-30 §20-2, §24-1). ≥ 1100 px only
 * (CSS hides the gutters and restacks below). Ratios are saved per row as fr arrays; the window size doesn't change them.
 * Drag: starts on a left-button pointerdown; window-level capture listeners; ends on pointerup / pointercancel /
 * lostpointercapture / window blur / any move with no button held. Width = start width + delta, applied once per frame.
 * Keyboard: ←/→ 16 px, Shift 48 px; Home / End or double-click = default ratios.
 */
export const GUTTER = 12;
/** a minimized card is a 56 px vertical strip (brief-30 §34-2) */
export const STRIP = 56;
const MIN_MS = 340;
const FADE_MS = 120;
const KEY_STEP = 16;
const KEY_STEP_BIG = 48;

export function loadRatios(key: string, n: number): number[] | null {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as unknown;
    if (Array.isArray(raw) && raw.length === n && raw.every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0)) return raw as number[];
  } catch {
    // no storage / bad value: defaults
  }
  return null;
}

function saveRatios(key: string, fr: readonly number[]) {
  try {
    localStorage.setItem(key, JSON.stringify(fr.map((x) => Math.round(x * 1000) / 1000)));
  } catch {
    // storage blocked: the ratios live for this page only
  }
}

/**
 * New widths after moving gutter `i` (between card i and i+1) by dx px: only those two cards change, each kept at
 * or above its minimum; the rest keep their width. Returned as fr (proportional to px, normalised to sum = n).
 */
export function resizePair(widths: readonly number[], mins: readonly number[], i: number, dx: number): number[] {
  const pair = widths[i]! + widths[i + 1]!;
  const left = Math.max(mins[i]!, Math.min(pair - mins[i + 1]!, widths[i]! + dx));
  const next = widths.map((w, k) => (k === i ? left : k === i + 1 ? pair - left : w));
  const sum = next.reduce((a, b) => a + b, 0) || 1;
  return next.map((w) => (w / sum) * next.length);
}

/** brief-30 §34-2: a card's minimize state, given to its header button */
const MinCtx = createContext<{ min: boolean; disabled: boolean; toggle: () => void } | null>(null);

/** the minimize / expand button in a card header (inside a ResizeRow) */
export function CardMin({ title }: { title: string }) {
  const c = useContext(MinCtx);
  if (!c) return null;
  return (
    <button
      type="button"
      className="dh-minbtn"
      aria-expanded={!c.min}
      aria-label={t(c.min ? 'dh.expand' : 'dh.minimize', { title })}
      title={t(c.min ? 'dh.expand' : 'dh.minimize', { title })}
      disabled={c.disabled}
      onClick={(e) => {
        e.stopPropagation();
        c.toggle();
      }}
    >
      <LucideIcon name={c.min ? 'maximize-2' : 'minimize-2'} size={14} />
    </button>
  );
}

function loadMin(key: string, n: number): boolean[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as unknown;
    if (Array.isArray(raw) && raw.length === n && raw.every((x) => typeof x === 'boolean') && raw.some((x) => !x)) return raw as boolean[];
  } catch {
    // no storage / bad value
  }
  return Array.from({ length: n }, () => false);
}

/**
 * Grid columns from state (brief-30 §20-2 fix, replaces the §34-2 sum-1 rule): open cards share the row by their stored
 * ratios, normalised over the OPEN cards to sum to 100. Once a card is held at its minimum the grid treats it as fixed
 * and spreads the rest by the remaining fr — a remainder below 1 (e.g. 0.68fr) would fill only 68 % of the free space
 * and leave the row's right side empty; with a sum of 100 that can't happen. Stored ratios stay as they are.
 */
export function template(fr: readonly number[], min: readonly boolean[], mins: readonly number[]): string {
  const open = fr.reduce((n, f, k) => (min[k] ? n : n + f), 0) || 1;
  return fr.map((f, k) => (min[k] ? `${STRIP}px` : `minmax(${mins[k]}px, ${Number(((f / open) * 100).toFixed(3))}fr)`)).join(` ${GUTTER}px `);
}

export function ResizeRow({ storageKey, minKey, mins, defaults, className = '', children }: { storageKey: string; minKey: string; mins: readonly number[]; defaults: readonly number[]; className?: string; children: ReactNode }) {
  const cards = Children.toArray(children);
  const [fr, setFr] = useState<number[]>(() => loadRatios(storageKey, cards.length) ?? [...defaults]);
  const [min, setMin] = useState<boolean[]>(() => loadMin(minKey, cards.length));
  const [fading, setFading] = useState<number[]>([]);
  const animating = useRef(false);
  /**
   * §34-2 fix 3: one way out of an animation, whatever happened (end, watchdog, resize, unmount / tab switch):
   * drop the frozen px tracks so the row is rebuilt from state (collapsed flags + ratios → minmax / fr)
   */
  const stopAnim = useRef<() => void>(() => undefined);
  const finishAnim = () => stopAnim.current();
  useEffect(() => {
    const onResize = () => finishAnim();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      finishAnim();
    };
  }, []);
  const saveMin = (next: boolean[]) => {
    try {
      localStorage.setItem(minKey, JSON.stringify(next));
    } catch {
      // storage blocked
    }
  };
  /**
   * brief-30 §34 fix: minimize / expand by interpolating the column widths in px every frame (340 ms ease-out) —
   * no scale, no inner FLIP. Collapsing fades the content out first; expanding fades it in after. Clicks wait.
   */
  const toggleMin = (k: number) => {
    if (animating.current) return;
    const cur = minRef.current;
    const next = cur.map((x, i) => (i === k ? !x : x));
    // a row is never fully collapsed: collapsing the last open card swaps — the nearest collapsed card on its left
    // (else right) opens, animated together (brief-30 §34-2 fix 2)
    let swap = -1;
    if (next.every(Boolean)) {
      for (let i = k - 1; i >= 0 && swap < 0; i--) if (cur[i]) swap = i;
      for (let i = k + 1; i < cur.length && swap < 0; i++) if (cur[i]) swap = i;
      if (swap < 0) return;
      next[swap] = false;
    }
    const el = row.current;
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!el || reduced || window.innerWidth < 1100) {
      setMin(next);
      saveMin(next);
      return;
    }
    animating.current = true;
    document.documentElement.classList.add('dh-minanim');
    const collapsing = next[k]!;
    let raf = 0;
    let fadeTimer = 0;
    let done = false;
    const watchdog = window.setTimeout(() => finishAnim(), (collapsing ? FADE_MS : 0) + MIN_MS + 250);
    stopAnim.current = () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      clearTimeout(fadeTimer);
      clearTimeout(watchdog);
      if (row.current) row.current.style.gridTemplateColumns = '';
      animating.current = false;
      document.documentElement.classList.remove('dh-minanim');
      // an interrupted collapse still lands in its end state
      if (minRef.current.some((x, i) => x !== next[i])) {
        setMin(next);
        saveMin(next);
      }
      setFading([]);
      stopAnim.current = () => undefined;
    };
    const run = () => {
      if (done) return;
      const w0 = widths();
      // measure the end state in the same frame (no paint in between), then start from the old widths
      const target = template(frRef.current, next, mins);
      el.style.gridTemplateColumns = target;
      const w1 = widths();
      const px = (w: number[]) => w.map((x) => `${x.toFixed(2)}px`).join(` ${GUTTER}px `);
      el.style.gridTemplateColumns = px(w0);
      flushSync(() => {
        setMin(next);
        // cards that open keep their content hidden until they're wide again
        setFading([...(collapsing ? [] : [k]), ...(swap >= 0 ? [swap] : [])]);
      });
      saveMin(next);
      const t0 = performance.now();
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / MIN_MS);
        const e = 1 - Math.pow(1 - p, 3);
        el.style.gridTemplateColumns = px(w0.map((a, i) => a + (w1[i]! - a) * e));
        if (p < 1) {
          raf = requestAnimationFrame(step);
          return;
        }
        finishAnim();
      };
      raf = requestAnimationFrame(step);
    };
    if (collapsing) {
      // fade the content out first, then narrow
      setFading([k]);
      fadeTimer = window.setTimeout(run, FADE_MS);
    } else run();
  };
  const row = useRef<HTMLDivElement>(null);
  const widths = useCallback(() => [...(row.current?.querySelectorAll<HTMLElement>(':scope > .dh-card') ?? [])].map((el) => el.getBoundingClientRect().width), []);
  const minRef = useRef(min);
  minRef.current = min;
  const reset = () => {
    setFr([...defaults]);
    saveRatios(storageKey, defaults);
  };
  // keep the saved value in step with the state (drag end / keys)
  const frRef = useRef(fr);
  frRef.current = fr;
  useEffect(() => () => document.documentElement.classList.remove('dh-resizing'), []);

  /** minimized cards keep their saved share (their strip width says nothing about it) */
  const keepMin = (next: number[]) => next.map((f, k) => (minRef.current[k] ? (frRef.current[k] ?? f) : f));
  const onPointerDown = (i: number) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || minRef.current[i] || minRef.current[i + 1]) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const w0 = widths();
    if (w0.length !== cards.length) return;
    const x0 = e.clientX;
    let dx = 0;
    let raf = 0;
    const id = e.pointerId;
    try {
      handle.setPointerCapture(id);
    } catch {
      // capture not available: the window listeners still catch the release
    }
    document.documentElement.classList.add('dh-resizing');
    // §20-2 fix: dragging past the window edge must not scroll the page sideways (the left card would look cut)
    const scroller = handle.closest<HTMLElement>('.view');
    const holdX = () => {
      if (scroller && scroller.scrollLeft !== 0) scroller.scrollLeft = 0;
    };
    const apply = () => {
      raf = 0;
      setFr(keepMin(resizePair(w0, mins, i, dx)));
      holdX();
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (ev.buttons === 0) return end();
      dx = ev.clientX - x0;
      holdX();
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId === id) end();
    };
    function end() {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', end);
      handle.removeEventListener('lostpointercapture', end);
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
        // the last movement still counts — it happened before the release
        frRef.current = keepMin(resizePair(w0, mins, i, dx));
        setFr(frRef.current);
      }
      try {
        if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
      } catch {
        // already released
      }
      document.documentElement.classList.remove('dh-resizing');
      saveRatios(storageKey, frRef.current);
    }
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', end);
    handle.addEventListener('lostpointercapture', end);
  };

  const onKey = (i: number) => (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      return reset();
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const w = widths();
    if (w.length !== cards.length) return;
    const step = (e.shiftKey ? KEY_STEP_BIG : KEY_STEP) * (e.key === 'ArrowLeft' ? -1 : 1);
    if (minRef.current[i] || minRef.current[i + 1]) return;
    const next = keepMin(resizePair(w, mins, i, step));
    setFr(next);
    saveRatios(storageKey, next);
  };

  const cols = template(fr, min, mins);
  const expanded = min.filter((x) => !x).length;
  return (
    <div ref={row} className={`dh-rrow ${className}`} style={{ '--cols': cols } as CSSProperties}>
      {cards.map((c, k) => (
        <Fragment key={k}>
          {k > 0 && (
            <div
              className={`dh-gutter ${min[k - 1] || min[k] ? 'off' : ''}`}
              role="separator"
              aria-orientation="vertical"
              tabIndex={0}
              aria-label={t('dh.resize')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round((fr[k - 1]! / (fr[k - 1]! + fr[k]!)) * 100)}
              onPointerDown={onPointerDown(k - 1)}
              onKeyDown={onKey(k - 1)}
              onDoubleClick={reset}
            />
          )}
          <MinCtx.Provider value={{ min: !!min[k], disabled: !min[k] && expanded <= 1 && !min.some(Boolean), toggle: () => toggleMin(k) }}>
            {isValidElement(c) && (min[k] || fading.includes(k))
              ? cloneElement(c as ReactElement<{ className?: string; onClick?: (e: ReactMouseEvent) => void }>, {
                  className: `${(c as ReactElement<{ className?: string }>).props.className ?? ''}${min[k] ? ' dh-min' : ''}${fading.includes(k) ? ' dh-fading' : ''}`,
                  // the whole strip expands it
                  ...(min[k] ? { onClick: () => toggleMin(k) } : {}),
                })
              : c}
          </MinCtx.Provider>
        </Fragment>
      ))}
    </div>
  );
}
