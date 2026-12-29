/**
 * Hidden scrollbars (brief-30 §21): every scroll area keeps scrolling (wheel, trackpad, touch, keys) but shows no bar.
 * While there is more below, the bottom 28 px fades out (`.sf-more`, a CSS mask); at the end the fade goes away.
 * One capture-phase scroll listener + a debounced re-check when the DOM, the window size, an area's (or its content's)
 * size changes, or an animation / transition ends (an entrance that changes heights without a DOM change, qa-19 B5).
 */
const MORE = 'sf-more';
const SLACK = 2;

function scrollable(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement) || el.scrollHeight - el.clientHeight <= SLACK) return false;
  const oy = getComputedStyle(el).overflowY;
  return oy === 'auto' || oy === 'scroll';
}

export function updateFade(el: HTMLElement): void {
  const more = el.scrollHeight - el.clientHeight - el.scrollTop > SLACK;
  if (el.classList.contains(MORE) !== more) el.classList.toggle(MORE, more);
}

/** candidates: the app's scroll containers (views, popovers, lists, dialogs, panels) */
// .view.dash-v3: the dashboard page itself scrolls when its rows don't fit (qa-19 C8)
const CANDIDATES = '.view-scroll, .view.dash-v3, .hx-pop, .hx-list, .modal, .modal-body, .side, .panel-body, .log-list, .office-menu, .find-list, .about-pop, [data-scroll]';

export function installScrollFade(doc: Document = document): () => void {
  let raf = 0;
  // size changes without a DOM mutation (a card or its content growing / shrinking): observe each area + its children
  const seen = new WeakSet<Element>();
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => later());
  // a React re-render that changes an area's className drops `.sf-more` — put it back (the dashboard page, qa-19 C8)
  const cls = new MutationObserver(() => later());
  const watch = (el: Element, area: boolean) => {
    if (seen.has(el)) return;
    seen.add(el);
    ro?.observe(el);
    if (area) cls.observe(el, { attributes: true, attributeFilter: ['class'] });
  };
  const scan = () => {
    raf = 0;
    for (const el of doc.querySelectorAll(CANDIDATES)) {
      watch(el, true);
      for (const c of el.children) watch(c, false);
      if (scrollable(el)) updateFade(el);
      else if (el.classList.contains(MORE)) el.classList.remove(MORE);
    }
  };
  const later = () => {
    if (!raf) raf = requestAnimationFrame(scan);
  };
  const onScroll = (e: Event) => {
    const el = e.target;
    if (el instanceof HTMLElement && scrollable(el)) updateFade(el);
  };
  doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
  const mo = new MutationObserver(later);
  mo.observe(doc.body, { childList: true, subtree: true, characterData: true });
  window.addEventListener('resize', later);
  doc.addEventListener('animationend', later, true);
  doc.addEventListener('transitionend', later, true);
  later();
  return () => {
    doc.removeEventListener('scroll', onScroll, true);
    doc.removeEventListener('animationend', later, true);
    doc.removeEventListener('transitionend', later, true);
    mo.disconnect();
    ro?.disconnect();
    cls.disconnect();
    window.removeEventListener('resize', later);
    cancelAnimationFrame(raf);
  };
}
