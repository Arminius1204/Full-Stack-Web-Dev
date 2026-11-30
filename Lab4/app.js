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
import * as db from './js/db.js';
import { generateEntries, TEST_COUNT } from './js/testdata.js';
import { getTab, updateTab, incrementAdded } from './js/session.js';
import { esc, fmtDateTime, fmtCompact, debounce, countUp } from './js/ui.js';
import { CAT } from './js/domain.js';

import { analyse } from './js/analysis.js';
import { DonutChart } from './js/chart.js';
import { flushQueue, lastSync } from './js/sync.js';
import { fmtBytes } from './js/ui.js';
import { PALETTES } from './js/domain.js';

// ?dbv=1 opens the database at version 1 so the v1 → v2 migration can be demonstrated live.
const DEMO_V1 = new URLSearchParams(location.search).get('dbv') === '1';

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

// ------------------------------------------------------------------ Task 5: IndexedDB entries
const list = { offset: 0, pageSize: 50, total: 0, seq: 0 };

function currentFilter() {
  const f = (getTab() || {}).filter || {};
  return { range: f.range || 'all', category: f.category || '', q: f.q || '', from: f.from || '', to: f.to || '' };
}

function filterToQuery(f) {
  const dayStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
  let from = null, to = null;
  if (f.range === 'today') { from = dayStart(Date.now()); to = Date.now() + 1; }
  else if (f.range === '7' || f.range === '30') { from = dayStart(Date.now() - (Number(f.range) - 1) * 86400000); to = Date.now() + 1; }
  else if (f.range === 'custom' && (f.from || f.to)) {
    from = f.from ? new Date(f.from + 'T00:00:00').getTime() : 0;
    to = f.to ? new Date(f.to + 'T23:59:59.999').getTime() : Date.now() + 1;
  }
  return { from, to, category: f.category, q: f.q };
}

const ICON = {
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="m14 6 4 4"/></svg>',
  del: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><circle cx="12" cy="10" r="3"/><path d="M12 21s-7-6.3-7-11a7 7 0 0 1 14 0c0 4.7-7 11-7 11z"/></svg>'
};
const PALETTE_OF = () => (window.__palette || ['#4f7a3a', '#c6e35a', '#2f6f73', '#e3a83b', '#8a6bbd', '#d4553a']);

function rowHTML(e, flashId) {
  const cat = CAT[e.category] || { label: e.category, rate: 0 };
  const color = PALETTE_OF()[CATEGORIES.findIndex((c) => c.key === e.category)] || '#999';
  const loc = e.lat != null
    ? `${e.lat.toFixed(4)}, ${e.lon.toFixed(4)}${e.accuracy ? ` ±${e.accuracy} m` : ' (manual)'}`
    : '<span class="pill locpending">location pending</span>';
  const sync = { pending: '<span class="pill pending">waiting</span>', synced: '<span class="pill synced">synced</span>', local: '<span class="pill local">test</span>' }[e.syncState] || '–';
  return `<tr data-id="${e.id}" class="${e.id === flashId ? 'flash' : ''}">
    <td data-l="when">${fmtDateTime(e.timestamp)}</td>
    <td data-l="shop">${esc(e.shopName)}${e.notes ? `<span class="notes">${esc(e.notes)}</span>` : ''}</td>
    <td data-l="cat"><span class="cat-dot" style="background:${color}"></span>${esc(cat.label)} · ${cat.rate}%</td>
    <td data-l="bill" class="num">${fmtINR(e.billAmount)}</td>
    <td data-l="gst" class="num">${fmtINR(e.gstAmount ?? gstFor(e.billAmount, e.category))}</td>
    <td data-l="loc">${loc}</td>
    <td data-l="sync">${sync}</td>
    <td data-l="act"><div class="row-actions">
      ${e.lat == null ? `<button type="button" data-act="locate" title="Add location">${ICON.pin}<span class="lbl">Add location</span></button>` : ''}
      <button type="button" data-act="edit" title="Edit" aria-label="Edit entry ${e.id}">${ICON.edit}<span class="lbl">Edit</span></button>
      <button type="button" data-act="delete" class="del" title="Delete" aria-label="Delete entry ${e.id}">${ICON.del}<span class="lbl">Delete</span></button>
    </div></td>
  </tr>`;
}

