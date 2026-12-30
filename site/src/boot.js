// {{NAME}} landing boot (brief-24 3-5): runs in <head> before the first paint. Decides once per session whether the
// "body then ring" intro plays (never under reduced motion, never deep-linked) and, if so, keeps
// the page black until motion.js takes over. styles.css lifts the blackout by itself after 3 s if motion.js never runs.
'use strict';
(function () {
  // brief-35 reveal: .rv blocks start hidden only with JS on (html.js). If motion.js never takes over (html.rv-ready),
  // show everything after 3 s rather than leave the section blank
  document.documentElement.classList.add('js');
  setTimeout(() => { if (!document.documentElement.classList.contains('rv-ready')) document.documentElement.classList.remove('js'); }, 3000);
  // a reload always starts at the top (user decision): no restored scroll position
  try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch { /* ignore */ }
  if (!location.hash) window.scrollTo(0, 0);
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || location.hash) return;
    if (sessionStorage.getItem('introSeen')) return;
    sessionStorage.setItem('introSeen', '1');
    document.documentElement.classList.add('intro-pending');
  } catch { /* storage blocked: no intro */ }
})();
