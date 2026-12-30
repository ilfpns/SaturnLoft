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
      all('ol li,.via').forEach((el, i) => el.animate([{ opacity: 0, transform: 'translateX(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 600 + i * 90, easing: E2, fill: 'backwards' }));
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

  // ---------- #why (brief-35 §3-4): reveal · one moment per row · row-01 pixel orbit ----------
  // Only opacity/transform move (no layout shift); everything stops off screen or in a hidden tab; reduced motion = the end state.
  // 1) reveal, once per element, 80 ms apart inside a group (.d1..d3 in styles.css)
  const rvs = [...document.querySelectorAll('.rv')];
  if ('IntersectionObserver' in window) {
    const rio = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); rio.unobserve(e.target); } }), { threshold: 0.2, rootMargin: '0px 0px -8% 0px' });
    rvs.forEach((el) => rio.observe(el));
  } else rvs.forEach((el) => el.classList.add('in'));
  root.classList.add('rv-ready'); // boot.js stops its 3 s fallback

  // 2) moments: play from the start while ≥ 50% visible, hold the last step ~2.6–2.8 s, repeat; off screen → stop and reset
  function runner(el, play) {
    let T = [], I = [];
    const r = {
      at(ms, f) { T.push(setTimeout(f, ms)); },
      every(ms, f, done) { const id = setInterval(() => { if (!f()) { clearInterval(id); if (done) done(); } }, ms); I.push(id); },
      stop() { T.forEach(clearTimeout); I.forEach(clearInterval); T = []; I = []; },
      restart() { r.stop(); play(el, r); },
    };
    return r;
  }
  const M = {
    chat(el, run) {
      const ty = el.querySelector('.typed'), L = [...el.querySelectorAll('.pl')];
      const size = el.querySelector('.me-size'); if (size) size.textContent = T('r1.typed');
      const end = () => { ty.textContent = T('r1.typed'); L.forEach((l, i) => l.classList.add('on', i < L.length - 1 ? 'ok' : 'wt')); };
      if (reduce || !run) return end();
      ty.textContent = ''; L.forEach((l) => l.classList.remove('on', 'ok', 'wt'));
      const tx = Array.from(T('r1.typed')); let k = 0;
      run.every(55, () => { ty.textContent = tx.slice(0, ++k).join(''); return k < tx.length; }, () => {
        L.forEach((l, i) => run.at(500 + i * 700, () => { l.classList.add('on'); run.at(350, () => l.classList.add(i < L.length - 1 ? 'ok' : 'wt')); }));
        run.at(500 + L.length * 700 + 2600, () => run.restart());
      });
    },
    ask(el, run) {
      const b = el.querySelector('.go-ok');
      if (reduce || !run) { el.classList.add('done'); return; }
      el.classList.remove('done'); b.classList.remove('press');
      run.at(1400, () => b.classList.add('press'));
      run.at(1600, () => { b.classList.remove('press'); el.classList.add('done'); });
      run.at(4400, () => run.restart());
    },
    push(el, run) {
      const go = el.querySelector('.go'), ok = el.querySelector('.go-ok'), pv = el.querySelector('.pv'), dn = el.querySelector('.ok-line');
      if (reduce || !run) { pv.classList.remove('on'); dn.classList.add('on'); return; }
      pv.classList.remove('on'); dn.classList.remove('on'); go.classList.remove('press'); ok.classList.remove('press');
      run.at(900, () => go.classList.add('press'));
      run.at(1100, () => { go.classList.remove('press'); pv.classList.add('on'); });
      run.at(2600, () => ok.classList.add('press'));
      run.at(2800, () => { ok.classList.remove('press'); pv.classList.remove('on'); dn.classList.add('on'); });
      run.at(5600, () => run.restart());
    },
  };
  const moments = [...document.querySelectorAll('[data-moment]')].filter((el) => M[el.dataset.moment]);
  const RUN = new Map(), inView = new Set();
  const runFor = (el) => { let r = RUN.get(el); if (!r) { r = runner(el, M[el.dataset.moment]); RUN.set(el, r); } return r; };
  if (reduce || !('IntersectionObserver' in window)) moments.forEach((el) => M[el.dataset.moment](el, null)); // the end state, no timers
  else {
    const mio = new IntersectionObserver((es) => es.forEach((e) => {
      const r = runFor(e.target);
      if (e.isIntersecting) { inView.add(e.target); if (!document.hidden) r.restart(); } else { inView.delete(e.target); r.stop(); }
    }), { threshold: 0.5 });
    moments.forEach((el) => mio.observe(el));
    document.addEventListener('visibilitychange', () => { RUN.forEach((r, el) => (document.hidden || !inView.has(el) ? r.stop() : r.restart())); });
  }
  // the typed line follows the language
  document.addEventListener('langchange', () => moments.forEach((el) => { if (el.dataset.moment !== 'chat') return; if (reduce || !inView.has(el)) M.chat(el, null); else runFor(el).restart(); }));

  // 3) row 01 backdrop: a tiny pixel solar system (140×85 logical pixels, ×4, no smoothing); every 9 s a green planet flies in
  //    from the top right with a 7-dot tail and settles on a fourth orbit. Drawn only while visible; reduced motion = one still frame (arrived)
  const orb = document.querySelector('#why .orb');
  if (orb && orb.getContext) {
    const g = orb.getContext('2d'), W = 140, H = 85, off = document.createElement('canvas');
    off.width = W; off.height = H;
    const o = off.getContext('2d');
    const P = [{ r: 30, s: 0.5, c: '#ffd27a', a: 0 }, { r: 44, s: 0.32, c: '#8fb0ff', a: 2 }, { r: 58, s: 0.22, c: '#c9a7ff', a: 4 }];
    const px = (x, y, c, n = 2) => { o.fillStyle = c; o.fillRect(Math.round(x), Math.round(y), n, n); };
    const draw = (t) => {
      o.clearRect(0, 0, W, H);
      const cx = W * 0.28, cy = H * 0.5;
      for (const p of P) for (let k = 0; k < 60; k++) { const a = (k / 60) * 6.283; px(cx + Math.cos(a) * p.r, cy + Math.sin(a) * p.r * 0.38, '#1d2338', 1); }
      o.fillStyle = '#e8ecff'; o.fillRect(cx - 3, cy - 3, 6, 6);
      for (const p of P) { const a = p.a + (t * p.s) / 1000; px(cx + Math.cos(a) * p.r - 1, cy + Math.sin(a) * p.r * 0.38 - 1, p.c, 3); }
      const cyc = (t % 9000) / 9000, ap = Math.min(1, cyc * 2.2), e = 1 - Math.pow(1 - ap, 3), ang = 3.6 + t * 0.0004, R = 72;
      const fx = W + 10, fy = -8, tx = cx + Math.cos(ang) * R, ty = cy + Math.sin(ang) * R * 0.38;
      if (ap >= 1) for (let k = 0; k < 60; k++) { const a = (k / 60) * 6.283; px(cx + Math.cos(a) * R, cy + Math.sin(a) * R * 0.38, '#1f3a24', 1); }
      if (ap < 1) for (let k = 1; k < 8; k++) { const q = Math.max(0, e - k * 0.03); px(fx + (tx - fx) * q, fy + (ty - fy) * q, `rgba(111,207,106,${(0.5 - k * 0.06).toFixed(2)})`, 2); }
      px(fx + (tx - fx) * e - 1, fy + (ty - fy) * e - 1, '#6fcf6a', 3);
      g.clearRect(0, 0, orb.width, orb.height); g.imageSmoothingEnabled = false;
      g.drawImage(off, 0, 0, W, H, 0, 0, orb.width, (orb.width * H) / W);
    };
    if (reduce || !('IntersectionObserver' in window)) draw(9000 * 0.6);
    else {
      let raf = 0, t0 = 0, vis = false;
      const loop = (now) => { if (!t0) t0 = now; draw(now - t0); raf = vis ? requestAnimationFrame(loop) : 0; };
      const sync = () => { cancelAnimationFrame(raf); raf = vis && !document.hidden ? requestAnimationFrame(loop) : 0; };
      new IntersectionObserver(([e]) => { vis = e.isIntersecting; sync(); }, { threshold: 0 }).observe(orb);
      document.addEventListener('visibilitychange', sync);
      draw(9000 * 0.6); // a frame for the first paint
    }
  }
})();