async function renderEntries({ append = false, flashId = null } = {}) {
  if (!append) list.offset = 0;
  const f = currentFilter();
  const seq = ++list.seq; // a slower, older query must not overwrite a newer one
  try {
    const res = await db.queryEntries({ ...filterToQuery(f), offset: list.offset, limit: list.pageSize });
    if (seq !== list.seq) return;
    list.total = res.total;
    const body = $('#entriesBody');
    const html = res.rows.map((r) => rowHTML(r, flashId)).join('');
    if (append) body.insertAdjacentHTML('beforeend', html); else body.innerHTML = html;
    const shown = list.offset + res.rows.length;
    $('#entriesEmpty').hidden = res.total > 0;
    $('#entriesTable').hidden = res.total === 0;
    if (res.total === 0 && (f.range !== 'all' || f.category || f.q)) {
      $('#entriesEmpty h3').textContent = 'Nothing matches this filter';
      $('#entriesEmpty p').textContent = 'Try a wider date range or another category.';
    } else {
      $('#entriesEmpty h3').textContent = 'No entries yet';
      $('#entriesEmpty p').textContent = 'Record your first sale above, or generate test data.';
    }
    $('#moreBtn').hidden = shown >= res.total;
    $('#queryInfo').textContent = `Query: ${res.plan} · ${res.total.toLocaleString('en-IN')} match${res.total === 1 ? '' : 'es'} · showing ${shown.toLocaleString('en-IN')}`;
  } catch (err) {
    $('#queryInfo').textContent = 'Query failed: ' + err.message;
    toast('Could not read entries', err.message, { type: 'error' });
  }
}

async function renderCounts() {
  const [total, pending] = await Promise.all([db.countAll(), db.countSync('pending')]);
  countUp($('#statTotal'), total);
  countUp($('#statPending'), pending);
  $('#statPendingFoot').textContent = pending ? (navigator.onLine ? 'syncing when possible' : 'will sync when online') : 'all caught up';
  try { $('#shopList').innerHTML = (await db.recentShops()).map((n) => `<option value="${esc(n)}">`).join(''); } catch (_) { /* ignore */ }
  return { total, pending };
}

function entriesChanged(detail) {
  renderCounts();
  document.dispatchEvent(new CustomEvent('app:entries-changed', { detail }));
}

function validateEntryForm() {
  const f = $('#entryForm');
  const errors = [];
  const mark = (name, msg) => {
    const el = f.elements[name]; el.classList.add('invalid');
    const hint = f.querySelector(`[data-hint="${name}"]`);
    if (hint) { hint.textContent = msg; hint.className = 'hint bad'; }
    errors.push(msg);
  };
  f.querySelectorAll('.invalid').forEach((el) => el.classList.remove('invalid'));
  f.querySelectorAll('.hint[data-hint]').forEach((h) => { h.textContent = ''; h.className = 'hint'; });
  const shop = f.elements.shopName.value.trim();
  if (shop.length < 2) mark('shopName', 'Enter the shop name (at least 2 characters).');
  const amt = Number(f.elements.billAmount.value);
  if (!f.elements.billAmount.value || !Number.isFinite(amt) || amt <= 0) mark('billAmount', 'Bill amount must be more than ₹0.');
  else if (amt > 10000000) mark('billAmount', 'That is over ₹1 crore. Check the amount.');
  if (!CAT[f.elements.category.value]) mark('category', 'Pick a GST category.');
  const m = readManual();
  if (!$('#manualFields').hidden && m.filled && !m.ok) {
    f.elements.manualLat.classList.add('invalid'); f.elements.manualLon.classList.add('invalid');
    errors.push('Manual coordinates are out of range (lat −90…90, lon −180…180).');
  }
  return errors;
}

