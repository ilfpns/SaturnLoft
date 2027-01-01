import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { t, useLang } from '../i18n/index.ts';
import { useMedia } from '../hooks.ts';
import { useEscLayer } from '../escape.ts';
import { pushTrap, trapTab } from '../focusTrap.ts';
import { useStore } from '../store.ts';
import { CUT_PAD, holeOfPart, morphHoles, NARROW_MAX, placeBubble, unionHoles, type Hole, type Placement, type Rect } from './engine.ts';
import { resolveTarget, type TargetShape } from './targets.ts';
import { toSystem, tourSteps, type Glyph } from './steps.ts';
import { useTour } from './store.ts';
import './tour.css';

/** how long a step waits for its target to appear after `prepare` (a view switch, a panel opening) */
const FIND_MS = 900;
/** prototype timings: the hole morphs in 320 ms; a screen change waits a 260 ms beat, a step on the same screen 140 ms */
const MORPH_MS = 320;
const VIEW_BEAT_MS = 260;
const STEP_BEAT_MS = 140;
const SHOW_AFTER_MS = 380;

/** the parts of the app the tour makes inert while it runs (prototype: `app.inert = true`) */
const APP_PARTS = '.app > .rail, .app > .head, .app > main.main, .app > .tabbar, .app > .skip-link';

interface Found {
  shape: TargetShape | null;
  alt: number;
}

const near = (a: Rect | null | undefined, b: Rect | null | undefined) =>
  !!a && !!b && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;
/** same parts, same places (nothing moved) */
const sameParts = (a: TargetShape | null | undefined, b: TargetShape | null | undefined) =>
  !!a && !!b && a.parts.length === b.parts.length && a.parts.every((p, k) => near(p.rect, b.parts[k]!.rect));

/**
 * Guided tour over the real app (onb-4; look, motion and copy aligned to the approved prototype
 * `.herdr/design/tour/proto.html` in onb-5): an SVG mask dims everything except one hole that is tweened from target to
 * target, a ring that pulses twice, and a speech bubble with a pixel arrow. The app is inert while it runs; a click on
 * the dim, → or Next moves on; ← / Back goes back; Esc / Skip ends. Focus sits on the bubble title, Tab stays in the bubble.
 */
export function TourLayer() {
  const active = useTour((s) => s.active);
  if (!active) return null;
  return <TourRun />;
}

