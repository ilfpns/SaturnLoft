import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t, useLang, type Key } from '../i18n/index.ts';
import { useMedia } from '../hooks.ts';
import { markTip, NARROW_MAX, pickTip, placeTip, tipSeen, visibleRect, type Rect } from './engine.ts';
import { useTour } from './store.ts';
import { Arrow, rich } from './Tour.tsx';
import './tour.css';

/**
 * First-time tips (onb-4 §3, tour-notes §6): a real element that deserves one explanation carries `data-tip="<id>"`.
 * The first such element on screen whose tip wasn't seen gets a small bubble with an arrow (no dim) and a 3 s accent
 * ring. "Got it" (or Esc in the tip) marks it seen for good (`u.tips.<id>`). One tip at a time; none while the tour runs.
 *
 * Ids in use: `git-init` (Start a change history), `team-setup` (the agent-team wizard), `merge` (a merge-into-main
 * card). Ready for the Master chat cards when they exist: `proposal` (role / goal proposal), `permission` (one-time allow).
 */
export const TIP_IDS = ['git-init', 'team-setup', 'merge', 'proposal', 'permission'] as const;
export type TipId = (typeof TIP_IDS)[number];

const storage = () => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

const SCAN_MS = 700;

function onScreen(el: Element): Rect | null {
  const r = el.getBoundingClientRect();
  const rect = { x: r.left, y: r.top, w: r.width, h: r.height };
  return visibleRect(rect, { w: window.innerWidth, h: window.innerHeight }) && !el.closest('[aria-hidden="true"], [inert]') ? rect : null;
}

export function TipLayer() {
  useLang();
  const tour = useTour((s) => s.active);
  const narrow = useMedia(`(max-width: ${NARROW_MAX}px)`);
  const [tip, setTip] = useState<{ id: TipId; rect: Rect; clear: Rect[] } | null>(null);
  const [size, setSize] = useState({ w: 260, h: 120 });
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (tour) {
      setTip(null);
      return;
    }
    const scan = () => {
      const found = new Map<string, { rect: Rect; clear: Rect[] }>();
      // dev-88 A12: with a dialog open, only what is in the top dialog can have a tip (the board card behind it is covered)
      const dialogs = [...document.querySelectorAll('.modal-back:not(.exit-ghost) .modal, .modal-back:not(.exit-ghost) [role="dialog"]')];
      const top = dialogs[dialogs.length - 1];
      for (const el of document.querySelectorAll('[data-tip]')) {
        const id = el.getAttribute('data-tip')!;
        if (found.has(id) || !(TIP_IDS as readonly string[]).includes(id)) continue;
        if (top && !top.contains(el)) continue;
        const r = onScreen(el);
        if (!r) continue;
        // the primary buttons of the card / dialog it sits in stay uncovered
        const scope = el.closest('[role="dialog"], .modal, .gs-card, .empty-card, .gate-card') ?? document.body;
        const clear = [...scope.querySelectorAll('.btn.primary')].filter((b) => b !== el).flatMap((b) => onScreen(b) ?? []);
        found.set(id, { rect: r, clear });
      }
      setTip((cur) => {
        // keep the one already shown while its element is still there (just follow it)
        if (cur && found.has(cur.id) && !tipSeen(storage(), cur.id)) return { id: cur.id, ...found.get(cur.id)! };
        const id = pickTip([...found.keys()], (x) => tipSeen(storage(), x), false) as TipId | null;
        return id ? { id, ...found.get(id)! } : null;
      });
    };
    scan();
    const iv = window.setInterval(scan, SCAN_MS);
    window.addEventListener('resize', scan);
    return () => {
      clearInterval(iv);
      window.removeEventListener('resize', scan);
    };
  }, [tour]);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && (el.offsetWidth !== size.w || el.offsetHeight !== size.h)) setSize({ w: el.offsetWidth, h: el.offsetHeight });
  });

  const place = tip ? placeTip(tip.rect, size, { w: window.innerWidth, h: window.innerHeight }, tip.clear, narrow) : null;
  if (!tip || !place) return null;
  const dismiss = () => {
    markTip(storage(), tip.id);
    setTip(null);
  };
  return (
    <>
      <TipRing key={`ring-${tip.id}`} rect={tip.rect} />
      <div
        ref={box}
        className={`tip-bubble k-${place.kind}`}
        style={{ left: place.x, top: place.y, ...(place.kind.startsWith('sheet') ? { width: place.w } : {}) }}
        role="status"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            dismiss();
          }
        }}
      >
        {place.arrow && <Arrow edge={place.arrow.edge} at={place.arrow.at} />}
        {/* prototype: one short paragraph with a bold lead, and only "Got it" */}
        <p>
          <b>{t(`tip1.${tip.id}.title` as Key)}</b> {rich(t(`tip1.${tip.id}.body` as Key))}
        </p>
        <div className="tip-foot">
          <span className="sp" />
          <button type="button" className="tour-btn p" onClick={dismiss}>
            {t('tip1.ok')}
          </button>
        </div>
      </div>
    </>
  );
}

/** the 3 s accent ring on the tip's target (it fades, the tip stays until "Got it") */
function TipRing({ rect }: { rect: Rect }) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setGone(true), 3000);
    return () => clearTimeout(id);
  }, []);
  return <div className={`tip-ring ${gone ? 'gone' : ''}`} style={{ left: rect.x - 4, top: rect.y - 4, width: rect.w + 8, height: rect.h + 8 }} aria-hidden />;
}
