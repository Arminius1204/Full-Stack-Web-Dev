/* Ledgerleaf Field Companion – UI helpers: DOM, formatting, toasts, dialogs and motion. */

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
const inr0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
export const fmtINR = (r) => inr.format(Number(r) || 0);
export const fmtINR0 = (r) => inr0.format(Number(r) || 0);
export function fmtCompact(r) {
  r = Number(r) || 0;
  if (Math.abs(r) >= 1e7) return '₹' + (r / 1e7).toFixed(2) + ' Cr';
  if (Math.abs(r) >= 1e5) return '₹' + (r / 1e5).toFixed(2) + ' L';
  if (Math.abs(r) >= 1e3) return '₹' + (r / 1e3).toFixed(1) + 'k';
  return fmtINR0(r);
}
export const fmtDateTime = (ts) => new Date(ts).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
export function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return s + ' s ago';
  const m = Math.round(s / 60); if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60); if (h < 24) return h + ' hr ago';
  const d = Math.round(h / 24); return d + ' day' + (d > 1 ? 's' : '') + ' ago';
}
export const fmtBytes = (n) => {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
};

export function toast(title, msg, opts = {}) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + (opts.type || '');
  el.setAttribute('role', opts.type === 'error' ? 'alert' : 'status');
  el.innerHTML = `<div><b>${esc(title)}</b>${msg ? `<span>${esc(msg)}</span>` : ''}</div>`;
  if (opts.action) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = opts.action.label;
    b.addEventListener('click', () => { opts.action.fn(); close(); });
    el.appendChild(b);
  }
  box.appendChild(el);
  while (box.children.length > 4) box.firstElementChild.remove();
  let timer = setTimeout(close, opts.timeout || 4800);
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', () => { timer = setTimeout(close, 2000); });
  function close() { el.classList.add('out'); setTimeout(() => el.remove(), 350); }
}

export function banner(html, dismissable = true) {
  const b = $('#banner');
  b.innerHTML = `<span>${html}</span>` + (dismissable ? '<button type="button">Dismiss</button>' : '');
  b.hidden = false;
  const btn = b.querySelector('button');
  if (btn) btn.onclick = () => { b.hidden = true; };
}

/** Promise-based confirm built on <dialog>. Resolves true when the user confirms. */
export function confirmBox(title, text, okLabel = 'Delete') {
  const dlg = $('#confirmDialog');
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  $('#confirmOk').textContent = okLabel;
  if (typeof dlg.showModal !== 'function') return Promise.resolve(window.confirm(title + '\n' + text));
  return new Promise((resolve) => {
    dlg.returnValue = '';
    dlg.showModal();
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
  });
}

// ------------------------------------------------------------------ motion
const root = document.documentElement;
const reduced = () => root.classList.contains('no-motion');

function splitWords(el) {
  if (el.dataset.split) return;
  el.dataset.split = '1';
  const walk = (node) => {
    [...node.childNodes].forEach((child) => {
      if (child.nodeType === 3) {
        const frag = document.createDocumentFragment();
        child.textContent.split(/(\s+)/).forEach((part) => {
          if (!part) return;
          if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); return; }
          const o = document.createElement('span'); o.className = 'w';
          const i = document.createElement('span'); i.className = 'wi'; i.textContent = part;
          o.appendChild(i); frag.appendChild(o);
        });
        child.replaceWith(frag);
      } else if (child.nodeType === 1) walk(child);
    });
  };
  walk(el);
  el.querySelectorAll('.wi').forEach((w, i) => { w.style.transitionDelay = (i * 55) + 'ms'; });
}

function observeReveals() {
  const els = $$('[data-reveal], [data-split-reveal]');
  if (reduced() || !('IntersectionObserver' in window)) { els.forEach((el) => el.classList.add('is-in')); return; }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      setTimeout(() => en.target.classList.add('is-in'), Number(en.target.dataset.delay || 0));
      io.unobserve(en.target);
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
  els.forEach((el) => io.observe(el));
}

export function countUp(el, target) {
  const from = Number(el.dataset.from || 0);
  el.dataset.from = target;
  if (reduced() || from === target) { el.textContent = Math.round(target).toLocaleString('en-IN'); return; }
  const start = performance.now(), dur = 900;
  const step = (now) => {
    const t = Math.min(1, (now - start) / dur);
    el.textContent = Math.round(from + (target - from) * (1 - Math.pow(1 - t, 4))).toLocaleString('en-IN');
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function magnetic() {
  $$('.magnetic').forEach((btn) => {
    btn.addEventListener('pointermove', (e) => {
      if (reduced() || e.pointerType !== 'mouse') return;
      const r = btn.getBoundingClientRect();
      btn.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.25}px, ${(e.clientY - r.top - r.height / 2) * 0.35}px)`;
    });
    btn.addEventListener('pointerleave', () => { btn.style.transform = ''; });
  });
}

function parallaxAndHeader() {
  const layers = $$('[data-parallax]');
  const header = $('.site-header');
  let last = 0, ticking = false;
  const update = () => {
    ticking = false;
    const y = window.scrollY;
    if (!reduced()) layers.forEach((l) => { l.style.translate = `0 ${(y * Number(l.dataset.parallax)).toFixed(1)}px`; });
    header.classList.toggle('is-scrolled', y > 24);
    header.classList.toggle('is-hidden', y > last && y > 400 && !document.body.classList.contains('nav-open'));
    last = y;
    root.style.setProperty('--scroll', (y / Math.max(1, root.scrollHeight - window.innerHeight)).toFixed(4));
  };
  window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  const hero = $('.hero');
  hero.addEventListener('pointermove', (e) => {
    if (reduced() || e.pointerType !== 'mouse') return;
    hero.style.setProperty('--mx', (e.clientX / window.innerWidth - 0.5).toFixed(3));
    hero.style.setProperty('--my', (e.clientY / window.innerHeight - 0.5).toFixed(3));
  });
}

function activeNav() {
  if (!('IntersectionObserver' in window)) return;
  const links = $$('.nav a[href^="#"]');
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (en.isIntersecting) links.forEach((a) => a.classList.toggle('is-active', a.getAttribute('href') === '#' + en.target.id));
    });
  }, { rootMargin: '-45% 0px -50% 0px' });
  links.forEach((a) => { const s = $(a.getAttribute('href')); if (s) io.observe(s); });
}

function preloader() {
  return new Promise((resolve) => {
    const pre = $('#preloader');
    const finish = () => {
      if (pre) { pre.classList.add('is-done'); setTimeout(() => pre.remove(), 900); }
      document.body.classList.add('is-loaded');
      resolve();
    };
    if (!pre || reduced()) { finish(); return; }
    const count = pre.querySelector('.pre-count');
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 900);
      count.textContent = String(Math.round(t * 100)).padStart(3, '0');
      if (t < 1) requestAnimationFrame(tick); else setTimeout(finish, 120);
    };
    requestAnimationFrame(tick);
  });
}

export async function initMotion() {
  $$('[data-split-reveal]').forEach(splitWords);
  magnetic(); parallaxAndHeader(); activeNav();
  await preloader();
  observeReveals();
}
