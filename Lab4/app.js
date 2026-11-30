/* Ledgerleaf Field Companion – app.js (ES module, main thread).

   The seven APIs form one chain:
   Geolocation → entry form (draft in Session Storage) → IndexedDB → Web Worker (P1)
   → Canvas (P2), with Local Storage settings shaping the worker and the canvas,
   and the Service Worker caching all of it for offline use. */
import { $, $$, toast, banner, initMotion, timeAgo, fmtINR, confirmBox } from './js/ui.js';
import { CATEGORIES, LS_KEY, gstFor } from './js/domain.js';
import { loadSettings, saveSettings, resetSettings, storageAvailable, DEFAULTS } from './js/settings.js';
import { AUTOSAVE_SECONDS, loadDraft, saveDraft, clearDraft, initTab } from './js/session.js';
import { getPosition, startTracking, stopTracking, haversine, permissionState, validCoords } from './js/geo.js';

const state = {
  swReg: null,
  installEvent: null,
  settings: null,
  tab: null,
  location: null,     // { lat, lon, accuracy, at, source: 'gps'|'watch'|'manual' } or null
  editingId: null,
  lastDraftSave: 0,
  watchId: null,
  trackUpdates: 0,
  lastGeoError: null
};

// ------------------------------------------------------------------ Task 4: Geolocation
function renderLocation(mode, title, detail) {
  const panel = $('#locPanel');
  const loc = state.location;
  if (!mode) {
    if (loc) {
      mode = state.watchId != null ? 'tracking' : 'found';
      title = `${loc.lat.toFixed(5)}°, ${loc.lon.toFixed(5)}°`;
      detail = loc.source === 'manual'
        ? 'Entered manually · accuracy unknown'
        : `Accuracy ±${loc.accuracy} m · ${loc.source === 'watch' ? 'live tracking' : 'GPS fix'} · ${timeAgo(loc.at)}`;
    } else if (state.lastGeoError) {
      mode = 'pending'; title = 'Location pending';
      detail = `${state.lastGeoError.title}. You can still save: the entry is stored as "location pending".`;
    } else { mode = ''; title = 'No location yet'; detail = 'Tap “Get location” at the shop.'; }
  }
  panel.className = 'loc-panel ' + mode;
  $('#locTitle').textContent = title;
  $('#locDetail').textContent = detail;
}

function openManual(open) {
  $('#manualFields').hidden = !open;
  $('#manualBtn').setAttribute('aria-expanded', String(open));
  $('#manualBtn').textContent = open ? 'Hide manual entry' : 'Enter manually';
}

function onGeoError(err) {
  state.lastGeoError = err;
  renderLocation('error', err.title, err.help);
  openManual(true); // never block the rep: offer manual coordinates straight away
  toast(err.title, err.help, { type: 'error', timeout: 7000 });
}

async function locateOnce() {
  const btn = $('#locateBtn');
  btn.disabled = true;
  renderLocation('searching', 'Finding the shop…', `High accuracy ${state.settings.highAccuracy ? 'on' : 'off'} · up to 10 s`);
  try {
    state.location = await getPosition(state.settings.highAccuracy);
    state.lastGeoError = null;
    renderLocation();
    autosave('location');
  } catch (err) {
    onGeoError(err);
  } finally { btn.disabled = false; }
}

function toggleTracking() {
  const btn = $('#trackBtn');
  if (state.watchId != null) {
    stopTracking(state.watchId);
    state.watchId = null;
    btn.setAttribute('aria-pressed', 'false'); btn.textContent = 'Start tracking';
    renderLocation();
    return;
  }
  state.trackUpdates = 0;
  let prev = null;
  state.watchId = startTracking((fix) => {
    state.trackUpdates++;
    const moved = prev ? Math.round(haversine(prev.lat, prev.lon, fix.lat, fix.lon)) : 0;
    prev = fix;
    state.location = fix; state.lastGeoError = null;
    $('#trackCount').textContent = `${state.trackUpdates} (moved ${moved} m)`;
    renderLocation(); autosave('tracking');
  }, (err) => {
    if (state.watchId != null) { stopTracking(state.watchId); state.watchId = null; }
    btn.setAttribute('aria-pressed', 'false'); btn.textContent = 'Start tracking';
    onGeoError(err);
  }, state.settings.highAccuracy);
  if (state.watchId != null) {
    btn.setAttribute('aria-pressed', 'true'); btn.textContent = 'Stop tracking';
    renderLocation('tracking', 'Tracking…', 'Location updates as you walk to the next shop.');
  }
}

function readManual() {
  const f = $('#entryForm');
  const lat = parseFloat(f.elements.manualLat.value), lon = parseFloat(f.elements.manualLon.value);
  const filled = f.elements.manualLat.value !== '' || f.elements.manualLon.value !== '';
  return { lat, lon, filled, ok: validCoords(lat, lon) };
}

