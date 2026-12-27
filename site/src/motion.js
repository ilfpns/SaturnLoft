// {{NAME}} landing motion (design: landing/motion-direction.md): scroll reveals, hero parallax, twinkling stars, a rare shooting star.
// Transform/opacity only. Off under prefers-reduced-motion. Content never waits for this file: the hero entrance is pure CSS and
// the reveal classes are added here, so without JS everything is simply visible.
'use strict';
(function () {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const hero = document.querySelector('.hero');
  let heroOn = true;

  // scroll reveals (once). Things already on screen stay as they are (no hide-then-show flash).
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }), { rootMargin: '0px 0px -8% 0px' });
    const stagger = new Set(['pgrid', 'offer', 'privacy', 'final']);
    document.querySelectorAll('.works, .section .head, .privacy > :not(.pgrid), .feature, .pgrid li, .offer > *, .final > *').forEach((el) => {
      if (el.getBoundingClientRect().top < innerHeight) return;
      const p = el.parentElement;
      if ([...p.classList].some((c) => stagger.has(c))) el.style.setProperty('--rd', `${Math.min([...p.children].indexOf(el), 4) * 80}ms`);
      el.classList.add('reveal');
      io.observe(el);
    });
    if (hero) new IntersectionObserver((es) => { heroOn = es[0].isIntersecting; if (heroOn) kick(); }).observe(hero);
  }

  // parallax on the wrappers (Saturn ≤ 12px, office ≤ 4px, opposite ways), whole pixels; mouse only with a fine pointer
  const sky = document.querySelector('.sky');
  const dock = document.querySelector('.dock');
  const cur = [0, 0, 0, 0];
  let mx = 0, my = 0, raf = 0;
  const clamp = (v, m) => Math.max(-m, Math.min(m, v));
  function tick() {
    raf = 0;
    const p = hero ? Math.min(1, Math.max(0, scrollY / hero.offsetHeight)) : 0;
    const goal = [-mx * 8, clamp(p * 12 - my * 4, 12), mx * 3, clamp(my - p * 4, 4)];
    let moving = false;
    for (let i = 0; i < 4; i++) { cur[i] += (goal[i] - cur[i]) * 0.12; if (Math.abs(goal[i] - cur[i]) > 0.3) moving = true; }
    const r = cur.map(Math.round);
    sky.style.translate = `${r[0]}px ${r[1]}px`;
    dock.style.translate = `${r[2]}px ${r[3]}px`;
    if (moving) raf = requestAnimationFrame(tick);
  }
  function kick() { if (sky && dock && !raf && heroOn) raf = requestAnimationFrame(tick); }
  addEventListener('scroll', kick, { passive: true });
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    addEventListener('pointermove', (e) => { mx = (e.clientX / innerWidth) * 2 - 1; my = (e.clientY / innerHeight) * 2 - 1; kick(); }, { passive: true });
  }

  // ambient: ≤ 40 twinkling stars over the static field + one shooting star every 8–16 s (hero on screen, tab visible)
  const layer = document.createElement('div');
  layer.className = 'stars';
  layer.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 36; i++) {
    const s = document.createElement('i');
    s.style.left = `${(Math.random() * 100).toFixed(1)}vw`;
    s.style.top = `${(Math.random() * 100).toFixed(1)}vh`;
    s.style.setProperty('--tw', `${(4 + Math.random() * 5).toFixed(1)}s`);
    s.style.setProperty('--td', `${(-Math.random() * 9).toFixed(1)}s`);
    if (i % 4 === 0) s.className = 'b';
    layer.append(s);
  }
  const shoot = document.createElement('b');
  shoot.className = 'shoot';
  layer.append(shoot);
  document.body.prepend(layer);

  let timer = 0;
  function fire() {
    if (heroOn && !document.hidden) {
      const w = innerWidth;
      // start left or right of the text column, top 40% only; it travels down-left and stays off the centre
      const x = Math.random() < 0.5 ? w * (0.08 + Math.random() * 0.16) : w * (0.72 + Math.random() * 0.22);
      shoot.style.left = `${Math.round(x)}px`;
      shoot.style.top = `${Math.round(innerHeight * (0.04 + Math.random() * 0.3))}px`;
      shoot.style.setProperty('--dist', `${Math.round(Math.min(220, w * 0.15))}px`);
      shoot.classList.remove('go'); void shoot.offsetWidth; shoot.classList.add('go');
    }
    schedule();
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(fire, 8000 + Math.random() * 8000); }
  document.addEventListener('visibilitychange', () => (document.hidden ? clearTimeout(timer) : schedule()));
  schedule();
})();