async function saveEntry(e) {
  e.preventDefault();
  const errors = validateEntryForm();
  if (errors.length) { toast('Entry not saved', errors[0], { type: 'error' }); return; }
  const f = $('#entryForm');
  const loc = state.location;
  const amount = Math.round(Number(f.elements.billAmount.value) * 100) / 100;
  const category = f.elements.category.value;
  const entry = {
    shopName: f.elements.shopName.value.trim(),
    billAmount: amount,
    category,
    notes: f.elements.notes.value.trim(),
    lat: loc ? +loc.lat.toFixed(6) : null,
    lon: loc ? +loc.lon.toFixed(6) : null,
    accuracy: loc ? loc.accuracy : null,
    locationStatus: loc ? (loc.source === 'manual' ? 'manual' : 'ok') : 'pending',
    gstAmount: gstFor(amount, category),
    syncState: 'pending'
  };
  if (DEMO_V1) { delete entry.gstAmount; delete entry.syncState; } // v1 schema has neither field
  const btn = $('#saveBtn'); btn.disabled = true;
  const wasEditing = state.editingId;
  try {
    let saved;
    if (state.editingId) {
      const old = await db.getEntry(state.editingId);
      if (old && old.source === 'test') entry.syncState = 'local';
      saved = await db.updateEntry({ id: state.editingId, ...entry });
      toast('Entry updated', `${saved.shopName} · ${fmtINR(saved.billAmount)}`);
    } else {
      saved = await db.addEntry({ ...entry, timestamp: Date.now(), source: 'field' });
      const n = incrementAdded();
      $('#tabAdded').textContent = n; countUp($('#statSession'), n);
      toast(entry.locationStatus === 'pending' ? 'Saved · location pending' : 'Entry saved', `${saved.shopName} · ${fmtINR(saved.billAmount)}${navigator.onLine ? '' : ' · will sync when online'}`);
    }
    resetForm();
    await renderEntries({ flashId: saved.id });
    entriesChanged({ type: wasEditing ? 'update' : 'add', id: saved.id });
  } catch (err) {
    toast('Could not save entry', err.message, { type: 'error', timeout: 8000 });
  } finally { btn.disabled = false; }
}

async function loadIntoForm(id, focusLocation) {
  const rec = await db.getEntry(id);
  if (!rec) { toast('Entry not found', 'It may have been deleted in another tab.', { type: 'error' }); renderEntries(); return; }
  const f = $('#entryForm');
  f.elements.shopName.value = rec.shopName;
  f.elements.billAmount.value = rec.billAmount;
  f.elements.category.value = rec.category;
  f.elements.notes.value = rec.notes || '';
  f.elements.manualLat.value = rec.locationStatus === 'manual' ? rec.lat : '';
  f.elements.manualLon.value = rec.locationStatus === 'manual' ? rec.lon : '';
  state.editingId = rec.id;
  state.location = rec.lat != null ? { lat: rec.lat, lon: rec.lon, accuracy: rec.accuracy, at: rec.updatedAt || rec.timestamp, source: rec.locationStatus === 'manual' ? 'manual' : 'gps' } : null;
  $('#formTitle').textContent = `Editing entry #${rec.id}`;
  $('#saveBtn span').textContent = 'Update entry';
  $('#cancelEdit').hidden = false;
  openManual(focusLocation || rec.locationStatus === 'manual');
  updateFormDerived(); renderLocation(); autosave('edit');
  $('#entry').scrollIntoView({ behavior: document.documentElement.classList.contains('no-motion') ? 'auto' : 'smooth' });
  if (focusLocation) setTimeout(() => $('#locateBtn').focus(), 400);
}

async function generateTestData() {
  const btn = $('#genBtn');
  let center = state.location;
  if (!center) {
    try { $('#genResult').textContent = 'Getting your location to scatter test data around it…'; center = await getPosition(state.settings.highAccuracy); state.location = center; renderLocation(); }
    catch (err) {
      $('#genResult').textContent = '';
      toast('Need a location first', `${err.title}. Enter coordinates manually in the form, then generate.`, { type: 'error', timeout: 7000 });
      openManual(true);
      return;
    }
  }
  btn.disabled = true;
  try {
    const t0 = performance.now();
    const rows = generateEntries(center, TEST_COUNT);
    const t1 = performance.now();
    if (DEMO_V1) rows.forEach((r) => { delete r.gstAmount; delete r.syncState; });
    await db.bulkAdd(rows);
    const t2 = performance.now();
    $('#genResult').textContent = `${TEST_COUNT.toLocaleString('en-IN')} entries written in one transaction in ${Math.round(t2 - t1)} ms (generated in ${Math.round(t1 - t0)} ms) around ${center.lat.toFixed(4)}, ${center.lon.toFixed(4)}.`;
    toast('Test data ready', `${TEST_COUNT.toLocaleString('en-IN')} entries in ${Math.round(t2 - t1)} ms`);
    await renderEntries();
    entriesChanged({ type: 'bulk', count: TEST_COUNT, ms: t2 - t1 });
  } catch (err) {
    toast('Could not generate test data', err.message, { type: 'error' });
  } finally { btn.disabled = false; }
}

