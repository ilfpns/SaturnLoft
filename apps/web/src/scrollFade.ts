/**
 * Hidden scrollbars (brief-30 §21): every scroll area keeps scrolling (wheel, trackpad, touch, keys) but shows no bar.
 * While there is more below, the bottom 28 px fades out (`.sf-more`, a CSS mask); at the end the fade goes away.
 * One capture-phase scroll listener + a debounced re-check when the DOM or the window size changes.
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
const CANDIDATES = '.view-scroll, .hx-pop, .hx-list, .modal, .modal-body, .side, .panel-body, .log-list, .office-menu, .find-list, .about-pop, [data-scroll]';

export function installScrollFade(doc: Document = document): () => void {
  let raf = 0;
  const scan = () => {
    raf = 0;
    for (const el of doc.querySelectorAll(CANDIDATES)) {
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
  mo.observe(doc.body, { childList: true, subtree: true });
  window.addEventListener('resize', later);
  later();
  return () => {
    doc.removeEventListener('scroll', onScroll, true);
    mo.disconnect();
    window.removeEventListener('resize', later);
    cancelAnimationFrame(raf);
  };
}
