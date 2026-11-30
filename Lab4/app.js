/* Ledgerleaf Field Companion – app.js (ES module, main thread).

   The seven APIs form one chain:
   Geolocation → entry form (draft in Session Storage) → IndexedDB → Web Worker (P1)
   → Canvas (P2), with Local Storage settings shaping the worker and the canvas,
   and the Service Worker caching all of it for offline use. */
import { $, $$, toast, banner, initMotion } from './js/ui.js';
import { CATEGORIES, LS_KEY } from './js/domain.js';
import { loadSettings, saveSettings, resetSettings, storageAvailable, DEFAULTS } from './js/settings.js';

const state = {
  swReg: null,
  installEvent: null,
  settings: null
};

// ------------------------------------------------------------------ Task 2: Local Storage settings
const mql = window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = state.settings.theme;
  const dark = t === 'dark' || (t === 'auto' && mql.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('meta[name="theme-color"]').content = dark ? '#0e1a14' : '#173326';
}

function fillSettingsForm() {
  const f = $('#settingsForm');
  const s = state.settings;
  for (const k of Object.keys(DEFAULTS)) {
    const el = f.elements[k];
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!s[k]; else el.value = s[k];
  }
  $('#wLabel').textContent = s.windowSize;
  $('#welcomeLine').textContent = s.repName ? `${s.repName}'s GST field companion` : 'GST field companion for sales reps visiting shops';
}

function readSettingsForm() {
  const f = $('#settingsForm');
  const out = {};
  for (const k of Object.keys(DEFAULTS)) {
    const el = f.elements[k];
    if (!el) continue;
    out[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
  }
  return out;
}

/** Tells every consumer (form, worker, canvas) which settings changed. */
function settingsChanged(prev, next, source) {
  const changed = Object.keys(next).filter((k) => prev[k] !== next[k]);
  if (changed.includes('theme')) applyTheme();
  fillSettingsForm();
  document.dispatchEvent(new CustomEvent('app:settings', { detail: { settings: next, changed, source } }));
}

function bindSettings() {
  const loaded = loadSettings();
  state.settings = loaded.settings;
  if (loaded.error) toast('Settings reset', loaded.error, { type: 'warn' });
  if (!storageAvailable()) banner('Local Storage is blocked (private mode or site data disabled). Settings will be forgotten when you close this page.');
  applyTheme(); fillSettingsForm();
  const chip = $('#settingsChip');
  const paintChip = (txt, cls) => { chip.textContent = txt; chip.className = 'chip ' + (cls || ''); };
  paintChip(loaded.stored ? 'Loaded from Local Storage' : 'Defaults', loaded.stored ? 'ok' : '');

  $('#settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const bad = [...f.querySelectorAll('input[type=number]')].filter((el) => !el.checkValidity());
    f.querySelectorAll('.invalid').forEach((el) => el.classList.remove('invalid'));
    if (bad.length) {
      bad.forEach((el) => el.classList.add('invalid'));
      toast('Check the highlighted settings', `${bad[0].closest('label').querySelector('span').textContent} must be between ${bad[0].min} and ${bad[0].max}.`, { type: 'error' });
      return;
    }
    const prev = state.settings;
    try {
      state.settings = await saveSettings(readSettingsForm());
      paintChip('Saved · just now', 'ok');
      settingsChanged(prev, state.settings, 'form');
      toast('Settings saved', 'Analysis and chart will use them straight away.');
    } catch (err) {
      paintChip('Not saved', 'bad');
      toast('Could not save settings', err.message, { type: 'error' });
    }
  });

  $('#resetSettings').addEventListener('click', () => {
    const prev = state.settings;
    state.settings = resetSettings();
    paintChip('Reset to defaults', 'warn');
    settingsChanged(prev, state.settings, 'reset');
    toast('Settings reset', 'Window W = 6, spike 40 %, leaf palette.');
  });

  // Another tab saved settings → pick them up here (storage event).
  window.addEventListener('storage', (e) => {
    if (e.key !== LS_KEY) return;
    const prev = state.settings;
    state.settings = loadSettings().settings;
    paintChip('Updated from another tab', 'ok');
    settingsChanged(prev, state.settings, 'other-tab');
  });
  mql.addEventListener && mql.addEventListener('change', () => { if (state.settings.theme === 'auto') applyTheme(); });
}

// ------------------------------------------------------------------ Task 1: PWA shell
function setNetworkBadge() {
  const online = navigator.onLine;
  const badge = $('#netBadge');
  badge.classList.toggle('offline', !online);
  badge.querySelector('span').textContent = online ? 'Online' : 'Offline';
  badge.title = online ? 'Connected' : 'No connection: everything still works, entries will sync later';
  $('#netState').textContent = online ? 'online' : 'offline';
}

function bindNetwork() {
  setNetworkBadge();
  window.addEventListener('online', () => { setNetworkBadge(); toast('Back online', 'Queued entries will sync now.'); document.dispatchEvent(new CustomEvent('app:online')); });
  window.addEventListener('offline', () => { setNetworkBadge(); toast('You are offline', 'Keep recording: entries are saved on this phone.', { type: 'warn' }); });
}