function bindEntries() {
  $('#entryForm').addEventListener('submit', saveEntry);
  $('#cancelEdit').addEventListener('click', () => resetForm());
  document.addEventListener('app:form-reset', () => {
    $('#formTitle').textContent = 'Sale at a shop';
    $('#saveBtn span').textContent = 'Save entry';
    $('#cancelEdit').hidden = true;
  });
  if (state.editingId) { $('#formTitle').textContent = `Editing entry #${state.editingId}`; $('#saveBtn span').textContent = 'Update entry'; $('#cancelEdit').hidden = false; }

  // filters → remembered for this tab in Session Storage
  const f = currentFilter();
  $('#rangeSelect').value = f.range; $('#filterCategory').value = f.category; $('#searchBox').value = f.q;
  $('#fromDate').value = f.from; $('#toDate').value = f.to;
  const showCustom = () => $$('.custom-range').forEach((el) => { el.hidden = $('#rangeSelect').value !== 'custom'; });
  showCustom();
  const apply = () => {
    updateTab({ filter: { range: $('#rangeSelect').value, category: $('#filterCategory').value, q: $('#searchBox').value, from: $('#fromDate').value, to: $('#toDate').value } });
    showCustom(); renderEntries();
  };
  ['#rangeSelect', '#filterCategory', '#fromDate', '#toDate'].forEach((s) => $(s).addEventListener('change', apply));
  $('#searchBox').addEventListener('input', debounce(apply, 200));
  $('#moreBtn').addEventListener('click', () => { list.offset += list.pageSize; renderEntries({ append: true }); });

  $('#entriesBody').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]'); if (!btn) return;
    const tr = btn.closest('tr'); const id = Number(tr.dataset.id);
    if (btn.dataset.act === 'edit') loadIntoForm(id, false);
    if (btn.dataset.act === 'locate') loadIntoForm(id, true);
    if (btn.dataset.act === 'delete') {
      const rec = await db.getEntry(id);
      if (!rec) { renderEntries(); return; }
      if (!(await confirmBox(`Delete ${rec.shopName}?`, `${fmtINR(rec.billAmount)} on ${fmtDateTime(rec.timestamp)}. You can undo for a few seconds.`))) return;
      tr.classList.add('leaving');
      try {
        await db.deleteEntry(id);
        setTimeout(() => renderEntries(), 300);
        entriesChanged({ type: 'delete', id });
        toast('Entry deleted', rec.shopName, { timeout: 7000, action: { label: 'Undo', fn: async () => {
          try { await db.putEntry(rec); await renderEntries({ flashId: rec.id }); entriesChanged({ type: 'restore', id }); }
          catch (err) { toast('Could not restore', err.message, { type: 'error' }); }
        } } });
      } catch (err) { tr.classList.remove('leaving'); toast('Delete failed', err.message, { type: 'error' }); }
    }
  });

  $('#genBtn').addEventListener('click', generateTestData);
  $('#clearTestBtn').addEventListener('click', async () => {
    if (!(await confirmBox('Delete all test data?', 'Removes every generated entry. Your real field entries stay.', 'Delete'))) return;
    try {
      const t0 = performance.now();
      const n = await db.deleteTestData();
      $('#genResult').textContent = `Deleted ${n.toLocaleString('en-IN')} test entries in ${Math.round(performance.now() - t0)} ms.`;
      await renderEntries(); entriesChanged({ type: 'bulk-delete', count: n });
    } catch (err) { toast('Could not delete test data', err.message, { type: 'error' }); }
  });
}

