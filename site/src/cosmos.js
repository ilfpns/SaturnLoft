// {{NAME}} landing universe (design brief-24 3-3, renderer from .herdr/design/cosmos3): galaxy → zoom into the office's solar system.
// Three canvases inside a 1200×720 stage: u-sm (2x, orbits + planets behind the sun), u-px (600×360 pixel buffer shown ×2 pixelated:
// stars, galaxy dust, sun, gate, comet), u-fr (2x, planets in front + tag leader lines). Station tags are DOM nodes made once;
// each frame only moves them. CSP: no inline styles — positions go through CSSOM.
// Camera: window.omaCosmos.go('galaxy' | 'system') eases the zoom over 2.0 s from wherever it is (direction changes rewind
// smoothly, never jump). Rendering stops while the tab is hidden or the universe is covered / scrolled away.
// Reduced motion: one still frame per state (no twinkle, orbit, pulse or comet); a state change is a 0.2 s fade.
'use strict';
(function () {
  const stage = document.getElementById('stage');
  if (!stage) return;
  const smC = document.getElementById('u-sm'), pxC = document.getElementById('u-px'), frC = document.getElementById('u-fr');
  const tagsEl = document.getElementById('u-tags');
  const sm = smC.getContext('2d'), fr = frC.getContext('2d'), px = pxC.getContext('2d');
  sm.setTransform(2, 0, 0, 2, 0, 0); fr.setTransform(2, 0, 0, 2, 0, 0);
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const T = (k) => (typeof window.omaT === 'function' ? window.omaT(k) : k);

  // orbit look: 1 dust dots · 2 measuring track · 3 light trails (brief-24 3-3; the user picked 1)
  const ORBIT_STYLE = 1;
  const PW = 600, PH = 360, K = 2; // pixel buffer; 1 buffer px = 2 stage px
  const cl = (v) => (v > 0 ? (v < 1 ? v : 1) : 0); // every alpha goes through this: NaN / negative → 0 (the old yellow-ring flash)
  const C = { work: '#6fcf6a', think: '#5b8cff', wait: '#f2c14e', err: '#e0533f', rest: '#8a91a8' };
  const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]].map((r) => r.map((v) => v / 16));
  const hx = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
  const mixc = (a, b, f) => { const A = hx(a), B = hx(b); return `#${A.map((v, i) => Math.round(v + (B[i] - v) * f).toString(16).padStart(2, '0')).join('')}`; };

  // g = the pixel context being drawn (the buffer, or the 72×72 planet sprite); BA = the layer's alpha
  let g = px, BA = 1;
  const SPR = document.createElement('canvas'); SPR.width = SPR.height = 72;
  const spg = SPR.getContext('2d');
  const ga = (a) => { g.globalAlpha = cl(a * BA); };

  function sphere(cx, cy, r, pal, lx, ly, band) { // dithered lit sphere, pal = 4 tones dark → light, light from (lx, ly)
    const L = Math.hypot(lx, ly) || 1; lx /= L; ly /= L;
    let last = '';
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
      const d = (x * x + y * y) / (r * r); if (d > 1) continue;
      const z = Math.sqrt(1 - d);
      let v = (x / r * lx + y / r * ly) * 0.75 + z * 0.45;
      v = Math.max(0, Math.min(0.999, v * 0.95 + 0.05));
      if (band) v += Math.sin((y / r) * band + x * 0.05) * 0.06;
      const th = BAYER[(y + 64) % 4][(x + 64) % 4];
      const c = pal[Math.min(3, Math.max(0, Math.floor(v * 4 + (th - 0.5) * 0.9)))];
      if (c !== last) { g.fillStyle = c; last = c; }
      g.fillRect(cx + x, cy + y, 1, 1);
    }
  }
  function ringPx(cx, cy, r, col, a, from = 0, to = 1, dash = 0) {
    if (!(r > 0)) return;
    ga(a); g.fillStyle = col;
    const n = Math.ceil(2 * Math.PI * r);
    for (let i = 0; i < n; i++) {
      const f = i / n; if (f < from || f > to) continue;
      if (dash && i % dash >= dash / 2) continue;
      const an = f * 2 * Math.PI - Math.PI / 2;
      g.fillRect(Math.round(cx + Math.cos(an) * r), Math.round(cy + Math.sin(an) * r), 1, 1);
    }
  }

  // ---------- stars ----------
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const STARS = { '#ffecc8': [], '#c8d2ff': [], '#aab4dc': [] };
  for (let i = 0; i < 420; i++) { const s = [rnd() * PW, rnd() * PH, rnd(), rnd(), i]; STARS[s[2] > 0.97 ? '#ffecc8' : s[2] > 0.9 ? '#c8d2ff' : '#aab4dc'].push(s); }
  function bgStars(t) {
    for (const col in STARS) {
      g.fillStyle = col;
      for (const [x, y, b, ph, i] of STARS[col]) {
        const tw = reduce ? 1 : 0.55 + 0.45 * Math.sin(t * (0.5 + ph * 1.5) + i);
        const a = (b > 0.93 ? 1 : b > 0.7 ? 0.5 : 0.22) * tw;
        const X = Math.round(x), Y = Math.round(y);
        ga(a); g.fillRect(X, Y, 1, 1);
        if (b > 0.985) { ga(a * 0.4); g.fillRect(X - 1, Y, 1, 1); g.fillRect(X + 1, Y, 1, 1); g.fillRect(X, Y - 1, 1, 1); g.fillRect(X, Y + 1, 1, 1); }
      }
    }
  }

  // ---------- solar system (the office): sun = lead, orbits = stages, planets = agents ----------
  const SYS = { cx: 300, cy: 186, tilt: 0.34 };
  let KS = 1, KSlast = 1; // orbit spread while zooming
  const ORB = [{ r: 78, k: 'u.o1' }, { r: 132, k: 'u.o2' }, { r: 186, k: 'u.o3' }, { r: 236 }];
  const AG = [
    { n: 'checkout-api', k: 'work', s: 'u.s.api', o: 0, ph: 0.08, sp: 0.022, r: 9, pal: ['#13302a', '#1f5a4b', '#3f9a7e', '#9fe0c6'], band: 7, p: 0.62 },
    { n: 'cart-ui', k: 'work', s: 'u.s.cart', o: 0, ph: 0.47, sp: 0.022, r: 8, pal: ['#2b1f3a', '#4f3a6e', '#8a6cc0', '#d6c4ff'], p: 0.4 },
    { n: 'db-migration', k: 'wait', s: 'u.s.db', o: 0, ph: 0.76, sp: 0, r: 10, pal: ['#3a2a12', '#6e5122', '#b88c3c', '#f2d79a'], band: 5, p: 0.8 },
    { n: 'test-runner', k: 'err', s: 'u.s.test', o: 1, ph: 0.30, sp: 0.012, r: 10, pal: ['#33140f', '#5e2a20', '#a2503c', '#f0b39e'], p: 0.3 },
    { n: 'reviewer', k: 'rest', s: 'u.s.rev', o: 2, ph: 0.63, sp: 0.006, r: 8, pal: ['#1b1f2b', '#2f3546', '#5a6278', '#b8c0d4'], band: 9, p: 0 },
  ];
  const sysPos = (a, t) => { const o = ORB[a.o], an = (a.ph + t * a.sp) * 2 * Math.PI; return { x: SYS.cx + Math.cos(an) * o.r * KS, y: SYS.cy + Math.sin(an) * o.r * KS * SYS.tilt, z: Math.sin(an) }; };

  // the sun's glow, body and ring don't change over time: cached per zoom step, drawn at whole buffer pixels
  const SUN = new Map();
  function sunStill(q) {
    const key = Math.round(q * 60);
    let c = SUN.get(key);
    if (c) return c;
    c = document.createElement('canvas'); c.width = c.height = 112;
    const keep = g, keepBA = BA; g = c.getContext('2d'); BA = 1;
    const cx = 56, cy = 56;
    for (let r = Math.round(46 * q); r > Math.round(10 * q); r--) {
      const a = cl(Math.pow(cl(1 - (r - 10 * q) / (36 * q)), 2.2) * 0.55);
      if (!(a > 0.003)) continue;
      if (BAYER[r % 4][(r * 3) % 4] > a * 1.6) continue;
      ringPx(cx, cy, r, '#96aaff', a);
    }
    ga(1);
    sphere(cx, cy, Math.round(15 * q), ['#6a76b8', '#a9b6ee', '#dfe6ff', '#ffffff'], 0, -1);
    for (let i = 0; i < 120; i++) { // lead ring (the logo's saturn)
      const an = i / 120 * 2 * Math.PI;
      if (Math.sin(an) < 0 && Math.abs(Math.cos(an)) < 0.62) continue;
      g.fillStyle = Math.sin(an) > 0 ? '#e9ecff' : '#8f9ad0';
      g.fillRect(Math.round(cx + Math.cos(an) * 24 * q), Math.round(cy + Math.sin(an) * 6 * q), 1, 1);
    }
    ringPx(cx, cy, 20 * q, '#5b8cff', 1, 0, 1 / 6); // goal progress 1/6
    ringPx(cx, cy, 20 * q, '#5b8cff', 0.18, 1 / 6, 1, 4);
    g.globalAlpha = 1; g = keep; BA = keepBA;
    if (SUN.size > 80) SUN.clear();
    SUN.set(key, c);
    return c;
  }
  function drawSun(t) {
    const q = Math.max(0.27, KS), cx = Math.round(SYS.cx), cy = Math.round(SYS.cy);
    g.fillStyle = '#d2dcff';
    for (let i = 0; i < 16; i++) { // corona rays
      const an = i / 16 * 2 * Math.PI + t * 0.05;
      const len = (6 + ((i * 7) % 5) + Math.sin(t * 1.5 + i) * 2) * q;
      for (let k = 0; k < len; k++) { ga((1 - k / len) * 0.6); g.fillRect(Math.round(cx + Math.cos(an) * (17 * q + k)), Math.round(cy + Math.sin(an) * (17 * q + k)), 1, 1); }
    }
    ga(1); g.drawImage(sunStill(q), cx - 56, cy - 56);
  }

  function drawPlanet(p, t) { // into the sprite (centre 36, 36); size and shade follow depth continuously
    const a = p.a, zf = (p.z + 1) / 2, sc = 0.8 + 0.2 * zf;
    const r = Math.max(1, Math.round(a.r * sc * Math.max(0.3, KS))), x = 36, y = 36;
    if (a.k === 'wait' && KS > 0.85 && !reduce) { const ph = (t * 1.1) % 1; ringPx(x, y, r + 3 + ph * 7 * KS, '#f2c14e', (1 - ph) * 0.6 * cl((KS - 0.85) / 0.15)); }
    if (a.k === 'err') { ga(1); for (let k = 0; k < 6; k++) { const da = t * 0.9 + k * 1.05; g.fillStyle = k % 2 ? '#ff8f80' : '#a2503c'; g.fillRect(Math.round(x + Math.cos(da) * (r + (4 + k % 3) * KS)), Math.round(y + Math.sin(da) * (r + 3 * KS)), 1, 1); } }
    ga(1);
    const dk = 0.28 * (1 - zf);
    sphere(x, y, r, a.pal.map((c) => mixc(c, '#03040a', dk)), SYS.cx - p.x, SYS.cy - p.y, a.band);
    ringPx(x, y, r + 2, '#ffffff', 0.08);
    if (a.p) ringPx(x, y, r + 2, C[a.k], 1, 0, a.p); else ringPx(x, y, r + 2, C[a.k], 1, 0, 1, 6);
    if (a.k === 'work') { ga(1); const ma = t * 1.4; g.fillStyle = '#d6dbea'; g.fillRect(Math.round(x + Math.cos(ma) * (r + 6)), Math.round(y + Math.sin(ma) * (r + 6) * 0.5), 1, 1); }
  }
  function sprite(p, t, ctx, alpha) { // sub-pixel placement: crisp pixels (no smoothing), smooth motion (fractional position)
    const keep = g, keepBA = BA; g = spg; BA = 1;
    spg.clearRect(0, 0, 72, 72); drawPlanet(p, t);
    g.globalAlpha = 1; g = keep; BA = keepBA;
    ctx.imageSmoothingEnabled = false; ctx.globalAlpha = cl(alpha);
    // brief-35 §7: planets breathe very slowly (±1.5% size, 8 s, each its own phase) — scaled around the centre; never under reduced motion
    const b = reduce ? 1 : 1 + 0.015 * Math.sin((t / 8) * 2 * Math.PI + (p.a.ph || 0) * 2 * Math.PI);
    ctx.drawImage(SPR, (p.x - 36 * b) * K, (p.y - 36 * b) * K, 72 * K * b, 72 * K * b);
    ctx.globalAlpha = 1;
  }
  function orbits(t, alpha) {
    sm.save();
    ORB.forEach((o, i) => {
      const rx = o.r * K * KS, ry = rx * SYS.tilt, cx = SYS.cx * K, cy = SYS.cy * K, gate = i === 3;
      if (ORBIT_STYLE === 1) { // fine dust: back half faint, front half brighter, slow drift
        sm.fillStyle = gate ? '#f2c14e' : '#b4beeb';
        const n = Math.round(rx * 0.9);
        for (let k = 0; k < n; k++) {
          const an = k / n * 2 * Math.PI + t * 0.02 * (i % 2 ? 1 : -1);
          const front = Math.sin(an) > 0, tw = reduce ? 0.8 : 0.6 + 0.4 * Math.sin(k * 1.7 + t), sz = front ? 1.6 : 1.1;
          sm.globalAlpha = cl((gate ? (front ? 0.5 : 0.2) : (front ? 0.42 : 0.14)) * tw * alpha);
          sm.fillRect(cx + Math.cos(an) * rx - sz / 2, cy + Math.sin(an) * ry - sz / 2, sz, sz);
        }
      } else { // 2 / 3 (not picked): a plain thin ellipse
        sm.globalAlpha = cl((gate ? 0.3 : 0.14) * alpha); sm.strokeStyle = gate ? '#f2c14e' : '#aab6e6'; sm.lineWidth = 0.8;
        sm.beginPath(); sm.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI); sm.stroke();
      }
      if (o.k && KS > 0.9) { sm.globalAlpha = cl(0.6 * alpha); sm.fillStyle = '#969fc8'; sm.font = '600 10px "JetBrains Mono", ui-monospace, monospace'; sm.fillText(LABEL[i], cx + rx + 6, cy + 3); }
    });
    sm.restore();
  }
  const LABEL = [];
  const GATE_A = -0.12 * Math.PI * 2;
  function drawSystem(t, alpha, X) {
    const keep = { cx: SYS.cx, cy: SYS.cy };
    if (X) { SYS.cx = X.ox; SYS.cy = X.oy; KS = X.k; } else KS = 1;
    BA = alpha;
    orbits(t, alpha);
    const P = AG.map((a) => ({ a, ...sysPos(a, t) }));
    const gx = SYS.cx + Math.cos(GATE_A) * 236 * KS, gy = SYS.cy + Math.sin(GATE_A) * 236 * KS * SYS.tilt;
    const order = P.slice().sort((p, q) => p.z - q.z);
    // planets switch layer only at z = 0 (size and shade are already continuous, so there is no pop)
    order.forEach((p) => { if (p.z < 0) sprite(p, t, sm, alpha); });
    g = px; drawSun(t);
    { // merge gate station on the outer orbit
      const x = Math.round(gx), y = Math.round(gy);
      ga(1); g.fillStyle = '#f2c14e';
      for (let i = -4; i <= 4; i++) { g.fillRect(x + i, y, 1, 1); g.fillRect(x, y + i, 1, 1); }
      g.fillStyle = '#2a2410'; g.fillRect(x - 2, y - 2, 5, 5); g.fillStyle = '#f2c14e'; g.fillRect(x - 1, y - 1, 3, 3);
    }
    order.forEach((p) => { if (p.z >= 0) sprite(p, t, fr, alpha); });
    if (!reduce) { // comet: checkout-api hands work to test-runner
      const A0 = P[0], A1 = P[3], f = (t * 0.32) % 1;
      for (let k = 0; k < 14; k++) {
        const ff = f - k * 0.012; if (ff < 0) continue;
        ga(k ? (1 - k / 14) * 0.8 : 1); g.fillStyle = k ? '#beffc8' : '#ffffff';
        g.fillRect(Math.round(A0.x + (A1.x - A0.x) * ff), Math.round(A0.y + (A1.y - A0.y) * ff - Math.sin(ff * Math.PI) * 30), 1, 1);
      }
    }
    const out = { P, gate: { x: gx, y: gy }, sun: { x: SYS.cx, y: SYS.cy } };
    KSlast = KS;
    BA = 1; g.globalAlpha = 1; SYS.cx = keep.cx; SYS.cy = keep.cy;
    return out;
  }

  // ---------- galaxy (the lobby): three offices; the camera flies into acme-shop ----------
  const OFF = [{ n: 'acme-shop', k: 'wait', s: 'u.g.acme', x: 392, y: 150 }, { n: 'pixel-weather', k: 'work', s: 'u.g.pw', x: 210, y: 214 }, { n: 'docs-site', k: 'work', s: 'u.g.docs', x: 330, y: 258 }];
  seed = 11;
  const DUST = { '#ffecd2': [], '#aa96ff': [], '#6eaae6': [] };
  for (let i = 0; i < 2600; i++) {
    const arm = i % 3, r = Math.pow(rnd(), 0.7) * 150, a = r / 34 + arm * 2.094 + rnd() * 0.5, b = rnd();
    DUST[r < 30 ? '#ffecd2' : b > 0.6 ? '#aa96ff' : '#6eaae6'].push([r, a, b]);
  }
  function drawGalaxy(t, alpha, cam) {
    const TR = (x, y) => [(x - cam.f.x) * cam.s + cam.o.x, (y - cam.f.y) * cam.s + cam.o.y];
    const cx = 300, cy = 196, spin = reduce ? 0 : t * 0.015;
    BA = alpha;
    for (const col in DUST) {
      g.fillStyle = col;
      for (const [r, a, b] of DUST[col]) {
        const aa = a + spin;
        const [x, y] = TR(cx + Math.cos(aa) * r, cy + Math.sin(aa) * r * 0.42);
        if (x < 0 || y < 0 || x > PW || y > PH) continue;
        const v = (1 - r / 160) * (0.25 + b * 0.75) * alpha;
        const X = Math.round(x), Y = Math.round(y);
        if (BAYER[Y & 3][X & 3] > v * 1.4) continue;
        g.globalAlpha = cl(v * 1.2); g.fillRect(X, Y, 1, 1);
      }
    }
    const [gx, gy] = TR(cx, cy);
    ga(1);
    if (gx > -10 && gx < PW + 10) sphere(Math.round(gx), Math.round(gy), 6, ['#8a7a60', '#d8c6a0', '#fff1d6', '#ffffff'], 0, -1);
    const pos = OFF.map((o, oi) => {
      const [ox, oy] = TR(o.x, o.y), x = Math.round(ox), y = Math.round(oy);
      // brief-27 3-11: the picked star is never hidden — it fades out over e 0 → 0.18 while the sun fades in (and back
      // in on the way out), so the unzoom ends in a crossfade instead of a pop
      const fa = cam.hideFirst && oi === 0 ? cl(1 - cam.e / 0.18) : 1;
      if (!(fa > 0)) return { x: ox, y: oy };
      BA = alpha * fa;
      // wait ring: no alpha threshold, alpha² (×BA in ga) so it eases in and out with the layer
      if (o.k === 'wait' && !reduce) { const ph = (t * 1.1) % 1; ringPx(x, y, 5 + ph * 8, '#f2c14e', (1 - ph) * 0.7 * alpha); }
      ga(1); sphere(x, y, 4, o.k === 'wait' ? ['#6e5122', '#b88c3c', '#f2d79a', '#ffffff'] : ['#1f5a4b', '#3f9a7e', '#9fe0c6', '#ffffff'], -1, -1);
      ringPx(x, y, 7, '#ffffff', 0.25, 0, 1, 4);
      BA = alpha;
      return { x: ox, y: oy };
    });
    BA = 1; g.globalAlpha = 1;
    return pos;
  }

  // ---------- station tags: made once, then only moved ----------
  const GLYPH = { work: 'g-work', think: 'g-think', wait: 'g-wait', err: 'g-err', rest: 'g-rest', ok: 'g-ok' };
  const NS = 'http://www.w3.org/2000/svg';
  const layer = () => { const el = document.createElement('div'); el.className = 'u-layer'; tagsEl.append(el); return { el, v: '' }; };
  const GL = layer(), SL = layer(); // galaxy tags / system tags, crossfaded as whole layers
  function makeTag(kind, cls, name, statusKey, L) {
    const el = document.createElement('div'); el.className = `tag ${cls}`;
    const i = document.createElement('i'); i.className = `tile s-${kind === 'ok' ? 'wait' : kind}`;
    const svg = document.createElementNS(NS, 'svg'); const use = document.createElementNS(NS, 'use'); use.setAttribute('href', `#${GLYPH[kind]}`); svg.append(use); i.append(svg);
    const sp = document.createElement('span'), b = document.createElement('b'), s = document.createElement('small');
    sp.append(b, s); el.append(i, sp); L.el.append(el);
    const tag = { el, b, s, name, statusKey, w: 70, h: 19, x: 0, y: 0, on: false, tf: '', placed: false };
    return tag;
  }
  const GT = OFF.map((o) => makeTag(o.k, o.k === 'wait' ? 'wait' : '', o.n, o.s, GL));
  const ST = AG.map((a) => makeTag(a.k, a.k === 'wait' ? 'wait' : a.k === 'err' ? 'err' : '', a.n, a.s, SL));
  const GATE_TAG = makeTag('ok', 'wait', 'u.gate', 'u.gate.s', SL);
  const LEAD_TAG = makeTag('think', '', 'u.lead', 'u.lead.s', SL);
  const ALL = [...GT, ...ST, GATE_TAG, LEAD_TAG];
  function texts() {
    ALL.forEach((tg) => { tg.b.textContent = tg.name.startsWith('u.') ? T(tg.name) : tg.name; tg.s.textContent = T(tg.statusKey); });
    ORB.forEach((o, i) => { if (o.k) LABEL[i] = T(o.k); });
    measure(); // real size in buffer px (TAGW in the mock), for the overlap pass and the line ends
  }
  function place(tg, x, y, on) { // x, y in buffer px
    if (on !== tg.on) { tg.on = on; tg.el.classList.toggle('on', on); }
    if (!on) return;
    const tf = `translate(${(x * K).toFixed(1)}px,${(y * K).toFixed(1)}px)`;
    if (tf !== tg.tf) { tg.tf = tf; tg.el.style.transform = tf; }
  }
  const LINE = { wait: '#8a6d28', err: '#7a2a20', base: '#3a4058', lead: '#3a4a80', galaxy: '#4a5270' };
  function line(x1, y1, x2, y2, col, a) { fr.globalAlpha = cl(a); fr.strokeStyle = col; fr.lineWidth = 0.5; fr.beginPath(); fr.moveTo(x1 * K, y1 * K); fr.lineTo(x2 * K, y2 * K); fr.stroke(); fr.globalAlpha = 1; }

  function layoutTags(S, snap, f0) {
    const cx = S.sun.x, cy = S.sun.y; // overlap pass (sun, planets and lead tag are obstacles), then each tag eases 8% toward its target per frame
    const lead = { x: cx - 58, y: cy + 58, w: LEAD_TAG.w, h: LEAD_TAG.h, fixed: 1 };
    const out = S.P.map((p, i) => {
      const tg = ST[i];
      let dx = p.x - cx, dy = (p.y - cy) / SYS.tilt; const d = Math.hypot(dx, dy) || 1; dx /= d; dy /= d;
      const dist = p.a.r + 16;
      return { x: p.x + dx * dist + (dx < 0 ? -tg.w : 0), y: p.y + dy * dist * 0.6 - tg.h / 2 + (dy < 0 ? -8 : 8), w: tg.w, h: tg.h, p, tg };
    });
    const all = out.concat([lead, { x: cx - 40, y: cy - 28, w: 80, h: 56, fixed: 1 }]).concat(S.P.map((p) => ({ x: p.x - p.a.r - 2, y: p.y - p.a.r - 2, w: p.a.r * 2 + 4, h: p.a.r * 2 + 4, fixed: 1 })));
    for (let it = 0; it < 90; it++) for (const A of out) {
      for (const B of all) {
        if (A === B) continue;
        const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x), oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
        if (ox > 0 && oy > 0) {
          const up = (A.y + A.h) - B.y, dn = (B.y + B.h) - A.y, s = up < dn ? -1 : 1, mv = Math.min(up, dn);
          if (B.fixed) A.y += s * (mv + 1); else { A.y += s * (mv / 2 + 0.5); B.y -= s * (mv / 2 + 0.5); }
        }
      }
      A.x = Math.max(6, Math.min(PW - A.w - 6, A.x)); A.y = Math.max(22, Math.min(PH - A.h - 22, A.y));
    }
    return out.map((o) => {
      const tg = o.tg, f = snap || !tg.placed ? 1 : f0;
      let mx = (o.x - tg.x) * f, my = (o.y - tg.y) * f;
      const d = Math.hypot(mx, my), cap = snap || !tg.placed ? Infinity : STEP_MAX / (K * SC); // never more than 4 css px a frame
      if (d > cap) { mx *= cap / d; my *= cap / d; }
      tg.x += mx; tg.y += my; tg.placed = true;
      // the line ends on the edge facing the planet, its y kept inside the box (0 px gap)
      return { tg, p: o.p, x: tg.x, y: tg.y, ax: tg.x + (tg.x + o.w / 2 < o.p.x ? o.w : 0), ay: Math.max(tg.y + 3, Math.min(tg.y + o.h - 3, o.p.y)) };
    });
  }

  // ---------- camera state ----------
  let mode = 'galaxy', zFrom = 0, zDir = 1, zStart = 0, zCur = 0, clock = 3;
  const ZOOM_S = 2.0;
  const ease3 = (z) => (z < 0.5 ? 4 * z * z * z : 1 - Math.pow(-2 * z + 2, 3) / 2);

  function draw(t) {
    px.clearRect(0, 0, PW, PH); sm.clearRect(0, 0, 1200, 720); fr.clearRect(0, 0, 1200, 720);
    g = px;
    let z = mode === 'system' ? 1 : 0;
    if (mode === 'zoom') {
      z = cl(zFrom + zDir * (t - zStart) / ZOOM_S); if (zFrom + zDir * (t - zStart) / ZOOM_S >= 1) z = 1;
      if (zDir > 0 && z >= 1) mode = 'system'; else if (zDir < 0 && z <= 0) mode = 'galaxy';
    }
    zCur = z;
    bgStars(t);
    let gal = null, sys = null;
    const e = ease3(z);
    if (mode !== 'system') {
      // the camera flies to acme-shop by re-projecting points (pixels stay crisp); the dust fades as it streaks past
      const fx = OFF[0].x, fy = OFF[0].y;
      const cam = { f: { x: fx, y: fy }, s: 1 + e * e * 14, o: { x: fx + (SYS.cx - fx) * e, y: fy + (SYS.cy - fy) * e }, hideFirst: e > 0, e };
      gal = drawGalaxy(t, cl(1 - e * 1.6), cam);
      if (e > 0) sys = drawSystem(t, Math.min(1, Math.pow(Math.min(1, e / 0.45), 1.4)), { ox: cam.o.x, oy: cam.o.y, k: Math.min(1, 0.06 + e * 1.02) }); // the picked star becomes the sun (brief-27 3-11 crossfade)
    } else sys = drawSystem(t, 1, null);

    // tags crossfade (cosmos3): galaxy tags fade out over the first 20% of the zoom, system tags fade in from 60%
    // and follow the unfolding orbits; while the camera is home each layer is fully on
    const gA = gal ? cl(1 - e / 0.2) : 0;
    const sA = sys ? (mode === 'system' ? 1 : cl((e - 0.6) / 0.4)) : 0;
    layerAlpha(GL, gA); layerAlpha(SL, sA);
    GT.forEach((tg, i) => {
      if (!(gA > 0)) { place(tg, 0, 0, false); return; } // the picked star's tag fades with the layer too (cosmos3), no pop at e = 0
      const o = OFF[i]; // galaxy tags stay where they were and only fade while the camera leaves (cosmos3)
      place(tg, o.x + 17, o.y - 30, true);
      line(o.x + 4, o.y - 4, o.x + 17, o.y - 17, LINE.galaxy, gA);
    });
    if (sA > 0) {
      const c = sys.sun, lay = layoutTags(sys, reduce, mode === 'system' ? 0.08 : 0.25);
      lay.forEach((L) => { place(L.tg, L.x, L.y, true); line(L.p.x, L.p.y, L.ax, L.ay, L.p.a.k === 'wait' ? LINE.wait : L.p.a.k === 'err' ? LINE.err : LINE.base, sA); });
      place(GATE_TAG, sys.gate.x + 8, sys.gate.y - 30, true);
      const lx = c.x - 58, ly = c.y + 58;
      place(LEAD_TAG, lx, ly, true);
      line(c.x, c.y + 16 * KSlast, c.x, ly, LINE.lead, sA); // lead tag hangs under the sun on a vertical line
    } else { ST.forEach((tg) => { place(tg, 0, 0, false); tg.placed = false; }); place(GATE_TAG, 0, 0, false); place(LEAD_TAG, 0, 0, false); }
  }
  function layerAlpha(L, a) { const v = a.toFixed(3); if (L.v !== v) { L.v = v; L.el.style.opacity = v; } }

  // ---------- loop: runs only while visible ----------
  let raf = 0, last = 0, onScreen = true, SC = 0.8;
  const STEP_MAX = 4;
  const stats = {};
  function frame(now) {
    raf = 0;
    const dt = Math.min(0.05, (now - last) / 1000); last = now; clock += dt;
    const t0 = performance.now(); const m = mode === 'zoom' ? (zDir > 0 ? 'zoom' : 'unzoom') : mode;
    draw(clock);
    const ms = performance.now() - t0, s = stats[m] || (stats[m] = { n: 0, sum: 0, worst: 0, gapWorst: 0 });
    s.n++; s.sum += ms; s.worst = Math.max(s.worst, ms); if (s.n > 2) s.gapWorst = Math.max(s.gapWorst, dt * 1000);
    sched();
  }
  function sched() {
    const run = !reduce && onScreen && !document.hidden;
    if (run && !raf) { if (!last || performance.now() - last > 100) last = performance.now(); raf = requestAnimationFrame(frame); }
    if (!run && raf) { cancelAnimationFrame(raf); raf = 0; }
  }
  const still = () => { if (reduce) draw(clock); };
  document.addEventListener('visibilitychange', () => { last = 0; sched(); });
  if ('IntersectionObserver' in window) { // the universe shows through the chapters only; below them the page is opaque
    const seen = new Set();
    const io = new IntersectionObserver((es) => { es.forEach((en) => (en.isIntersecting ? seen.add(en.target) : seen.delete(en.target))); onScreen = seen.size > 0; last = 0; sched(); });
    document.querySelectorAll('main .ch, main .end').forEach((el) => io.observe(el));
  }

  function fit() { // brief-24 3-1: centre at 64% / 46%, size min(w·.66/1200, h·.86/720); phones: lower 55% of the screen
    const W = window.innerWidth, H = window.innerHeight, narrow = W <= 760;
    const sc = narrow ? Math.min(W * 1.12 / 1200, H * 0.55 / 720) : Math.min(W * 0.66 / 1200, H * 0.86 / 720);
    SC = sc;
    stage.style.setProperty('--sc', sc.toFixed(4));
    stage.classList.toggle('tiny', sc < 0.5); // tags would be unreadable: hide them
  }
  const measure = () => ALL.forEach((tg) => { tg.w = (tg.el.offsetWidth || 140) / K; tg.h = (tg.el.offsetHeight || 38) / K; });
  window.addEventListener('resize', () => { fit(); measure(); still(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { measure(); still(); });
  document.addEventListener('langchange', () => { texts(); ST.forEach((tg) => { tg.placed = false; }); still(); });
  fit();

  // ---------- public: the page asks for a state; the camera eases there from wherever it is ----------
  function go(want, opts = {}) {
    const target = want === 'galaxy' ? 'galaxy' : 'system';
    if (reduce || opts.instant) {
      if (mode === target) return;
      const swap = () => { mode = target; zCur = target === 'system' ? 1 : 0; ST.forEach((tg) => { tg.placed = false; }); draw(clock); };
      if (reduce && !opts.instant && stage.animate) {
        stage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 100 }).finished.then(() => { swap(); stage.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100 }); });
      } else swap();
      return;
    }
    const cur = mode === 'system' ? 1 : mode === 'galaxy' ? 0 : zCur;
    if (target === 'system') { if (mode === 'system' || (mode === 'zoom' && zDir > 0)) return; zDir = 1; }
    else { if (mode === 'galaxy' || (mode === 'zoom' && zDir < 0)) return; zDir = -1; }
    mode = 'zoom'; zFrom = cur; zStart = clock; // rewind from the current point: no jump
  }
  texts();
  draw(clock);
  sched();
  window.omaCosmos = { go, ready: true, stats: () => JSON.parse(JSON.stringify(stats)), state: () => ({ mode, z: zCur }) };
  document.dispatchEvent(new CustomEvent('cosmosready'));
})();