async function renderCaches() {
  const list = $('#cacheList');
  if (!('caches' in window)) { list.innerHTML = '<li>Cache Storage unavailable</li>'; return; }
  try {
    const keys = await caches.keys();
    const current = await currentCacheName();
    list.innerHTML = keys.length ? keys.map((k) => `<li class="${k === current ? 'current' : ''}">${k}</li>`).join('') : '<li>empty</li>';
    if (current) $('#cacheNameInline').textContent = current;
  } catch (err) { list.innerHTML = `<li>${err.message}</li>`; }
}

/** Ask the active Service Worker which cache it uses (wrapped in a Promise). */
function currentCacheName() {
  return new Promise((resolve) => {
    const ctrl = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (!ctrl) { resolve(null); return; }
    const onMsg = (e) => { if (e.data && e.data.type === 'cache-name') { navigator.serviceWorker.removeEventListener('message', onMsg); resolve(e.data.cache); } };
    navigator.serviceWorker.addEventListener('message', onMsg);
    ctrl.postMessage('cache-name');
    setTimeout(() => resolve(null), 1500);
  });
}

function renderSwState() {
  const reg = state.swReg;
  const sw = reg && (reg.active || reg.waiting || reg.installing);
  const chip = $('#swChip');
  $('#swState').textContent = sw ? sw.state : 'not registered';
  $('#swControl').textContent = navigator.serviceWorker && navigator.serviceWorker.controller ? 'yes' : 'not yet (reload once)';
  chip.textContent = sw ? sw.state : 'none';
  chip.className = 'chip ' + (sw && sw.state === 'activated' ? 'ok' : sw ? 'warn' : 'bad');
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    $('#swChip').textContent = 'unsupported'; $('#swChip').className = 'chip bad';
    $('#swState').textContent = 'Service Workers need a secure context (https or localhost).';
    return;
  }
  try {
    state.swReg = await navigator.serviceWorker.register('./service-worker.js');
    const track = (sw) => sw && sw.addEventListener('statechange', () => { renderSwState(); renderCaches(); });
    track(state.swReg.installing); track(state.swReg.waiting); track(state.swReg.active);
    state.swReg.addEventListener('updatefound', () => track(state.swReg.installing));
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'sw-activated') {
        renderCaches();
        if (e.data.deleted && e.data.deleted.length) toast('App updated', `Now using ${e.data.cache}. Removed ${e.data.deleted.join(', ')}.`);
      }
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => { renderSwState(); renderCaches(); });
    await navigator.serviceWorker.ready;
    renderSwState(); renderCaches();
  } catch (err) {
    $('#swChip').textContent = 'failed'; $('#swChip').className = 'chip bad';
    $('#swState').textContent = err.message;
    toast('Offline mode unavailable', err.message, { type: 'error' });
  }
  $('#swUpdate').addEventListener('click', async () => {
    if (!state.swReg) return;
    try { await state.swReg.update(); toast('Checked for updates', 'If a new version exists it activates on the next reload.'); renderSwState(); renderCaches(); }
    catch (err) { toast('Update check failed', err.message, { type: 'error' }); }
  });
}

function bindInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installEvent = e;
    $('#installBtn').hidden = false;
  });
  $('#installBtn').addEventListener('click', async () => {
    if (!state.installEvent) return;
    state.installEvent.prompt();
    const choice = await state.installEvent.userChoice;
    state.installEvent = null;
    $('#installBtn').hidden = true;
    toast(choice.outcome === 'accepted' ? 'Installed' : 'Install dismissed', choice.outcome === 'accepted' ? 'Open Field GST from your home screen.' : '');
  });
  window.addEventListener('appinstalled', () => { $('#installBtn').hidden = true; });
}

function bindNav() {
  const burger = $('#burger');
  burger.addEventListener('click', () => {
    const open = document.body.classList.toggle('nav-open');
    burger.setAttribute('aria-expanded', String(open));
  });
  $$('.nav a').forEach((a) => a.addEventListener('click', () => { document.body.classList.remove('nav-open'); burger.setAttribute('aria-expanded', 'false'); }));
  $('#themeToggle').addEventListener('click', async () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    const prev = state.settings;
    try {
      state.settings = await saveSettings({ ...prev, theme: dark ? 'light' : 'dark' });
      settingsChanged(prev, state.settings, 'toggle');
    } catch (err) { toast('Theme not saved', err.message, { type: 'error' }); }
  });
}

function fillCategorySelects() {
  const opts = CATEGORIES.map((c) => `<option value="${c.key}">${c.label} · ${c.rate}% GST</option>`).join('');
  $('#categorySelect').innerHTML = opts;
  $('#defaultCategorySelect').innerHTML = opts;
  $('#filterCategory').innerHTML = '<option value="">All categories</option>' + opts;
}

async function boot() {
  fillCategorySelects();
  bindSettings();
  bindNav();
  bindNetwork();
  bindInstall();
  initMotion();
  await registerServiceWorker();
}

boot();