async function openDatabase() {
  if (DEMO_V1) { db.useVersion(1); banner('Migration demo: the database is open at <b>version 1</b> (timestamp index only). Add an entry, then open the page without <code>?dbv=1</code> to watch it upgrade to version 2.'); }
  try {
    await db.openDB();
    const up = db.lastUpgrade;
    if (up && up.from >= 1) toast(`Database upgraded v${up.from} → v${up.to}`, `Added the category and syncState indexes; back-filled ${up.backfilled} entr${up.backfilled === 1 ? 'y' : 'ies'}.`, { timeout: 8000 });
    return true;
  } catch (err) {
    banner(`IndexedDB could not be opened: ${esc(err.message)}`);
    toast('Storage unavailable', err.message, { type: 'error', timeout: 9000 });
    return false;
  }
}

// ------------------------------------------------------------------ Task 6: Web Worker analysis
const lab = { worker: null, running: false, cancel: null, result: null };
const ANALYSIS_KEYS = ['windowSize', 'spikePct', 'bootstrap', 'eWayLimit', 'stripPoints'];

function analysisSettings() {
  const s = state.settings;
  return { windowSize: s.windowSize, spikePct: s.spikePct, bootstrap: s.bootstrap, eWayLimit: s.eWayLimit, stripPoints: s.stripPoints };
}

function setProgress(pct, text) {
  $('#progressBar').style.width = pct + '%';
  if (text) $('#progressText').textContent = text;
}

function setRunning(on, label, cls) {
  lab.running = on;
  $('#runBtn').disabled = on;
  $('#cancelBtn').disabled = !on;
  $('#mainToggle').disabled = on;
  $('.progress').classList.toggle('running', on);
  $('#workerChip').textContent = label;
  $('#workerChip').className = 'chip ' + (cls || (on ? 'warn' : 'ok'));
}

/** Run P1 in the worker. The reply is wrapped in a Promise (CO2); progress arrives on the way. */
function runInWorker(settings, onProgress) {
  return new Promise((resolve, reject) => {
    if (!('Worker' in window)) { reject(new Error('Web Workers are not supported here.')); return; }
    if (!lab.worker) lab.worker = new Worker('./worker.js', { type: 'module' });
    const w = lab.worker;
    lab.cancel = () => { w.terminate(); lab.worker = null; reject(Object.assign(new Error('Cancelled'), { cancelled: true })); };
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m);
      else if (m.type === 'done') { lab.cancel = null; resolve(m.result); }
      else if (m.type === 'error') { lab.cancel = null; reject(new Error(m.message)); }
    };
    w.onerror = (e) => { e.preventDefault(); lab.cancel = null; w.terminate(); lab.worker = null; reject(new Error(e.message || 'Worker failed to load')); };
    w.postMessage({ type: 'run', settings });
  });
}

/** The same analysis on the main thread, for the freeze comparison. */
async function runOnMain(settings) {
  const t0 = performance.now();
  const entries = await db.getAllByTime();
  const readMs = performance.now() - t0;
  setProgress(0, `Read ${entries.length.toLocaleString('en-IN')} entries. Now analysing on the main thread: the page will freeze…`);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // let that text paint
  const result = analyse(entries, settings, null);                                  // blocks the main thread
  result.readMs = readMs;
  return result;
}