function TourRun() {
  useLang();
  const step = useTour((s) => s.step);
  const narrow = useMedia(`(max-width: ${NARROW_MAX}px)`);
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  // an app with no agents drops the stops that need one (prototype "empty app"); decided once per run
  const [empty] = useState(() => Object.keys(useStore.getState().agents).length === 0);
  // a phone layout drops the stops it can't show (qa-29 N8); also decided once per run so the count stays put
  const [phone] = useState(() => window.innerWidth <= NARROW_MAX);
  const steps = tourSteps(empty, phone);
  const i = Math.min(step, steps.length - 1);
  const s = steps[i]!;
  const [found, setFound] = useState<Found | null>(null);
  // the holes as drawn (one per element, hugging its shape — design update); a morph tweens them index to index
  const [holes, setHoles] = useState<Hole[]>([]);
  // the step whose bubble may show (never stale: a new step hides the bubble in the same render)
  const [shownFor, setShownFor] = useState(-1);
  const showBubble = shownFor === i;
  const [size, setSize] = useState({ w: 300, h: 180 });
  const [vp, setVp] = useState({ w: window.innerWidth, h: window.innerHeight });
  const bubble = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const holesNow = useRef<Hole[]>([]);
  const tween = useRef(0);
  const prevScreen = useRef<string | null>(null);
  const opener = useRef<Element | null>(document.activeElement);

  const stop = (closed: 'done' | 'skipped') => {
    useTour.getState().stop(closed);
    // back where the tour began: the Universe, no panel (prototype `end`)
    if (useStore.getState().view === 'graph') toSystem();
    else if (useStore.getState().selectedAgentId) useStore.getState().select(null);
    const el = opener.current as HTMLElement | null;
    if (el?.isConnected) el.focus?.();
  };
  const move = (dir: 1 | -1) => {
    const n = i + dir;
    if (n < 0) return;
    if (n >= steps.length) return stop('done');
    useTour.getState().go(n);
  };
  useEscLayer(() => stop('skipped'), { active: true });

  // the app underneath can't be used while the tour runs
  useEffect(() => {
    const parts = [...document.querySelectorAll<HTMLElement>(APP_PARTS)];
    for (const el of parts) el.inert = true;
    return () => {
      for (const el of parts) el.inert = false;
    };
  }, []);

  // morph the holes (SVG attributes don't transition: tween them, 320 ms ease-out; reduced motion jumps).
  // Extra holes grow from (or shrink into) the center of the first one
  const morphTo = (to: Hole[]) => {
    cancelAnimationFrame(tween.current);
    tween.current = 0;
    const from = holesNow.current.length ? holesNow.current : to.map((h) => ({ x: h.x + h.w / 2, y: h.y + h.h / 2, w: 0, h: 0, r: 0 }));
    if (!to.length || reduced) {
      holesNow.current = to;
      setHoles(to);
      return;
    }
    const t0 = performance.now();
    const frame = (now: number) => {
      const k = Math.min(1, (now - t0) / MORPH_MS);
      const hs = k < 1 ? morphHoles(from, to, k) : to;
      holesNow.current = hs;
      setHoles(hs);
      tween.current = k < 1 ? requestAnimationFrame(frame) : 0;
    };
    tween.current = requestAnimationFrame(frame);
  };
  useEffect(() => () => cancelAnimationFrame(tween.current), []);

  const holesOf = (f: Found | null): Hole[] => {
    if (!f?.shape) return [];
    const pad = s.targets[f.alt]?.pad ?? 4;
    return f.shape.parts.map((p) => holeOfPart(p, pad));
  };

  // a step: prepare → (screen change: a 260 ms beat, else 140 ms) → find the target → morph → bubble after 380 ms
  useEffect(() => {
    let live = true;
    const changing = prevScreen.current !== null && s.screen !== 'any' && prevScreen.current !== s.screen;
    if (s.screen !== 'any') prevScreen.current = s.screen;
    s.prepare?.();
    const started = performance.now();
    const look = () => {
      if (!live) return;
      const r = resolveTarget(s.targets);
      if (r || performance.now() - started > FIND_MS) {
        const f: Found = { shape: r?.shape ?? null, alt: r?.alt ?? -1 };
        setFound(f);
        morphTo(holesOf(f));
        window.setTimeout(() => live && setShownFor(i), reduced ? 0 : f.shape ? SHOW_AFTER_MS : STEP_BEAT_MS);
        return;
      }
      requestAnimationFrame(look);
    };
    const kick = window.setTimeout(() => requestAnimationFrame(look), reduced ? 0 : changing ? VIEW_BEAT_MS : STEP_BEAT_MS);
    return () => {
      live = false;
      clearTimeout(kick);
    };
  }, [i]); // eslint-disable-line react-hooks/exhaustive-deps

  // follow the target if it moves (a panel slides in, the window resizes); never fights a running morph
  useEffect(() => {
    if (!found?.shape) return;
    let raf = 0;
    const tick = () => {
      const r = resolveTarget(s.targets);
      if (r && !tween.current && !sameParts(r.shape, found.shape)) {
        const f = { shape: r.shape, alt: r.alt };
        setFound(f);
        const hs = holesOf(f);
        holesNow.current = hs;
        setHoles(hs);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [found, s]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const on = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);

  // measure the bubble (its height depends on the text) — placement needs it
  useLayoutEffect(() => {
    const el = bubble.current;
    if (!el) return;
    if (el.offsetWidth !== size.w || el.offsetHeight !== size.h) setSize({ w: el.offsetWidth, h: el.offsetHeight });
  });

  // focus: the bubble title when it appears; Tab stays in the bubble; → / ← move (prototype keys)
  useEffect(() => {
    if (showBubble) title.current?.focus({ preventScroll: true });
  }, [showBubble]);
  useEffect(() => {
    const el = bubble.current;
    if (!el) return;
    const pop = pushTrap(el);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') trapTab(el, e);
      else if (e.key === 'ArrowRight' && !e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        move(1);
      } else if (e.key === 'ArrowLeft' && !e.altKey && !e.metaKey && !e.ctrlKey && i > 0) {
        e.preventDefault();
        move(-1);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      pop();
      document.removeEventListener('keydown', onKey, true);
    };
  }, [i]); // eslint-disable-line react-hooks/exhaustive-deps

  const final = holesOf(found);
  // placement: the union of the final holes (not a frame of the morph); the arrow aims at the first one (the planet, not
  // its tag). The holes already include their padding
  const all = unionHoles(final);
  const target = all ? { x: all.x + CUT_PAD, y: all.y + CUT_PAD, w: all.w - CUT_PAD * 2, h: all.h - CUT_PAD * 2 } : null;
  const aim = final[0];
  const place: Placement = placeBubble(target, size, vp, { narrow, ...(found?.shape?.avoid ? { avoid: found.shape.avoid } : {}), ...(aim ? { aim } : {}) });
  const useEmpty = empty && !!s.empty;
  const titleKey = useEmpty ? s.empty!.title : s.title;
  const bodyKey = useEmpty
    ? s.empty!.body
    : found && !found.shape
      ? phone && s.phoneMissing
        ? s.phoneMissing
        : s.missing
      : s.when && found?.shape && document.querySelector(s.when.has)
        ? s.when.body
        : phone && s.phoneBody
          ? s.phoneBody
          : s.body;
  const last = i === steps.length - 1;
  const n = steps.length;

  return (
    <div className={`tour ${reduced ? 'tour-reduced' : ''}`} data-narrow={narrow || undefined}>
      {/* one dim: an SVG mask with one hole per element; each hole gets a white edge + green glow stroke in its own shape.
          A click on the dim moves on (prototype) */}
      <svg className="tour-dim" onClick={() => move(1)} aria-hidden>
        <defs>
          <mask id="tour-hole">
            <rect width="100%" height="100%" fill="#fff" />
            {holes.map((h, k) => (
              <rect key={k} x={h.x} y={h.y} width={h.w} height={h.h} rx={Math.min(h.r, h.w / 2, h.h / 2)} fill="#000" />
            ))}
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="rgb(2 3 8 / 72%)" mask="url(#tour-hole)" />
        <g key={`rings-${i}`} className="tour-rings pulse">
          {holes.map((h, k) => (
            <g key={k}>
              <rect className="glow" x={h.x} y={h.y} width={h.w} height={h.h} rx={Math.min(h.r, h.w / 2, h.h / 2)} />
              <rect className="edge" x={h.x} y={h.y} width={h.w} height={h.h} rx={Math.min(h.r, h.w / 2, h.h / 2)} />
            </g>
          ))}
        </g>
      </svg>
      <div
        ref={bubble}
        className={`tour-bubble k-${place.kind} ${showBubble ? 'in' : ''}`}
        style={{ left: place.x, top: place.y, width: place.kind.startsWith('sheet') ? place.w : undefined }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        key={i}
      >
        {place.arrow && <Arrow edge={place.arrow.edge} at={place.arrow.at} />}
        <div className="tour-h">
          <span className="tour-glyph" aria-hidden>
            <GlyphIcon g={s.glyph} />
          </span>
          <h2 id="tour-title" ref={title} tabIndex={-1}>
            {t(titleKey)}
          </h2>
          <span className="tour-n" aria-label={t('tour.count', { n: i + 1, total: n })}>
            {i + 1} / {n}
          </span>
        </div>
        <p id="tour-body" className="tour-body">
          {rich(t(bodyKey))}
        </p>
        <div className="tour-dots" aria-hidden>
          {steps.map((x, k) => (
            <i key={x.id} className={k < i ? 'done' : k === i ? 'on' : ''} />
          ))}
        </div>
        <div className="tour-foot">
          <button type="button" className="tour-btn gh" onClick={() => stop('skipped')}>
            {t('tour.skip')}
          </button>
          <span className="tour-grow" />
          {i > 0 && (
            <button type="button" className="tour-btn" onClick={() => move(-1)}>
              {t('tour.back')}
            </button>
          )}
          <button type="button" className="tour-btn p" onClick={() => (last ? stop('done') : move(1))}>
            {last ? t('tour.finish') : t('tour.next')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** `**word**` → a UI name in --text 600 (the prototype's <em>); `` `chip` `` → an English status chip */
export function rich(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith('**') ? (
      <em key={i}>{part.slice(2, -2)}</em>
    ) : part.startsWith('`') ? (
      <span key={i} className="tour-chip">
        {part.slice(1, -1)}
      </span>
    ) : (
      part
    ),
  );
}

/**
 * The prototype's pixel arrow: a 12×8 stepped triangle (fill + 1 px edge) drawn at 18×12, pointing down; rotated for the
 * other edges. `edge` = the bubble edge it sits on, `at` = the offset of the target center along that edge.
 */
export function Arrow({ edge, at }: { edge: 'left' | 'right' | 'top' | 'bottom'; at: number }) {
  const style =
    edge === 'bottom'
      ? { left: at - 9, bottom: -11 }
      : edge === 'top'
        ? { left: at - 9, top: -11, transform: 'rotate(180deg)' }
        : edge === 'left'
          ? { left: -15, top: at - 6, transform: 'rotate(90deg)' }
          : { right: -15, top: at - 6, transform: 'rotate(-90deg)' };
  return (
    <svg className="tour-arrow" style={style} viewBox="0 0 12 8" shapeRendering="crispEdges" aria-hidden>
      <path className="tour-arrow-fill" d="M0 0h12v1H0zM1 1h10v2H1zM2 3h8v1H2zM3 4h6v2H3zM4 6h4v1H4zM5 7h2v1H5z" />
      <path className="tour-arrow-edge" d="M0 0h1v1H0zM11 0h1v1h-1zM1 1h1v2H1zM10 1h1v2h-1zM2 3h1v1H2zM9 3h1v1H9zM3 4h1v2H3zM8 4h1v2H8zM4 6h1v1H4zM7 6h1v1H7zM5 7h2v1H5z" />
    </svg>
  );
}

/** the prototype's 16×16 pixel glyphs */
const GLYPH_PATH: Record<Glyph, { d: string; color?: string }> = {
  sun: {
    d: 'M6 5h4v1H6zM11 5h4v1h-4zM5 6h6v1H5zM14 6h1v1h-1zM4 7h8v1H4zM13 7h2v1h-2zM4 8h6v1H4zM12 8h2v1h-2zM2 9h1v1H2zM4 9h4v1H4zM10 9h3v1h-3zM1 10h1v1H1zM4 10h2v1H4zM8 10h4v1H8zM1 11h1v1H1zM6 11h5v1H6zM1 12h9v1H1zM2 13h4v1H2z',
  },
  work: { d: 'M5 4h2v8H5zM7 5h2v6H7zM9 6h2v4H9zM11 7h1v2h-1z', color: 'var(--primary)' },
  wait: { d: 'M5 3h6v2H5zM10 5h2v2h-2zM8 7h2v2H8zM7 8h2v2H7zM7 12h2v2H7z', color: 'var(--accent)' },
  ok: { d: 'M3 8h2v2H3zM5 10h2v2H5zM7 8h2v2H7zM9 6h2v2H9zM11 4h2v2h-2z', color: 'var(--primary)' },
};

function GlyphIcon({ g }: { g: Glyph }) {
  const p = GLYPH_PATH[g];
  return (
    <svg viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden>
      <path fill={p.color ?? 'currentColor'} d={p.d} />
    </svg>
  );
}