function bindGeo() {
  $('#locateBtn').addEventListener('click', locateOnce);
  $('#trackBtn').addEventListener('click', toggleTracking);
  $('#manualBtn').addEventListener('click', () => openManual($('#manualFields').hidden));
  const onManual = () => {
    const m = readManual();
    const f = $('#entryForm');
    [f.elements.manualLat, f.elements.manualLon].forEach((el) => el.classList.toggle('invalid', m.filled && !m.ok));
    if (m.ok) { state.location = { lat: m.lat, lon: m.lon, accuracy: null, at: Date.now(), source: 'manual' }; renderLocation(); }
    else if (state.location && state.location.source === 'manual') { state.location = null; renderLocation(); }
  };
  $('#entryForm').elements.manualLat.addEventListener('input', onManual);
  $('#entryForm').elements.manualLon.addEventListener('input', onManual);
  document.addEventListener('app:draft-restored', () => { openManual(!$('#manualFields').hidden); renderLocation(); });
  document.addEventListener('app:form-reset', () => { state.lastGeoError = null; openManual(false); renderLocation(); });
  setInterval(() => { if (state.location && state.location.source !== 'manual') renderLocation(); }, 15000);
  openManual(!$('#manualFields').hidden); // sync button label with a restored draft
  renderLocation();
  permissionState().then((s) => { if (s === 'denied') { state.lastGeoError = { title: 'Location permission denied' }; renderLocation(); openManual(true); } });
}

// ------------------------------------------------------------------ Task 3: Session Storage draft
const FORM_FIELDS = ['shopName', 'billAmount', 'category', 'notes', 'manualLat', 'manualLon'];

function readForm() {
  const f = $('#entryForm');
  const d = {};
  FORM_FIELDS.forEach((k) => { d[k] = f.elements[k].value; });
  d.manualOpen = !$('#manualFields').hidden;
  d.location = state.location;
  d.editingId = state.editingId;
  return d;
}

const formHasContent = (d) => !!(d.shopName.trim() || d.billAmount || d.notes.trim() || d.location);

function autosave(reason) {
  const d = readForm();
  if (!formHasContent(d) && !state.editingId) { renderDraftChip(); return; }
  if (saveDraft(d)) state.lastDraftSave = Date.now();
  renderDraftChip(reason);
}

function renderDraftChip() {
  const chip = $('#draftChip');
  const d = readForm();
  if (state.editingId) { chip.textContent = `Editing #${state.editingId}`; chip.className = 'chip warn'; }
  else if (!formHasContent(d)) { chip.textContent = 'Empty draft'; chip.className = 'chip'; }
  else { chip.textContent = `Draft saved ${state.lastDraftSave ? timeAgo(state.lastDraftSave) : '…'}`; chip.className = 'chip ok'; }
  $('#autosaveInfo').textContent = `every ${AUTOSAVE_SECONDS} s · ${state.lastDraftSave ? timeAgo(state.lastDraftSave) : 'not yet'}`;
}

function updateFormDerived() {
  const f = $('#entryForm');
  const amt = Number(f.elements.billAmount.value) || 0;
  const cat = CATEGORIES.find((c) => c.key === f.elements.category.value) || CATEGORIES[0];
  $('#gstPreview').textContent = `GST ${cat.rate}%: ${fmtINR(gstFor(amt, cat.key))} · total ${fmtINR(amt + gstFor(amt, cat.key))}`;
  $('#notesCount').textContent = f.elements.notes.value.length;
}

function restoreDraft() {
  const d = loadDraft();
  const f = $('#entryForm');
  if (!d) { f.elements.category.value = state.settings.defaultCategory; updateFormDerived(); renderDraftChip(); return false; }
  FORM_FIELDS.forEach((k) => { if (d[k] != null) f.elements[k].value = d[k]; });
  $('#manualFields').hidden = !d.manualOpen;
  $('#manualBtn').setAttribute('aria-expanded', String(!!d.manualOpen));
  state.location = d.location || null;
  state.editingId = d.editingId || null;
  state.lastDraftSave = d.savedAt || 0;
  updateFormDerived(); renderDraftChip();
  document.dispatchEvent(new CustomEvent('app:draft-restored', { detail: d }));
  return formHasContent(d);
}

function resetForm() {
  const f = $('#entryForm');
  f.reset();
  f.querySelectorAll('.invalid').forEach((el) => el.classList.remove('invalid'));
  f.querySelectorAll('.hint[data-hint]').forEach((h) => { h.textContent = ''; h.className = 'hint'; });
  f.elements.category.value = state.settings.defaultCategory;
  state.location = null; state.editingId = null; state.lastDraftSave = 0;
  $('#manualFields').hidden = true; $('#manualBtn').setAttribute('aria-expanded', 'false');
  clearDraft();
  updateFormDerived(); renderDraftChip();
  document.dispatchEvent(new CustomEvent('app:form-reset'));
}

function bindDraft() {
  state.tab = initTab();
  $('#tabId').textContent = state.tab.id + (state.tab.fresh ? ' (new)' : ` (reload ${state.tab.reloads})`);
  $('#tabAdded').textContent = state.tab.added || 0;
  $('#statSession').textContent = state.tab.added || 0;

  const f = $('#entryForm');
  f.addEventListener('input', () => { updateFormDerived(); autosave('input'); });   // every input change
  setInterval(() => autosave('timer'), AUTOSAVE_SECONDS * 1000);                     // and every K seconds
  setInterval(renderDraftChip, 1000);
  document.addEventListener('app:settings', (e) => {
    if (e.detail.changed.includes('defaultCategory') && !formHasContent(readForm())) f.elements.category.value = e.detail.settings.defaultCategory;
  });
  $('#clearDraft').addEventListener('click', async () => {
    if (formHasContent(readForm()) && !(await confirmBox('Clear this draft?', 'The entry you are typing will be discarded from this tab.', 'Clear'))) return;
    resetForm();
  });
  if (restoreDraft()) toast('Draft restored', 'Your unsaved entry from this tab is back.', { timeout: 3500 });
}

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
  bindDraft();
  bindGeo();
  bindNav();
  bindNetwork();
  bindInstall();
  initMotion();
  await registerServiceWorker();
}

boot();