async function runAnalysis({ quiet = false } = {}) {
  if (lab.running) return;
  const onMain = $('#mainToggle').checked && !quiet;
  const settings = analysisSettings();
  resetFrameStats();
  setRunning(true, onMain ? 'Main thread busy' : 'Worker running');
  setProgress(0, onMain ? 'Reading entries…' : 'Starting the worker…');
  const t0 = performance.now();
  try {
    const result = onMain ? await runOnMain(settings) : await runInWorker(settings, (m) => {
      if (m.phase === 'read') setProgress(2, `Worker read ${m.total.toLocaleString('en-IN')} entries from IndexedDB in ${Math.round(m.readMs)} ms…`);
      else setProgress(m.pct, `${m.pct}% · ${m.done.toLocaleString('en-IN')} / ${m.total.toLocaleString('en-IN')} entries · ${Math.round(performance.now() - t0)} ms`);
    });
    result.mode = onMain ? 'main' : 'worker';
    result.wallMs = performance.now() - t0;
    lab.result = result;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    result.longestFrame = frame.longest;
    setRunning(false, onMain ? 'Main thread done' : 'Worker done');
    setProgress(100, `${result.n.toLocaleString('en-IN')} entries analysed in ${Math.round(result.analyseMs)} ms ${onMain ? 'on the main thread (the page was frozen)' : 'in the background (the page kept running)'}. W = ${result.W}, B = ${result.B}.`);
    renderTiming(result);
    renderAlerts(result);
    document.dispatchEvent(new CustomEvent('app:analysis', { detail: result }));
    return result;
  } catch (err) {
    if (err.cancelled) {
      setRunning(false, 'Cancelled', '');
      setProgress(0, 'Cancelled: worker.terminate() stopped the background thread.');
    } else {
      setRunning(false, 'Error', 'bad');
      setProgress(0, 'Analysis failed: ' + err.message);
      if (!quiet) toast('Analysis failed', err.message, { type: 'error' });
    }
  }
}

function renderTiming(r) {
  const tr = $(`#timingTable tr[data-mode="${r.mode}"]`);
  const cells = tr.querySelectorAll('td');
  cells[1].textContent = r.n.toLocaleString('en-IN');
  cells[2].textContent = Math.round(r.readMs) + ' ms';
  cells[3].textContent = Math.round(r.analyseMs) + ' ms';
  cells[4].textContent = Math.round(r.longestFrame) + ' ms';
  tr.className = r.longestFrame > 200 ? 'bad' : 'good';
}

function renderAlerts(r) {
  const box = $('#alerts');
  const items = [];
  if (r.eway) {
    const top = r.ewayList.slice(0, 3).map((e) => `${esc(e.shop)} ${fmtCompact(e.total)}`).join(', ');
    items.push(`<div class="alert eway"><span class="ico">₹</span><div><b>${r.eway.toLocaleString('en-IN')} bill${r.eway === 1 ? '' : 's'} need an e-way bill</b><p>Bill + GST above ${fmtCompact(r.eWayLimit)}. Latest: ${top}.</p></div></div>`);
  }
  if (r.spikes) {
    const s = r.spikeList[0];
    items.push(`<div class="alert spike"><span class="ico">↑</span><div><b>${r.spikes.toLocaleString('en-IN')} spike${r.spikes === 1 ? '' : 's'} vs the rolling average</b><p>More than ${r.spikePct}% above the last ${r.W} bills in the same category. Latest: ${esc(s.shop)} ${fmtCompact(s.amount)} vs avg ${fmtCompact(s.avg)}.</p></div></div>`);
  }
  if (r.pendingLoc) items.push(`<div class="alert spike"><span class="ico">⌖</span><div><b>${r.pendingLoc} entr${r.pendingLoc === 1 ? 'y' : 'ies'} with location pending</b><p>Open them in the list and tap “Add location”.</p></div></div>`);
  if (!items.length && r.n) items.push(`<div class="alert ok"><span class="ico">✓</span><div><b>No alerts</b><p>No spikes or e-way bills in ${r.n.toLocaleString('en-IN')} entries.</p></div></div>`);
  box.innerHTML = items.join('');
  countUp($('#statFlags'), r.spikes + r.eway);
  $('#statFlagsFoot').textContent = `${r.spikes} spikes · ${r.eway} e-way`;
}

// FPS meter: shows whether the main thread is free while the analysis runs
const frame = { last: performance.now(), frames: 0, windowStart: performance.now(), longest: 0, history: [] };
function resetFrameStats() { frame.longest = 0; frame.last = performance.now(); }
function fpsLoop(now) {
  const delta = now - frame.last;
  frame.last = now; frame.frames++;
  if (delta > frame.longest && document.visibilityState === 'visible') frame.longest = delta;
  if (now - frame.windowStart >= 500) {
    const fps = Math.min(60, Math.round((frame.frames * 1000) / (now - frame.windowStart)));
    frame.frames = 0; frame.windowStart = now;
    const el = $('#fpsValue'); el.textContent = fps; el.classList.toggle('low', fps < 30);
    frame.history.push(fps); if (frame.history.length > 40) frame.history.shift();
    $('#fpsGraph').innerHTML = frame.history.map((f) => `<i class="${f < 30 ? 'low' : ''}" style="height:${Math.max(4, (f / 60) * 100)}%"></i>`).join('');
    $('#longestFrame').textContent = `Longest frame since the last run started: ${Math.round(frame.longest)} ms ${frame.longest > 200 ? '(page froze)' : frame.longest > 50 ? '(small hitch)' : '(smooth)'}`;
  }
  requestAnimationFrame(fpsLoop);
}

