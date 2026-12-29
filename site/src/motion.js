// {{NAME}} landing motion (design brief-24): chapter focus → universe camera, the four station panels with their own entrances,
// and the one-per-session "body then ring" intro (#13) that docks into the nav logo.
// Content never waits for this file. Reduced motion: no intro, panels just fade, the camera cuts (cosmos.js fades 0.2 s).
'use strict';
(function () {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const root = document.documentElement;
  const T = (k) => (typeof window.omaT === 'function' ? window.omaT(k) : k);
  const E2 = 'cubic-bezier(.16,1,.3,1)', E3 = 'cubic-bezier(.7,0,.2,1)';

  // ---------- station panels (brief-24 3-4) ----------
  let hcur = '';
  const timers = {};
  function showHud(id) {
    if (id === hcur) return;
    const prev = hcur && document.getElementById(hcur);
    hcur = id;
    if (prev) { // the old panel drops 8px and fades out (220 ms)
      const out = prev.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px)' }], { duration: reduce ? 1 : 220, easing: E3 });
      out.finished.then(() => { if (hcur !== prev.id) prev.classList.remove('on'); }).catch(() => {});
      clearInterval(timers[prev.id]);
    }
    if (!id) return;
    const h = document.getElementById(id);
    if (!h) return;
    h.classList.add('on');
    const all = (sel) => h.querySelectorAll(sel);
    if (id === 'hud2') { // typing line: full text right away under reduced motion
      const el = document.getElementById('typed'), tx = T('hud.2.typed');
      clearInterval(timers[id]);
      if (reduce) el.textContent = tx;
      else { el.textContent = ''; let k = 0; const chars = Array.from(tx); timers[id] = setInterval(() => { el.textContent = chars.slice(0, ++k).join(''); if (k >= chars.length) clearInterval(timers[id]); }, 38); }
    }
    if (reduce) { h.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 }); return; }
    if (id === 'hud1') { // a signal comes in: thin amber line first, then the card unrolls downward; contents rise 60 ms apart
      h.animate([{ clipPath: 'inset(0 0 calc(100% - 2px) 0)' }, { clipPath: 'inset(0 0 calc(100% - 2px) 0)', offset: 0.25 }, { clipPath: 'inset(0 0 0 0)' }], { duration: 620, easing: E2, delay: 120, fill: 'backwards' });
      all('.hh,.path,.code,.risk,.acts,.next').forEach((el, i) => el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 360, delay: 320 + i * 60, easing: E2, fill: 'backwards' }));
    }
    if (id === 'hud2') { // the composer grows out of a pill, the line types (38 ms / char), the split rows slide in 160 ms apart
      h.animate([{ clipPath: 'inset(0 calc(100% - 52px) calc(100% - 52px) 0)' }, { clipPath: 'inset(0 0 calc(100% - 84px) 0)', offset: 0.45 }, { clipPath: 'inset(0 0 0 0)' }], { duration: 900, easing: E2 });
      all('.row').forEach((r, i) => r.animate([{ opacity: 0, transform: 'translateX(-14px)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay: 1300 + i * 160, easing: E2, fill: 'both' }));
    }
    if (id === 'hud3') { // the gate opens from the centre, checks pop in one by one, diff lines follow, the button lights last
      h.animate([{ clipPath: 'inset(0 50% 0 50%)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: 700, easing: E3 });
      all('.checks > span').forEach((c, i) => c.animate([{ opacity: 0, transform: 'scale(.8)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: 500 + i * 140, easing: E2, fill: 'backwards' }));
      all('.diff div').forEach((d, i) => d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 850 + i * 90, fill: 'backwards' }));
      h.querySelector('.b.pri').animate([{ background: '#2a2f40', color: '#6e7587' }, { background: '#eef0f6', color: '#07080d' }], { duration: 400, delay: 1250, fill: 'backwards' });
    }
    if (id === 'hud4') { // the card lifts, the QR resolves top-down in 12 steps (bright first), then the steps come in
      h.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 400, easing: E2 });
      h.querySelector('.qr').animate([{ clipPath: 'inset(0 0 100% 0)', filter: 'brightness(3)' }, { clipPath: 'inset(0 0 0 0)', filter: 'brightness(3)', offset: 0.7 }, { clipPath: 'inset(0 0 0 0)', filter: 'none' }], { duration: 700, delay: 150, easing: 'steps(12, end)', fill: 'backwards' });
      all('ol li,.exp,.via').forEach((el, i) => el.animate([{ opacity: 0, transform: 'translateX(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 600 + i * 90, easing: E2, fill: 'backwards' }));
    }
  }
  document.addEventListener('langchange', () => { if (hcur === 'hud2') { clearInterval(timers.hud2); document.getElementById('typed').textContent = T('hud.2.typed'); } });

  // ---------- chapters → camera + panel ----------
  // The camera state is kept here and handed to the renderer once it says it's ready (a restored scroll position or an
  // early scroll must not leave the universe on the galaxy). The first state is applied without the zoom.
  if (!location.hash) window.scrollTo(0, 0); // reloads start at the top (boot.js turns scroll restoration off)
  const chs = [...document.querySelectorAll('main .ch')];
  let want = null, first = true;
  const push = () => {
    if (!want || !window.omaCosmos) return;
    window.omaCosmos.go(want, { instant: first });
    first = false;
  };
  document.addEventListener('cosmosready', push);
  function activate(ch) {
    chs.forEach((c) => c.classList.toggle('on', c === ch));
    want = ch.dataset.u === 'galaxy' ? 'galaxy' : 'system';
    push();
    showHud(ch.dataset.h || '');
  }
  if (chs.length) {
    // where are we right now? the chapter under the middle of the screen; below them all = the solar system, no panel
    const mid = window.innerHeight / 2;
    const here = chs.find((c) => { const r = c.getBoundingClientRect(); return r.top <= mid && r.bottom >= mid; });
    if (here) activate(here);
    else if (chs[chs.length - 1].getBoundingClientRect().bottom < mid) { want = 'system'; push(); chs[chs.length - 1].classList.add('on'); }
    else activate(chs[0]);
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) activate(e.target); }), { threshold: 0.55 });
      chs.forEach((c) => io.observe(c));
      // the end chapter and everything after it: no panel
      const quiet = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) showHud(''); }), { threshold: 0.4 });
      const end = document.querySelector('main .end'); if (end) quiet.observe(end);
      const after = document.querySelector('main .after');
      if (after) new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) showHud(''); }), { rootMargin: '0px 0px -50% 0px' }).observe(after);
    } else chs.forEach((c) => c.classList.add('on'));
  }

  // ---------- intro #13 "body then ring" (brief-24 3-5, ~2.35 s, once per session; boot.js decides) ----------
  const LOGO_P = 'M13 7h6v1h-6zM11 8h10v1h-10zM10 9h12v1h-12zM9 10h14v1h-14zM8 11h16v1h-16zM8 12h16v1h-16zM7 13h18v1h-18zM7 14h17v1h-17zM7 15h16v1h-16zM7 16h14v1h-14zM7 17h13v1h-13zM7 18h11v1h-11zM8 19h7v1h-7zM8 20h4v1h-4z';
  const LOGO_R = 'M24 8h4v1h-4zM23 9h7v1h-7zM26 10h4v1h-4zM27 11h3v1h-3zM27 12h2v1h-2zM26 13h3v1h-3zM25 14h3v1h-3zM24 15h2v1h-2zM23 16h2v1h-2zM4 17h2v1h-2zM21 17h3v1h-3zM3 18h3v1h-3zM20 18h2v1h-2zM24 18h1v1h-1zM3 19h2v1h-2zM18 19h2v1h-2zM22 19h2v1h-2zM2 20h3v1h-3zM15 20h3v1h-3zM20 20h4v1h-4zM2 21h4v1h-4zM12 21h4v1h-4zM18 21h5v1h-5zM2 22h11v1h-11zM16 22h6v1h-6zM4 23h4v1h-4zM13 23h8v1h-8zM13 24h6v1h-6z';
  const cells = (d) => { const out = []; d.replace(/M(\d+) (\d+)h(\d+)v1h-\d+z/g, (m, x, y, w) => { for (let i = 0; i < +w; i++) out.push([+x + i, +y]); return m; }); return out; };

  function intro() {
    const brand = document.getElementById('brand');
    const logo = brand && brand.querySelector('.logo'), wm = brand && brand.querySelector('.wm');
    if (!logo || !wm || window.scrollY > 4) { root.classList.remove('intro-pending'); return; }
    const I = document.createElement('div'); I.id = 'intro'; I.setAttribute('aria-hidden', 'true');
    document.body.append(I);
    root.classList.add('intro-run'); root.classList.remove('intro-pending');
    const dpr = Math.min(2, window.devicePixelRatio || 1), W = window.innerWidth, H = window.innerHeight;
    const cv = document.createElement('canvas'); cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cv.style.width = `${W}px`; cv.style.height = `${H}px`;
    I.append(cv);
    const g = cv.getContext('2d'); g.scale(dpr, dpr);
    const INK = '#f6f5f2', S = 4, CX = W / 2, CY = H / 2 - 14;
    const word = document.createElement('div'); word.className = 'intro-word'; word.textContent = wm.textContent;
    word.style.top = `${CY + 16 * S + 26}px`;
    I.append(word);
    const LP = cells(LOGO_P), LR = cells(LOGO_R);
    const eio = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
    const T_WORD = 0.55, T_DOCK = 1.35, T_END = 2.35;
    const t0 = performance.now();
    let w0 = null, done = false, raf = 0;
    const cell = (x, y) => g.fillRect((x - 16) * S - 0.3, (y - 16) * S - 0.3, S + 0.6, S + 0.6);
    function finish() {
      if (done) return;
      done = true; cancelAnimationFrame(raf);
      I.remove(); root.classList.remove('intro-run', 'intro-swap');
      ['wheel', 'touchmove', 'keydown', 'scroll'].forEach((ev) => window.removeEventListener(ev, finish));
    }
    function frame(now) {
      const t = (now - t0) / 1000;
      g.clearRect(0, 0, W, H);
      let dock = 0, dx = 0, dy = 0, ds = 1;
      if (t > T_DOCK) { // logo + wordmark fly to the nav lockup and shrink while the black cover clears
        dock = eio(Math.min(1, (t - T_DOCK) / 0.75));
        const r = logo.getBoundingClientRect();
        ds = 1 + (r.width / (32 * S) - 1) * dock; dx = (r.left + r.width / 2 - CX) * dock; dy = (r.top + r.height / 2 - CY) * dock;
      }
      g.save(); g.translate(CX + dx, CY + dy); g.scale(ds, ds); g.fillStyle = INK;
      // 0–0.45 s: the body fills from its centre out; 0.42–0.92 s: the ring is drawn in angle order from behind-left (.95π), tip white
      const kb = Math.min(1, t / 0.45), kr = cl((t - 0.42) / 0.5), er = kr < 0.5 ? 2 * kr * kr : 1 - Math.pow(-2 * kr + 2, 2) / 2;
      LP.forEach(([x, y]) => { if (Math.hypot(x - 15.5, y - 13.5) / 9 < kb * 1.05) cell(x, y); });
      LR.forEach(([x, y]) => {
        let a = Math.atan2((y - 15.5) * 1.9, x - 15.5);
        a = (((a - Math.PI * 0.95) % (Math.PI * 2)) + Math.PI * 4) % (Math.PI * 2) / (Math.PI * 2);
        if (a < er) { g.fillStyle = er - a < 0.06 && er < 1 ? '#ffffff' : INK; cell(x, y); }
      });
      g.restore();
      const wk = cl((t - T_WORD) / 0.4);
      word.style.transform = `translateX(-50%) translateY(${((1 - wk) * 6).toFixed(1)}px)`;
      if (dock > 0) { // size, tracking and position all move to the nav wordmark's, so it lands exactly on it
        const nb = wm.getBoundingClientRect();
        if (!w0) { word.style.transform = 'translateX(-50%)'; w0 = word.getBoundingClientRect(); }
        const fs = 15 + (13 - 15) * dock, ls = 0.32 + (0.22 - 0.32) * dock;
        word.style.fontSize = `${fs.toFixed(2)}px`; word.style.letterSpacing = `${ls.toFixed(4)}em`; word.style.paddingLeft = `${(0.32 * (1 - dock)).toFixed(4)}em`;
        word.style.left = `${(w0.left + (nb.left - w0.left) * dock).toFixed(1)}px`;
        word.style.top = `${(w0.top + w0.height / 2 + (nb.top + nb.height / 2 - (w0.top + w0.height / 2)) * dock).toFixed(1)}px`;
        word.style.transform = 'translateY(-50%)';
      }
      word.style.opacity = String(wk);
      I.style.backgroundColor = `rgb(0 0 0 / ${(1 - dock).toFixed(3)})`;
      if (t > T_DOCK + 0.6) { // last 0.15 s: swap to the real nav lockup
        const f = cl((t - T_DOCK - 0.6) / 0.15);
        root.classList.add('intro-swap');
        cv.style.opacity = String(1 - f); word.style.opacity = String(wk * (1 - f));
      }
      if (t < T_END) raf = requestAnimationFrame(frame); else finish();
    }
    const cl = (v) => (v > 0 ? (v < 1 ? v : 1) : 0);
    // scrolling is never blocked: any scroll input ends the intro at once
    ['wheel', 'touchmove', 'keydown', 'scroll'].forEach((ev) => window.addEventListener(ev, finish, { passive: true }));
    raf = requestAnimationFrame(frame);
  }
  if (root.classList.contains('intro-pending')) { if (reduce) root.classList.remove('intro-pending'); else intro(); }
})();
