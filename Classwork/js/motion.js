/* Ledgerleaf – motion layer: preloader, split-text, scroll reveals, count-ups,
   magnetic buttons, parallax leaves and the active-section nav underline.
   Turned off entirely when the user switches motion off (saved in Local Storage)
   or the OS asks for reduced motion. */
(function (global) {
  'use strict';
  const doc = document;
  const root = doc.documentElement;
  const reduced = () => root.classList.contains('no-motion');

  function splitWords(el) {
    if (el.dataset.split) return;
    el.dataset.split = '1';
    const walk = (node) => {
      [...node.childNodes].forEach((child) => {
        if (child.nodeType === 3) {
          const frag = doc.createDocumentFragment();
          child.textContent.split(/(\s+)/).forEach((part) => {
            if (!part) return;
            if (/^\s+$/.test(part)) { frag.appendChild(doc.createTextNode(part)); return; }
            const outer = doc.createElement('span'); outer.className = 'w';
            const inner = doc.createElement('span'); inner.className = 'wi'; inner.textContent = part;
            outer.appendChild(inner); frag.appendChild(outer);
          });
          child.replaceWith(frag);
        } else if (child.nodeType === 1) walk(child);
      });
    };
    walk(el);
    el.querySelectorAll('.wi').forEach((w, i) => { w.style.transitionDelay = (i * 55) + 'ms'; });
  }

  let revealObserver = null;
  function observeReveals(scope) {
    const els = (scope || doc).querySelectorAll('[data-reveal]:not(.is-in), [data-split-reveal]:not(.is-in)');
    if (reduced() || !('IntersectionObserver' in global)) { els.forEach((el) => el.classList.add('is-in')); return; }
    if (!revealObserver) {
      revealObserver = new IntersectionObserver((entries) => {
        entries.forEach((en) => {
          if (!en.isIntersecting) return;
          const el = en.target;
          const delay = Number(el.dataset.delay || 0);
          setTimeout(() => el.classList.add('is-in'), delay);
          revealObserver.unobserve(el);
          el.querySelectorAll('[data-count]').forEach(countUp);
        });
      }, { threshold: 0.14, rootMargin: '0px 0px -6% 0px' });
    }
    els.forEach((el) => revealObserver.observe(el));
  }

  function countUp(el) {
    const target = Number(el.dataset.count || 0);
    const format = el.dataset.format || 'int';
    const render = (v) => {
      if (format === 'money') el.textContent = global.LL.fmtCompact(v);
      else el.textContent = Math.round(v).toLocaleString('en-IN');
    };
    if (reduced()) { render(target); return; }
    const start = performance.now(), dur = 1300;
    const from = Number(el.dataset.from || 0);
    const step = (now) => {
      const t = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - t, 4);
      render(from + (target - from) * eased);
      if (t < 1) requestAnimationFrame(step); else el.dataset.from = target;
    };
    requestAnimationFrame(step);
  }

  function magnetic() {
    doc.querySelectorAll('.magnetic').forEach((btn) => {
      btn.addEventListener('pointermove', (e) => {
        if (reduced() || e.pointerType !== 'mouse') return;
        const r = btn.getBoundingClientRect();
        const x = (e.clientX - r.left - r.width / 2) * 0.25;
        const y = (e.clientY - r.top - r.height / 2) * 0.35;
        btn.style.transform = `translate(${x}px, ${y}px)`;
      });
      btn.addEventListener('pointerleave', () => { btn.style.transform = ''; });
    });
  }

  function parallax() {
    const layers = doc.querySelectorAll('[data-parallax]');
    let ticking = false;
    const update = () => {
      ticking = false;
      if (reduced()) return;
      const y = global.scrollY;
      layers.forEach((l) => {
        const speed = Number(l.dataset.parallax);
        l.style.translate = `0 ${(y * speed).toFixed(1)}px`;
      });
    };
    global.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    // gentle mouse drift on the hero leaves
    const hero = doc.querySelector('.hero');
    if (hero) hero.addEventListener('pointermove', (e) => {
      if (reduced() || e.pointerType !== 'mouse') return;
      const dx = (e.clientX / global.innerWidth - 0.5), dy = (e.clientY / global.innerHeight - 0.5);
      hero.style.setProperty('--mx', dx.toFixed(3));
      hero.style.setProperty('--my', dy.toFixed(3));
    });
  }

  function headerOnScroll() {
    const header = doc.querySelector('.site-header');
    let last = 0;
    global.addEventListener('scroll', () => {
      const y = global.scrollY;
      header.classList.toggle('is-scrolled', y > 24);
      header.classList.toggle('is-hidden', y > last && y > 400 && !doc.body.classList.contains('nav-open'));
      last = y;
      const p = y / Math.max(1, doc.documentElement.scrollHeight - global.innerHeight);
      root.style.setProperty('--scroll', p.toFixed(4));
    }, { passive: true });
  }

  function activeNav() {
    if (!('IntersectionObserver' in global)) return;
    const links = [...doc.querySelectorAll('.nav a[href^="#"]')];
    const obs = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        links.forEach((a) => a.classList.toggle('is-active', a.getAttribute('href') === '#' + en.target.id));
        global.dispatchEvent(new CustomEvent('ll:section', { detail: en.target.id }));
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    links.forEach((a) => { const s = doc.querySelector(a.getAttribute('href')); if (s) obs.observe(s); });
  }

  function preloader(done) {
    const pre = doc.getElementById('preloader');
    const finish = () => {
      if (pre) { pre.classList.add('is-done'); setTimeout(() => pre.remove(), 900); }
      doc.body.classList.add('is-loaded');
      done && done();
    };
    if (!pre || reduced()) { finish(); return; }
    const bar = pre.querySelector('.pre-count');
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 1100);
      if (bar) bar.textContent = String(Math.round(t * 100)).padStart(3, '0');
      if (t < 1) requestAnimationFrame(tick); else setTimeout(finish, 150);
    };
    requestAnimationFrame(tick);
  }

  function init(onReady) {
    doc.querySelectorAll('[data-split-reveal]').forEach(splitWords);
    magnetic(); parallax(); headerOnScroll(); activeNav();
    preloader(() => { observeReveals(); onReady && onReady(); });
  }

  global.LL = global.LL || {};
  global.LL.Motion = { init, observeReveals, countUp, splitWords };
})(window);