function bindWorker() {
  $('#runBtn').addEventListener('click', () => runAnalysis());
  $('#cancelBtn').addEventListener('click', () => { if (lab.cancel) lab.cancel(); });
  let clicks = 0;
  $('#clickTest').addEventListener('click', () => { clicks++; $('#clickCount').textContent = clicks; });
  requestAnimationFrame(fpsLoop);
  // the chain: new / edited / deleted entries and analysis settings re-run the worker
  const rerun = debounce(() => runAnalysis({ quiet: true }), 700);
  document.addEventListener('app:entries-changed', rerun);
  document.addEventListener('app:settings', (e) => { if (e.detail.changed.some((k) => ANALYSIS_KEYS.includes(k))) rerun(); });
}

// ------------------------------------------------------------------ Task 7: Canvas
let chart = null;
const DRAW_KEYS = ['palette', 'donutMeasure', 'theme'];

async function showMatches(cat) {
  const box = $('#matches');
  try {
    const res = await db.queryEntries({ category: cat.key, limit: 60 });
    const spikes = new Set(lab.result ? lab.result.spikeIds : []);
    $('#matchesTitle').textContent = `${cat.label}: ${res.total.toLocaleString('en-IN')} entries (newest ${res.rows.length})`;
    $('#matchList').innerHTML = res.rows.map((e) => `<li class="${spikes.has(e.id) ? 'spike' : ''}">
      <span><b>${esc(e.shopName)}</b>${spikes.has(e.id) ? ' <span class="pill locpending">spike</span>' : ''}</span>
      <span class="num"><b>${fmtINR(e.billAmount)}</b></span>
      <small>${fmtDateTime(e.timestamp)} · GST ${fmtINR(e.gstAmount ?? gstFor(e.billAmount, e.category))}${e.notes ? ' · ' + esc(e.notes) : ''}</small></li>`).join('') || '<li>No entries</li>';
    box.hidden = false;
    $('#chartSub').textContent = `· ${res.plan}`;
    box.scrollIntoView({ behavior: document.documentElement.classList.contains('no-motion') ? 'auto' : 'smooth', block: 'nearest' });
  } catch (err) { toast('Could not load entries', err.message, { type: 'error' }); }
}

function bindChart() {
  window.__palette = PALETTES[state.settings.palette];
  chart = new DonutChart($('#chart'), $('#chartTip'), { onSliceClick: showMatches });
  chart.setSettings(state.settings);
  document.addEventListener('app:analysis', (e) => {
    chart.update(e.detail, state.settings);
    $('#chartSub').textContent = `· ${e.detail.n.toLocaleString('en-IN')} entries · slices by ${({ amount: 'bill amount', count: 'entry count', gst: 'GST' })[state.settings.donutMeasure]}`;
  });
  document.addEventListener('app:settings', (e) => {
    if (e.detail.changed.some((k) => DRAW_KEYS.includes(k))) {
      window.__palette = PALETTES[e.detail.settings.palette];
      chart.setSettings(e.detail.settings);
      if (e.detail.changed.includes('palette')) renderEntries();
    }
  });
  $('#matchesClose').addEventListener('click', () => { $('#matches').hidden = true; });
  $('#exportBtn').addEventListener('click', async () => {
    try {
      const size = await chart.exportPNG(`gst-103-donut-${new Date().toISOString().slice(0, 10)}.png`);
      toast('PNG exported', `${(size / 1024).toFixed(0)} KB, drawn at ${window.devicePixelRatio || 1}× pixel ratio.`);
    } catch (err) { toast('Export failed', err.message, { type: 'error' }); }
  });
}

