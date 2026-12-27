// SaturnLoft landing — animated dotted (pixel-halftone) Saturn for the hero. Original art drawn in code.
// Same geometry as assets/saturn-dither.png (the static fallback). No network, no dependencies.
// Motion: bands drift (rotation) + a storm crosses the face, light runs around the ring, gentle float.
// Pauses off-screen / in hidden tabs; prefers-reduced-motion keeps the static PNG.
'use strict';
(function () {
  const canvas = document.getElementById('saturn');
  const still = document.getElementById('saturn-still');
  if (!canvas || !canvas.getContext) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return; // keep the PNG

  const W = 1600, H = 760, CELL = 6, cx = W / 2, cy = 470, R = 280;
  const tilt = -0.18, A = R * 2.05, B = R * 0.42, IN = 0.62;
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  canvas.width = W; canvas.height = H; // same box as the PNG; the float is ±6px (bottom is hidden behind the office anyway)
  const g = canvas.getContext('2d');

  // precompute every cell once; per frame only the modulation changes
  const cells = [];
  for (let gy = 0; gy < H; gy += CELL) {
    for (let gx = 0; gx < W; gx += CELL) {
      const x = gx + CELL / 2, y = gy + CELL / 2, dx = x - cx, dy = y - cy;
      const u = dx * ct + dy * st, v = -dx * st + dy * ct;
      const rr = Math.hypot(u / A, v / B);
      const inRing = rr > IN && rr < 1 && !(rr > 0.8 && rr < 0.84);
      const pd = Math.hypot(dx, dy) / R;
      let kind = 0, base = 0, tint = 0, lon = 0, lat = 0, ang = 0;
      if (inRing && v > 0) { kind = 2; base = Math.max(0, 1 - Math.abs(rr - 0.78) / 0.22); tint = 0.2; ang = Math.atan2(v / B, u / A); }
      else if (pd <= 1) {
        const nz = Math.sqrt(1 - pd * pd);
        base = Math.max(0, (dx / R) * -0.45 + (dy / R) * -0.7 + nz * 0.55); // light from upper-left
        kind = 1; tint = 0.55; lat = dy / R; lon = Math.atan2(dx / R, nz);
      } else if (inRing) { kind = 3; base = Math.max(0, 1 - Math.abs(rr - 0.78) / 0.22); tint = 0.2; ang = Math.atan2(v / B, u / A); }
      else { const halo = Math.max(0, 1 - (pd - 1) / 0.35); if (halo <= 0.02) continue; kind = 4; base = halo * halo; tint = 0.8; }
      cells.push({ gx, gy, kind, base, tint, lon, lat, ang, u2: (u / A) * 2, seed: Math.sin(gx * 12.9898 + gy * 78.233) * 43758.5453 % 1 });
    }
  }
  const color = (tint) => `${Math.round(232 - tint * 60)},${Math.round(236 - tint * 70)},255`;
  const cols = { 0.2: color(0.2), 0.55: color(0.55), 0.8: color(0.8) };

  function frame(t) {
    g.clearRect(0, 0, canvas.width, canvas.height);
    const oy = Math.round(Math.sin(t * 0.35) * 6); // float ±6px
    const spin = t * 0.12;                               // planet rotation (rad/s)
    const run = t * 0.5;                                 // light running around the ring
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      let it;
      if (c.kind === 1) {
        const lon = c.lon + spin;
        const band = 0.12 * Math.sin(c.lat * 18 + Math.sin(lon * 3) * 1.2);
        const storm = Math.exp(-(((Math.sin((lon - 1.2) / 2)) * 6) ** 2 + ((c.lat - 0.28) * 9) ** 2)) * 0.35; // storm crossing the face
        it = Math.min(1, Math.pow(c.base, 1.4) * 0.95 + (band + storm) * c.base);
      } else if (c.kind === 2) {
        it = (0.35 + 0.55 * c.base * (0.6 + 0.4 * Math.cos(c.u2))) * (0.72 + 0.28 * Math.sin(c.ang * 3 - run));
      } else if (c.kind === 3) {
        it = (0.25 + 0.45 * c.base) * (0.72 + 0.28 * Math.sin(c.ang * 3 - run));
      } else {
        it = c.base * 0.22 * (0.8 + 0.2 * Math.sin(t * 1.3 + c.seed * 40)); // halo twinkle
      }
      if (it < 0.04) continue;
      const s = Math.max(1, Math.round(it * (CELL - 1))), o = (CELL - s) >> 1;
      g.fillStyle = `rgba(${cols[c.tint]},${(0.55 + 0.45 * it).toFixed(2)})`;
      g.fillRect(c.gx + o, c.gy + o + oy, s, s);
    }
  }

  let running = false, visible = true, start = performance.now(), last = 0;
  function loop(now) {
    if (!running) return;
    if (now - last > 1000 / 24) { last = now; frame((now - start) / 1000); } // 24 fps is plenty for a slow drift
    requestAnimationFrame(loop);
  }
  function update() {
    const should = visible && !document.hidden;
    if (should && !running) { running = true; requestAnimationFrame(loop); }
    if (!should) running = false;
  }
  frame(0);
  canvas.classList.add('on'); if (still) still.classList.add('off'); // swap the PNG for the live canvas
  if ('IntersectionObserver' in window) new IntersectionObserver((es) => { visible = es[0].isIntersecting; update(); }).observe(canvas);
  document.addEventListener('visibilitychange', update);
  update();
})();
