// {{NAME}} landing motion (design brief-16 3-11): hero product video, the install cell's office loop and the merge-approval scene.
// Videos: off under prefers-reduced-motion and Save-Data (the JPEG/PNG posters stay). Everything pauses while off screen.
// Reduced motion: the merge scene is drawn once at 4.6 s (just approved). Content never waits for this file.
'use strict';
(function () {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const saveData = (navigator.connection && navigator.connection.saveData) || window.matchMedia('(prefers-reduced-data: reduce)').matches;
  const hasIO = 'IntersectionObserver' in window;
  const watch = (el, cb, margin = '120px 0px') => { if (hasIO) new IntersectionObserver((es) => cb(es[es.length - 1].isIntersecting), { rootMargin: margin }).observe(el); else cb(true); };
  const makeVideo = (cls) => {
    const v = document.createElement('video');
    v.className = cls;
    v.muted = true; v.loop = true; v.playsInline = true; v.autoplay = true;
    v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('aria-hidden', 'true');
    v.addEventListener('playing', () => v.classList.add('on'));
    return v;
  };
  const play = (v) => { const p = v.play(); if (p) p.catch(() => {}); };

  // ---------- hero: <video autoplay muted loop playsinline>, mp4 only (KO render for ko, EN for en/zh/ja) ----------
  const demo = document.getElementById('demo');
  if (demo && !reduce && !saveData) {
    const v = makeVideo('hero-v');
    v.preload = 'auto';
    v.width = 1320; v.height = 760; // CSS px size of the 2x (2640×1520) recording; object-fit in styles.css keeps it 1:1 at 1440
    let onScreen = true;
    const load = (base) => {
      if (!base || v.dataset.base === base) return;
      v.dataset.base = base;
      v.classList.remove('on');
      v.poster = `${base.replace('hero-demo', 'hero-poster')}.jpg`;
      v.src = `${base}.mp4`;
      v.load();
      if (onScreen) play(v);
    };
    const lang = typeof window.omaLang === 'function' ? window.omaLang() : 'en';
    load(lang === 'ko' ? demo.dataset.heroKo : demo.dataset.heroEn);
    demo.append(v);
    document.addEventListener('langchange', (e) => load(e.detail.hero));
    watch(demo, (on) => { onScreen = on; if (on) play(v); else v.pause(); }, '0px');
  }

  // ---------- install cell: office loop laid over its PNG (= first frame). Created near the viewport, paused off screen ----------
  if (!reduce && !saveData) {
    const mobile = window.matchMedia('(max-width: 719px)');
    document.querySelectorAll('[data-loop]').forEach((host) => {
      let v = null;
      let on = false;
      const base = () => (host.dataset.loopMobile && mobile.matches ? host.dataset.loopMobile : host.dataset.loop);
      const mount = () => {
        if (v && v.dataset.base === base()) return;
        if (v) v.remove();
        v = makeVideo('loop');
        v.preload = 'metadata';
        v.dataset.base = base();
        v.poster = `${base()}.png`;
        for (const [ext, type] of [['webm', 'video/webm; codecs="vp9"'], ['mp4', 'video/mp4']]) {
          const s = document.createElement('source');
          s.src = `${base()}.${ext}`; s.type = type;
          v.append(s);
        }
        host.append(v);
      };
      const start = () => watch(host, (vis) => { on = vis; if (vis) { mount(); play(v); } else if (v) v.pause(); });
      if (document.readyState === 'complete') start(); else window.addEventListener('load', start, { once: true });
      mobile.addEventListener('change', () => { if (v) { mount(); if (on) play(v); } });
    });
  }

  // ---------- merge-flow approval loop (landing2 #mg, 7.5 s): the packet passes Tests and Review, waits at "Needs you",
  // the cursor clicks Approve, the gate turns green and the branch merges into main ----------
  const svg = document.getElementById('mg');
  if (!svg) return;
  const host = svg.parentElement;
  const cur = document.getElementById('acur');
  const q = (s) => svg.querySelector(s);
  const br = q('#br'), done = q('#brDone'), pk = q('#pk'), gate = q('#gate'), gb = q('.gb'), ab = q('.ab'), mEnd = q('#mEnd'), mLbl = q('#mLbl');
  const n1 = q('#n1'), n2 = q('#n2');
  const len = br.getTotalLength();
  // distances along #br (its first 340 units run straight from x=40): the packet is under a pill while its centre is inside
  // the pill's rect (the border flashes), the ✓ lights once it comes out; it waits with its centre 8px before the gate box
  const X0 = 40, PILLS = [[n1, 106, 194], [n2, 216, 304]], STOP = (322 - 8 - X0) / len;
  const L = 7.5;
  const ease = (x) => { x = Math.min(1, Math.max(0, x)); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  let running = false;
  let raf = 0;

  function draw(t) {
    // packet: 0 → stops just before the gate → continues to main
    const stop = STOP;
    let f;
    if (t < 2.2) f = stop * ease(t / 2.2); else if (t < 3.3) f = stop; else f = stop + (1 - stop) * ease((t - 3.3) / 1.1);
    if (t > 6.6) f = 1;
    const pt = br.getPointAtLength(len * f);
    pk.setAttribute('cx', pt.x); pk.setAttribute('cy', pt.y);
    pk.style.opacity = String(t > 6.6 ? 1 - ease((t - 6.6) / 0.4) : 1);
    done.setAttribute('stroke-dashoffset', String(1 - f));
    const d = len * f;
    for (const [n, a, b] of PILLS) { n.classList.toggle('pass', d >= a - X0 && d <= b - X0); n.classList.toggle('on', d > b - X0); }
    // gate: waiting pulse → approved
    const ok = t >= 3.15;
    const pulse = ok ? 0 : (Math.sin(t * 6) + 1) / 2;
    gate.classList.toggle('ok', ok);
    // approved: the box shrinks to pill height (32) around the centred "✓ Approved"
    gb.setAttribute('y', ok ? '94' : '88'); gb.setAttribute('height', ok ? '32' : '44'); gb.setAttribute('rx', ok ? '16' : '12');
    gb.style.filter = `drop-shadow(0 0 ${(4 + 8 * pulse).toFixed(1)}px ${ok ? 'rgb(111 207 106 / .6)' : `rgb(242 193 78 / ${(0.3 + 0.4 * pulse).toFixed(2)})`})`;
    ab.style.transform = t > 3.0 && t < 3.15 ? 'scale(.95)' : '';
    // main end + "Merged" pill
    const merged = ease((t - 4.4) / 0.4) * (1 - ease((t - 6.8) / 0.4));
    mEnd.classList.toggle('on', merged > 0.1);
    mLbl.style.opacity = String(merged);
    // cursor → Approve at ~3.05 s
    const r = host.getBoundingClientRect(), b = ab.getBoundingClientRect();
    const tx = b.left - r.left + b.width / 2, ty = b.top - r.top + b.height / 2, p1 = ease((t - 1.6) / 1.2), p2 = ease((t - 3.4) / 0.9);
    cur.style.left = `${r.width * 0.9 + (tx - r.width * 0.9) * p1 + 70 * p2}px`;
    cur.style.top = `${r.height * 0.82 + (ty - r.height * 0.82) * p1 + 60 * p2}px`;
    cur.style.opacity = String(Math.min(ease((t - 1.4) / 0.3), 1 - ease((t - 3.9) / 0.3)));
    cur.style.transform = t > 3.0 && t < 3.12 ? 'scale(.85)' : '';
  }
  function frame(now) {
    raf = 0;
    draw((now / 1000) % L);
    if (running) raf = requestAnimationFrame(frame);
  }
  if (reduce) { draw(4.6); return; }
  const setRun = (on) => {
    running = on && !document.hidden;
    if (running && !raf) raf = requestAnimationFrame(frame);
    if (!running && raf) { cancelAnimationFrame(raf); raf = 0; }
  };
  let vis = false;
  watch(host, (on) => { vis = on; setRun(on); }, '40px 0px');
  document.addEventListener('visibilitychange', () => setRun(vis));
  draw(0);
})();