// ------------------------------------------------------------------ Task 8: offline queue + storage
async function renderSync(result) {
  const pending = await db.countSync('pending');
  const chip = $('#syncChip');
  chip.textContent = pending ? `${pending} waiting` : 'all synced';
  chip.className = 'chip ' + (pending ? (navigator.onLine ? 'warn' : 'bad') : 'ok');
  if (result && result.error) $('#syncText').textContent = `Last attempt failed: ${result.error}`;
  else if (!navigator.onLine && pending) $('#syncText').textContent = `${pending} entr${pending === 1 ? 'y is' : 'ies are'} saved on this phone and will be sent when you're back online.`;
  else $('#syncText').textContent = 'Entries you save are queued and sent to the head-office endpoint (/api/sync) when you\'re online.';
  const last = lastSync();
  $('#syncLast').textContent = last ? `Last sync: ${fmtDateTime(last.at)} · ${last.sent} entr${last.sent === 1 ? 'y' : 'ies'} sent.` : 'Nothing synced yet.';
  renderCounts();
}

async function syncNow(manual) {
  const r = await flushQueue();
  if (r.sent) { toast('Synced', `${r.sent} entr${r.sent === 1 ? 'y' : 'ies'} sent to head office.`); renderEntries(); }
  else if (manual && r.skipped === 'offline') toast('Still offline', 'Entries will sync automatically when the connection returns.', { type: 'warn' });
  else if (manual && r.error) toast('Sync failed', r.error, { type: 'error' });
  else if (manual) toast('Nothing to sync', 'Every entry is already at head office.');
  renderSync(r);
}

async function renderStorage() {
  if (!navigator.storage || !navigator.storage.estimate) { $('#storageText').textContent = 'navigator.storage.estimate is not supported in this browser.'; $('#persistBtn').hidden = true; return; }
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    const pct = quota ? (usage / quota) * 100 : 0;
    $('#storageBar').style.width = Math.max(1, pct).toFixed(2) + '%';
    $('#storageText').textContent = `Using ${fmtBytes(usage)} of about ${fmtBytes(quota)} (${pct < 0.01 ? '<0.01' : pct.toFixed(2)}%). This covers IndexedDB, Cache Storage and the Service Worker.`;
    const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    $('#persistText').textContent = persisted ? 'Protected: the browser will not clear this data when space runs low.' : 'Not protected yet: the browser may clear it if the phone runs out of space.';
    $('#persistBtn').disabled = persisted;
  } catch (err) { $('#storageText').textContent = 'Could not measure storage: ' + err.message; }
}

function bindSync() {
  $('#syncBtn').addEventListener('click', () => syncNow(true));
  document.addEventListener('app:online', () => syncNow(false));
  window.addEventListener('offline', () => renderSync());
  document.addEventListener('app:entries-changed', debounce(() => { if (navigator.onLine) syncNow(false); else renderSync(); renderStorage(); }, 400));
  $('#persistBtn').addEventListener('click', async () => {
    try {
      const ok = await navigator.storage.persist();
      toast(ok ? 'Data protected' : 'Browser said no', ok ? 'Entries will not be cleared automatically.' : 'The browser decides this from how often you use the app. Installing it usually helps.', { type: ok ? '' : 'warn' });
      renderStorage();
    } catch (err) { toast('Could not request protection', err.message, { type: 'error' }); }
  });
}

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
    if (err.code !== 'PERMISSION_DENIED') {
      // walking under a flyover or into a basement: keep watching, the next fix will arrive
      renderLocation('tracking', 'Tracking… signal lost', `${err.title}. Still watching; the last good fix is kept.`);
      return;
    }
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
    toast('Settings reset', 'Window W = 6, spike 100 %, leaf palette.');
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
  bindEntries();
  bindWorker();
  bindChart();
  bindSync();
  bindNav();
  bindNetwork();
  bindInstall();
  initMotion();
  window.addEventListener('db-versionchange', () => banner('The database was upgraded in another tab. <b>Reload this page</b> to keep saving.', false));
  if (await openDatabase()) {
    await renderEntries();
    const { total } = await renderCounts();
    if (total) runAnalysis({ quiet: true }); // previously stored entries are analysed and drawn on load
    syncNow(false);
  }
  await registerServiceWorker();
  renderStorage();
}

boot();
