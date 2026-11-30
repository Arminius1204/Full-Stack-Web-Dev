/* Ledgerleaf Field Companion – automated evidence run.
   Usage (from Lab4/):  node tests/run-tests.js
   Needs Node 22+ and Microsoft Edge (or BROWSER=path\to\chrome.exe).

   - starts server.js (http://localhost:5503) behind a small proxy on :5510;
     in phase "v1" the proxy serves service-worker.js with CACHE_VERSION 'v1'
     so the v1 → v2 cache bump can be shown in one run; stopping the proxy
     cuts the network completely for the offline test
   - drives headless Edge through the Chrome DevTools Protocol
   - writes tests/test-results.json and screenshots/*.png */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const DOWNLOADS = path.join(os.tmpdir(), 'gst103-downloads');
const PROFILE = path.join(os.tmpdir(), 'gst103-test-profile');
const APP_PORT = 5503, PROXY_PORT = 5510, CDP_PORT = 9341;
const ORIGIN = `http://localhost:${PROXY_PORT}`;
const URL_ = ORIGIN + '/index.html';
const BROWSER = process.env.BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const consoleLog = [];
function record(id, name, steps, checks, evidence) {
  const pass = Object.values(checks).every(Boolean);
  results.push({ id, name, pass, steps, checks, evidence });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id} ${name}`);
  Object.entries(checks).forEach(([k, v]) => { if (!v) console.log('      ✗ ' + k); });
  Object.entries(evidence).forEach(([k, v]) => console.log(`      ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`));
}

// ---------------------------------------------------------------- server + proxy
let appProc = null, proxy = null, phase = 'v1';
function startApp() {
  fs.rmSync(path.join(ROOT, 'data'), { recursive: true, force: true });
  appProc = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(APP_PORT) }, stdio: 'ignore' });
}
function startProxy() {
  return new Promise((resolve) => {
    proxy = http.createServer((req, res) => {
      const up = http.request({ host: '127.0.0.1', port: APP_PORT, path: req.url, method: req.method, headers: req.headers }, (ur) => {
        if (phase === 'v1' && req.url.split('?')[0].endsWith('/service-worker.js')) {
          let body = '';
          ur.on('data', (c) => { body += c; });
          ur.on('end', () => {
            const out = body.replace(/const CACHE_VERSION = 'v2';/, "const CACHE_VERSION = 'v1';");
            res.writeHead(ur.statusCode, { ...ur.headers, 'content-length': Buffer.byteLength(out) });
            res.end(out);
          });
        } else { res.writeHead(ur.statusCode, ur.headers); ur.pipe(res); }
      });
      up.on('error', () => { res.writeHead(502); res.end(); });
      req.pipe(up);
    });
    proxy.listen(PROXY_PORT, resolve);
  });
}
function stopProxy() { return new Promise((r) => { proxy.closeAllConnections && proxy.closeAllConnections(); proxy.close(() => r()); }); }

// ---------------------------------------------------------------- CDP
let browserProc = null;
async function launch() {
  browserProc = spawn(BROWSER, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`); if (r.ok) return (await r.json()).webSocketDebuggerUrl; } catch (_) { /* wait */ }
    await sleep(200);
  }
  throw new Error('Browser did not start');
}
function connect(wsUrl) {
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    let id = 1; const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return; }
      if (m.method === 'Runtime.exceptionThrown') consoleLog.push({ tab: m.sessionId && m.sessionId.slice(0, 6), type: 'exception', text: m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text });
      if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) consoleLog.push({ tab: m.sessionId && m.sessionId.slice(0, 6), type: m.params.type, text: m.params.args.map((a) => a.value || a.description).join(' ') });
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') consoleLog.push({ tab: m.sessionId && m.sessionId.slice(0, 6), type: 'log', text: m.params.entry.text + (m.params.entry.url ? ' ' + m.params.entry.url : '') });
    };
    const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
      const msg = { id: id++, method, params }; if (sessionId) msg.sessionId = sessionId;
      pending.set(msg.id, { res, rej }); ws.send(JSON.stringify(msg));
    });
    ws.onopen = () => resolve({ send, close: () => ws.close() });
  });
}

async function openTab(cdp, { width = 1280, height = 900, dpr = 1, mobile = false } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => cdp.send(m, p, sessionId);
  await s('Page.enable'); await s('Runtime.enable'); await s('Log.enable'); await s('Network.enable');
  await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile });
  const tab = {
    targetId, s, width,
    async go(u, wait = 3200) { await s('Page.navigate', { url: u }); await sleep(wait); },
    async eval(expr) {
      const r = await s('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text));
      return r.result.value;
    },
    async shot(name, { selector, pad = 0, wait = 700, full = false } = {}) {
      const params = { format: 'png' };
      await tab.eval(`(() => { if (!document.getElementById('shotStyle')) { const st = document.createElement('style'); st.id = 'shotStyle'; st.textContent = '.shooting .site-header{visibility:hidden!important}.shooting .scroll-progress{display:none}'; document.head.appendChild(st); } document.querySelectorAll('[data-reveal],[data-split-reveal]').forEach(e => e.classList.add('is-in')); })()`);
      if (selector) {
        const rect = await tab.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'start' }); const r = el.getBoundingClientRect(); return { x: 0, y: Math.max(0, r.top + scrollY - ${pad}), width: innerWidth, height: r.height + ${pad * 2} }; })()`);
        await tab.eval(`document.documentElement.classList.add('shooting')`);
        await sleep(wait);
        params.clip = { ...rect, scale: 1 };
        params.captureBeyondViewport = true;
      } else if (full) params.captureBeyondViewport = true;
      else await sleep(wait);
      const { data } = await s('Page.captureScreenshot', params);
      await tab.eval(`document.documentElement.classList.remove('shooting')`).catch(() => {});
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(data, 'base64'));
      console.log('      screenshot → screenshots/' + name);
    },
    close: () => cdp.send('Target.closeTarget', { targetId })
  };
  return tab;
}

const set = (sel, val) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(String(val))}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`;
const click = (sel) => `document.querySelector(${JSON.stringify(sel)}).click()`;
const text = (sel) => `(document.querySelector(${JSON.stringify(sel)}) || {}).textContent`;
const confirmOk = `new Promise(r => setTimeout(() => { document.querySelector('#confirmOk').click(); r(); }, 300))`;
const idb = (body) => `new Promise((resolve, reject) => { const q = indexedDB.open('gst_103'); q.onsuccess = () => { const d = q.result; try { (${body})(d, (v) => { d.close(); resolve(v); }); } catch (e) { d.close(); reject(e); } }; q.onerror = () => reject(q.error); })`;
const dbInfo = idb(`(d, done) => { const os = d.transaction('entries').objectStore('entries'); const c = os.count(); c.onsuccess = () => done({ version: d.version, indexes: [...os.indexNames], count: c.result }); }`);
const getRec = (id) => idb(`(d, done) => { const g = d.transaction('entries').objectStore('entries').get(${id}); g.onsuccess = () => done(g.result || null); }`);
const lastRec = idb(`(d, done) => { const c = d.transaction('entries').objectStore('entries').openCursor(null, 'prev'); c.onsuccess = () => done(c.result ? c.result.value : null); }`);

async function waitFor(tab, expr, ms = 15000, step = 150) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await tab.eval(expr).catch(() => false)) return true; await sleep(step); }
  return false;
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.rmSync(PROFILE, { recursive: true, force: true });
  fs.rmSync(DOWNLOADS, { recursive: true, force: true }); fs.mkdirSync(DOWNLOADS, { recursive: true });
  startApp(); await sleep(600); await startProxy();
  console.log(`App on :${APP_PORT}, proxy on ${ORIGIN} (service worker phase ${phase})`);

  const cdp = await connect(await launch());
  await cdp.send('Browser.grantPermissions', { origin: ORIGIN, permissions: ['geolocation'] });
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS, eventsEnabled: true });
  const BLR = { latitude: 12.9352, longitude: 77.6245, accuracy: 18 }; // Koramangala, Bengaluru

  // ===================== TC5a: database created at v1 (migration demo) =====================
  const tab = await openTab(cdp);
  await tab.s('Emulation.setGeolocationOverride', BLR);
  await tab.go(URL_ + '?dbv=1');
  const v1Info = await tab.eval(dbInfo);
  await tab.eval(set('#entryForm [name=shopName]', 'Annapurna Provisions'));
  await tab.eval(set('#entryForm [name=billAmount]', '7450'));
  await tab.eval(set('#entryForm [name=category]', 'groceries'));
  await tab.eval(set('#entryForm [name=notes]', 'Saved while the database was still version 1'));
  await tab.eval(click('#locateBtn')); await sleep(900);
  await tab.eval(`document.querySelector('#entryForm').requestSubmit()`); await sleep(900);
  const v1Rec = await tab.eval(lastRec);
  await tab.shot('01-migration-v1-banner.png', { selector: '#entry', pad: 60 });

  // normal load → onupgradeneeded runs the v2 migration
  await tab.go(URL_, 3500);
  const v2Info = await tab.eval(dbInfo);
  const migrated = await tab.eval(getRec(v1Rec.id));
  const upgradeToast = await tab.eval(`[...document.querySelectorAll('.toast b')].map(b => b.textContent).join(' | ')`);
  await tab.shot('02-migration-v2-toast.png');

  // ===================== TC1: PWA shell =====================
  await tab.go(URL_, 3000); // second load: controlled by the service worker
  const pwa = await tab.eval(`(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const keys = await caches.keys();
    const cached = keys.length ? (await (await caches.open(keys[0])).keys()).map(r => new URL(r.url).pathname.replace(/^.*\\/(?=[^/]*$)|^\\//, '')) : [];
    const m = await (await fetch('manifest.json')).json();
    return { swState: reg && reg.active && reg.active.state, controlled: !!navigator.serviceWorker.controller, caches: keys,
      cachedFiles: (await (await caches.open(keys[0])).keys()).map(r => new URL(r.url).pathname),
      manifest: { name: m.name, short_name: m.short_name, start_url: m.start_url, display: m.display, theme_color: m.theme_color, background_color: m.background_color, icons: m.icons.length },
      badge: document.querySelector('#netBadge').textContent.trim(), online: navigator.onLine };
  })()`);
  await tab.shot('03-hero.png');
  await tab.shot('04-offline-panel-cache-v1.png', { selector: '#offline', pad: 0 });
  const needed = ['/index.html', '/style.css', '/app.js', '/worker.js', '/manifest.json', '/service-worker.js'].filter((f) => f !== '/service-worker.js');
  record('TC1', 'App shell, manifest and Service Worker (PWA)', [
    'Load the app on http://localhost twice', 'Check the service worker state, the cache name and its contents, the manifest fields, and the online badge'
  ], {
    'service worker activated': pwa.swState === 'activated', 'page controlled': pwa.controlled,
    'cache is gst-103-v1': pwa.caches.length === 1 && pwa.caches[0] === 'gst-103-v1',
    'shell incl. worker.js cached': needed.every((f) => pwa.cachedFiles.some((c) => c.endsWith(f))),
    'manifest complete': pwa.manifest.display === 'standalone' && !!pwa.manifest.short_name && pwa.manifest.icons >= 1,
    'badge says Online': /Online/.test(pwa.badge)
  }, { swState: pwa.swState, caches: pwa.caches, cachedFiles: pwa.cachedFiles.length, manifest: pwa.manifest, badge: pwa.badge });

  // ===================== TC4a: Geolocation success =====================
  await tab.eval(click('#locateBtn')); await sleep(1000);
  const geoOk = await tab.eval(`({ title: ${text('#locTitle')}, detail: ${text('#locDetail')}, draft: JSON.parse(sessionStorage.getItem('gst_103.draft') || '{}').location })`);
  await tab.eval(click('#trackBtn')); await sleep(600);
  await tab.s('Emulation.setGeolocationOverride', { latitude: 12.9361, longitude: 77.6260, accuracy: 12 }); await sleep(1500);
  await tab.s('Emulation.setGeolocationOverride', { latitude: 12.9368, longitude: 77.6271, accuracy: 10 }); await sleep(1500);
  const track = await tab.eval(`({ btn: ${text('#trackBtn')}, count: ${text('#trackCount')}, title: ${text('#locTitle')} })`);
  await tab.eval(click('#trackBtn')); await sleep(300);
  await tab.s('Emulation.setGeolocationOverride', BLR);

  // ===================== TC5b: CRUD =====================
  const before = await tab.eval(dbInfo);
  await tab.eval(set('#entryForm [name=shopName]', 'Kaveri Electricals'));
  await tab.eval(set('#entryForm [name=billAmount]', '38500'));
  await tab.eval(set('#entryForm [name=category]', 'electricals'));
  await tab.eval(set('#entryForm [name=notes]', '10 ceiling fans, 15-day credit'));
  await tab.eval(click('#locateBtn')); await sleep(900);
  await tab.shot('05-entry-form-location.png', { selector: '#entry', pad: 0 });
  await tab.eval(`document.querySelector('#entryForm').requestSubmit()`); await sleep(1200);
  const added = await tab.eval(lastRec);
  // edit
  await tab.eval(`document.querySelector('#entriesBody tr[data-id="${added.id}"] [data-act=edit]').click()`); await sleep(900);
  await tab.eval(set('#entryForm [name=billAmount]', '46200'));
  await tab.eval(set('#entryForm [name=notes]', '12 ceiling fans after recount, 15-day credit'));
  await tab.shot('06-edit-entry.png', { selector: '#entryForm', pad: 20 });
  await tab.eval(`document.querySelector('#entryForm').requestSubmit()`); await sleep(1200);
  const edited = await tab.eval(getRec(added.id));
  // a throwaway entry to delete
  await tab.eval(set('#entryForm [name=shopName]', 'Wrong shop – delete me'));
  await tab.eval(set('#entryForm [name=billAmount]', '999'));
  await tab.eval(`document.querySelector('#entryForm').requestSubmit()`); await sleep(1200);
  const toDelete = await tab.eval(lastRec);
  await tab.eval(`document.querySelector('#entriesBody tr[data-id="${toDelete.id}"] [data-act=delete]').click()`); await sleep(400);
  await tab.shot('07-delete-confirm.png');
  await tab.eval(confirmOk); await sleep(1000);
  const deleted = await tab.eval(getRec(toDelete.id));

  // generate P3 test data in one transaction
  await tab.eval(click('#genBtn'));
  await waitFor(tab, `/entries written/.test(${text('#genResult')})`, 20000);
  const gen = await tab.eval(text('#genResult'));
  await sleep(2500);
  const afterGen = await tab.eval(dbInfo);
  // key-range queries
  await tab.eval(set('#rangeSelect', '7')); await sleep(900);
  const q7 = await tab.eval(text('#queryInfo'));
  await tab.shot('08-entries-date-range.png', { selector: '#entries', pad: 0 });
  await tab.eval(set('#rangeSelect', 'all')); await tab.eval(set('#filterCategory', 'electricals')); await sleep(900);
  const qCat = await tab.eval(text('#queryInfo'));
  await tab.eval(set('#filterCategory', '')); await sleep(600);
  const filterInSession = await tab.eval(`JSON.parse(sessionStorage.getItem('gst_103.tab')).filter`);

  record('TC5', 'IndexedDB gst_103: v2 migration, CRUD, IDBKeyRange queries, P3 test data', [
    'Open ?dbv=1 (database version 1, timestamp index only) and save an entry', 'Reload normally: onupgradeneeded migrates to version 2',
    'Add, edit and delete entries through the form and list', 'Generate 5,300 test entries in one transaction',
    'Filter by last 7 days (timestamp index + IDBKeyRange.bound) and by category (category index + IDBKeyRange.only)'
  ], {
    'v1 had only the timestamp index': v1Info.version === 1 && v1Info.indexes.join() === 'timestamp',
    'v1 record had no gstAmount': v1Rec.gstAmount === undefined,
    'now version 2 with category + syncState indexes': v2Info.version === 2 && ['category', 'syncState', 'timestamp'].every((i) => v2Info.indexes.includes(i)),
    'migration back-filled gstAmount and syncState': migrated.gstAmount === 372.5 && !!migrated.syncState,
    'add worked': added.shopName === 'Kaveri Electricals' && added.lat != null,
    'edit worked': edited.billAmount === 46200 && edited.gstAmount === 8316,
    'delete worked': deleted === null,
    'P3 = 5,300 written': afterGen.count - before.count === 5301 && /5,300 entries written in one transaction/.test(gen),
    'date query uses IDBKeyRange.bound': /timestamp index · IDBKeyRange\.bound/.test(q7),
    'category query uses IDBKeyRange.only': /category index · IDBKeyRange\.only\("electricals"\)/.test(qCat)
  }, {
    v1: v1Info, v2: v2Info, upgradeToast, migratedRecord: { gstAmount: migrated.gstAmount, syncState: migrated.syncState },
    addedId: added.id, editedBill: edited.billAmount, editedGst: edited.gstAmount, deletedId: toDelete.id,
    generate: gen, countAfterGenerate: afterGen.count, last7Days: q7, category: qCat, filterKeptInSession: filterInSession
  });

  // ===================== TC2: settings drive the worker and the canvas =====================
  await waitFor(tab, `!document.querySelector('#runBtn').disabled`, 20000);
  await sleep(800);
  const pixel = (x, y) => `(() => { const c = document.querySelector('#chart'); const d = c.getContext('2d').getImageData(${x} * devicePixelRatio, ${y} * devicePixelRatio, 1, 1).data; return [d[0], d[1], d[2]].join(','); })()`;
  const chartGeom = `(() => { const c = document.querySelector('#chart'); const w = c.clientWidth; const size = w >= 720 ? Math.min(380, w * 0.42) : Math.min(w, 360); const R = size / 2 - 22, r = R * 0.58; return { size, cx: size / 2, cy: size / 2 + 6, ringR: (R + r) / 2 }; })()`;
  const g = await tab.eval(chartGeom);
  const px = { x: Math.round(g.cx + Math.cos(-Math.PI / 2 + 0.25) * g.ringR), y: Math.round(g.cy + Math.sin(-Math.PI / 2 + 0.25) * g.ringR) };
  const before2 = { pixel: await tab.eval(pixel(px.x, px.y)), progress: await tab.eval(text('#progressText')), sub: await tab.eval(text('#chartSub')) };
  await tab.eval(`(() => { const f = document.querySelector('#settingsForm'); f.elements.windowSize.value = 9; f.elements.palette.value = 'contrast'; f.elements.donutMeasure.value = 'count'; f.elements.repName.value = 'Akshat'; f.requestSubmit(); })()`);
  await sleep(1200);
  await waitFor(tab, `/W = 9/.test(${text('#progressText')})`, 20000);
  await sleep(600);
  const after2 = { pixel: await tab.eval(pixel(px.x, px.y)), progress: await tab.eval(text('#progressText')), sub: await tab.eval(text('#chartSub')), ls: await tab.eval(`JSON.parse(localStorage.getItem('gst_103.settings'))`) };
  await tab.shot('09-settings.png', { selector: '#settingsForm', pad: 20 });
  await tab.shot('10-chart-after-settings-W9-contrast-count.png', { selector: '.chart-card', pad: 10 });
  await tab.eval(click('#resetSettings')); await sleep(1500);
  await waitFor(tab, `/W = 6/.test(${text('#progressText')})`, 20000);
  const afterReset = await tab.eval(`({ ls: localStorage.getItem('gst_103.settings'), w: document.querySelector('#settingsForm').elements.windowSize.value, progress: ${text('#progressText')} })`);
  record('TC2', 'Local Storage settings change the analysis and the drawing', [
    'Save W = 9, palette = high contrast, donut measure = count', 'Wait for the worker to re-run and the canvas to redraw', 'Reset Settings'
  ], {
    'saved as one JSON object': after2.ls && after2.ls.windowSize === 9 && after2.ls.palette === 'contrast' && after2.ls.donutMeasure === 'count',
    'worker re-ran with W = 9': /W = 9/.test(after2.progress),
    'canvas colours changed': before2.pixel !== after2.pixel,
    'donut now by entry count': /entry count/.test(after2.sub),
    'reset restores defaults': afterReset.ls === null && afterReset.w === '6' && /W = 6/.test(afterReset.progress)
  }, { pixelBefore: before2.pixel, pixelAfter: after2.pixel, progressAfter: after2.progress, storedSettings: after2.ls, afterReset });

  // ===================== TC6: worker vs main thread on P3 records =====================
  await tab.eval(`document.querySelector('#analysis').scrollIntoView()`);
  await sleep(500);
  // run 1: screenshot mid-run (capturing a screenshot stalls the renderer, so it is not timed)
  await tab.eval(click('#runBtn'));
  let midShot = false;
  for (let i = 0; i < 200 && !midShot; i++) {
    const pct = await tab.eval(`parseFloat(document.querySelector('#progressBar').style.width) || 0`);
    if (pct >= 20 && pct <= 80) { midShot = true; await tab.shot('11-worker-progress-mid-run.png', { selector: '.grid-lab', pad: 10, wait: 0 }); }
    else await sleep(40);
  }
  await waitFor(tab, `!document.querySelector('#runBtn').disabled`, 30000);
  await sleep(800);
  // run 2: timed, while clicking a button and timing DevTools round trips
  await tab.eval(click('#runBtn'));
  const probes = [];
  for (let i = 0; i < 300; i++) {
    const t0 = Date.now();
    const st = await tab.eval(`(() => { document.querySelector('#clickTest').click(); return { running: document.querySelector('#runBtn').disabled }; })()`);
    probes.push(Date.now() - t0);
    if (!st.running && i > 1) break;
    await sleep(60);
  }
  await sleep(300);
  const workerRow = await tab.eval(`[...document.querySelectorAll('#timingTable tr[data-mode=worker] td')].map(td => td.textContent)`);
  // cancel
  await tab.eval(click('#runBtn')); await sleep(250); await tab.eval(click('#cancelBtn')); await sleep(400);
  const cancelText = await tab.eval(text('#progressText'));
  // main thread
  await tab.eval(`document.querySelector('#mainToggle').checked = true`);
  await tab.eval(click('#runBtn'));
  await sleep(250);
  const t0 = Date.now(); await tab.eval('1'); const mainProbe = Date.now() - t0;
  await waitFor(tab, `!document.querySelector('#runBtn').disabled`, 30000);
  await sleep(700);
  const mainRow = await tab.eval(`[...document.querySelectorAll('#timingTable tr[data-mode=main] td')].map(td => td.textContent)`);
  await tab.eval(`document.querySelector('#mainToggle').checked = false`);
  await tab.shot('12-worker-vs-main-timing.png', { selector: '.grid-lab', pad: 10 });
  await tab.shot('13-alerts-and-canvas.png', { selector: '#alerts', pad: 10 });
  const longest = (row) => parseFloat(row[4]);
  record('TC6', 'P1 rolling statistics in a Web Worker vs the main thread (P3 records)', [
    'Analyse 5,302 entries in the worker; every ~60 ms click a button and time a DevTools round trip',
    'Start again and press Cancel (terminate)', 'Turn on "Run on main thread" and run the same code'
  ], {
    'progress screenshot taken mid-run': midShot,
    'page answered during worker run': Math.max(...probes) < 250,
    'cancel terminated the worker': /terminate/.test(cancelText),
    'main thread froze the page': longest(mainRow) > 200 && mainProbe > 150,
    'worker kept frames short': longest(workerRow) < 100
  }, {
    worker: { entries: workerRow[1], read: workerRow[2], analyse: workerRow[3], longestFrame: workerRow[4] },
    main: { entries: mainRow[1], read: mainRow[2], analyse: mainRow[3], longestFrame: mainRow[4] },
    probesDuringWorker: probes.length, maxProbeMs: Math.max(...probes), avgProbeMs: Math.round(probes.reduce((a, b) => a + b, 0) / probes.length),
    probeWaitDuringMainRunMs: mainProbe, cancelText
  });

  // ===================== TC7: canvas – DPR, hit-testing, PNG export =====================
  await tab.eval(`document.querySelector('.chart-card').scrollIntoView({ block: 'start' })`); await sleep(500);
  const vp = await tab.eval(`(() => { const r = document.querySelector('#chart').getBoundingClientRect(); return { left: r.left, top: r.top }; })()`);
  await tab.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: vp.left + px.x, y: vp.top + px.y });
  await sleep(400);
  const tip = await tab.eval(`({ hidden: document.querySelector('#chartTip').hidden, text: document.querySelector('#chartTip').innerText })`);
  await tab.shot('14-canvas-hover-tooltip.png', { selector: '.chart-card', pad: 10, wait: 200 });
  await tab.s('Input.dispatchMouseEvent', { type: 'mousePressed', x: vp.left + px.x, y: vp.top + px.y, button: 'left', clickCount: 1 });
  await tab.s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: vp.left + px.x, y: vp.top + px.y, button: 'left', clickCount: 1 });
  await sleep(900);
  const matches = await tab.eval(`({ hidden: document.querySelector('#matches').hidden, title: ${text('#matchesTitle')}, rows: document.querySelectorAll('#matchList li').length, plan: ${text('#chartSub')} })`);
  await tab.shot('15-slice-click-matching-entries.png', { selector: '#matches', pad: 10 });
  await tab.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await tab.eval(click('#exportBtn'));
  let exported = null;
  for (let i = 0; i < 40 && !exported; i++) { await sleep(200); exported = fs.readdirSync(DOWNLOADS).find((f) => f.endsWith('.png')); }
  let pngOk = false;
  if (exported) {
    const buf = fs.readFileSync(path.join(DOWNLOADS, exported));
    pngOk = buf.slice(1, 4).toString() === 'PNG';
    fs.copyFileSync(path.join(DOWNLOADS, exported), path.join(SHOTS, '16-exported-canvas.png'));
    console.log('      exported PNG → screenshots/16-exported-canvas.png');
  }
  const hi = await openTab(cdp, { width: 412, height: 900, dpr: 2.625, mobile: true });
  await hi.go(URL_, 4000);
  await waitFor(hi, `/entries/.test(${text('#chartSub')})`, 20000);
  const dprInfo = await hi.eval(`(() => { const c = document.querySelector('#chart'); return { dpr: devicePixelRatio, cssWidth: c.clientWidth, cssHeight: c.clientHeight, backingWidth: c.width, backingHeight: c.height }; })()`);
  await hi.shot('17-mobile-canvas-dpr.png', { selector: '.chart-card', pad: 6 });
  await hi.close();
  record('TC7', 'Canvas donut (P2) with P1 highlights: hit-testing, devicePixelRatio, PNG export', [
    'Hover the first donut slice', 'Click it to list matching entries', 'Export PNG', 'Open on a 2.625× phone screen'
  ], {
    'hover shows tooltip': !tip.hidden && /entries/.test(tip.text),
    'click lists category entries via IDBKeyRange.only': !matches.hidden && matches.rows > 0 && /IDBKeyRange\.only/.test(matches.plan),
    'PNG exported with toBlob': pngOk,
    'canvas backing store scaled by DPR': Math.abs(dprInfo.backingWidth - Math.round(dprInfo.cssWidth * dprInfo.dpr)) <= 1
  }, { tooltip: tip.text.replace(/\n/g, ' | '), matches: matches.title, exportedFile: exported, dpr: dprInfo });

  // ===================== TC3: Session Storage draft =====================
  await tab.eval(`document.querySelector('#entry').scrollIntoView()`);
  await tab.eval(click('#clearDraft')); await sleep(200);
  await tab.eval(set('#entryForm [name=shopName]', 'Sri Lakshmi Traders'));
  await tab.eval(set('#entryForm [name=billAmount]', '5120'));
  await tab.eval(set('#entryForm [name=notes]', 'Half-typed when the call dropped'));
  await sleep(300);
  const saved1 = await tab.eval(`JSON.parse(sessionStorage.getItem('gst_103.draft')).savedAt`);
  await sleep(5600); // no input: only the 5-second timer can save
  const saved2 = await tab.eval(`JSON.parse(sessionStorage.getItem('gst_103.draft')).savedAt`);
  const tabA = await tab.eval(`JSON.parse(sessionStorage.getItem('gst_103.tab'))`);
  await tab.go(URL_, 3500);
  const restored = await tab.eval(`({ shop: document.querySelector('#entryForm [name=shopName]').value, amount: document.querySelector('#entryForm [name=billAmount]').value, chip: ${text('#draftChip')}, tab: JSON.parse(sessionStorage.getItem('gst_103.tab')) })`);
  await tab.shot('18-draft-restored-after-refresh.png', { selector: '#entry', pad: 0 });
  const tabB = await openTab(cdp);
  await tabB.go(URL_, 3500);
  const bInfo = await tabB.eval(`({ shop: document.querySelector('#entryForm [name=shopName]').value, draft: sessionStorage.getItem('gst_103.draft'), tab: JSON.parse(sessionStorage.getItem('gst_103.tab')), settings: localStorage.getItem('gst_103.settings') })`);
  await tabB.shot('19-second-tab-empty-draft.png', { selector: '#entry', pad: 0 });
  await tabB.close();
  // close tab A entirely and open a fresh tab: its session is gone
  await tab.close();
  const tabC = await openTab(cdp);
  await tabC.s('Emulation.setGeolocationOverride', BLR);
  await tabC.go(URL_, 3500);
  const cInfo = await tabC.eval(`({ shop: document.querySelector('#entryForm [name=shopName]').value, draft: sessionStorage.getItem('gst_103.draft'), tab: JSON.parse(sessionStorage.getItem('gst_103.tab')) })`);
  record('TC3', 'Session Storage: draft autosave every 5 s, survives refresh, gone after closing the tab', [
    'Type a draft, then wait 5.6 s without typing', 'Refresh the tab', 'Open a second tab', 'Close the first tab and open a new one'
  ], {
    'timer re-saved without input': saved2 > saved1,
    'draft restored after refresh': restored.shop === 'Sri Lakshmi Traders' && restored.amount === '5120',
    'same tab id after refresh': restored.tab.id === tabA.id && restored.tab.reloads > tabA.reloads,
    'second tab has its own empty draft': !bInfo.shop && bInfo.draft === null && bInfo.tab.id !== tabA.id,
    'draft gone after closing the tab': !cInfo.shop && cInfo.draft === null && cInfo.tab.id !== tabA.id
  }, { savedAt1: saved1, savedAt2: saved2, autosaveGapMs: saved2 - saved1, tabA: tabA.id, restored: restored.shop, chip: restored.chip, tabB: bInfo.tab.id, tabAfterClose: cInfo.tab.id, entriesAddedCounterA: tabA.added });

  // ===================== TC4b: Geolocation failures and fallbacks =====================
  const t = tabC;
  await cdp.send('Browser.setPermission', { origin: ORIGIN, permission: { name: 'geolocation' }, setting: 'denied' });
  await t.eval(`document.querySelector('#entry').scrollIntoView()`);
  await t.eval(click('#locateBtn')); await sleep(1000);
  const denied = await t.eval(`({ title: ${text('#locTitle')}, help: ${text('#locDetail')}, manualOpen: !document.querySelector('#manualFields').hidden })`);
  await t.shot('20-geolocation-permission-denied.png', { selector: '#entryForm', pad: 20 });
  await cdp.send('Browser.grantPermissions', { origin: ORIGIN, permissions: ['geolocation'] });
  await t.s('Emulation.setGeolocationOverride', {}); // no coordinates → POSITION_UNAVAILABLE
  await t.eval(click('#locateBtn')); await sleep(1500);
  const unavailable = await t.eval(`({ title: ${text('#locTitle')}, help: ${text('#locDetail')} })`);
  // TIMEOUT cannot be forced through DevTools, so the browser call is stubbed to fail with code 3
  await t.eval(`(() => { const real = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation); navigator.geolocation.getCurrentPosition = (ok, fail) => setTimeout(() => fail({ code: 3, message: 'Timeout expired' }), 50); window.__restoreGeo = () => { navigator.geolocation.getCurrentPosition = real; }; })()`);
  await t.eval(click('#locateBtn')); await sleep(600);
  const timedOut = await t.eval(`({ title: ${text('#locTitle')}, help: ${text('#locDetail')} })`);
  await t.eval('window.__restoreGeo()');
  // manual entry fallback
  await t.eval(set('#entryForm [name=shopName]', 'Reddy Hardware'));
  await t.eval(set('#entryForm [name=billAmount]', '2300'));
  await t.eval(set('#entryForm [name=category]', 'electricals'));
  await t.eval(set('#entryForm [name=manualLat]', '12.9279'));
  await t.eval(set('#entryForm [name=manualLon]', '77.6271'));
  await t.eval(`document.querySelector('#entryForm').requestSubmit()`); await sleep(1100);
  const manualRec = await t.eval(lastRec);
  // location pending fallback
  await t.eval(set('#entryForm [name=shopName]', 'Om Sai Fancy Store'));
  await t.eval(set('#entryForm [name=billAmount]', '1850'));
  await t.eval(set('#entryForm [name=category]', 'personal'));
  await t.eval(`document.querySelector('#entryForm').requestSubmit()`); await sleep(1100);
  const pendingRec = await t.eval(lastRec);
  record('TC4', 'Geolocation: three error codes, manual entry and "location pending"', [
    'Deny the permission and tap Get location (code 1)', 'Allow it but give no position (code 2)', 'Make the request time out (code 3, simulated)',
    'Save one entry with manual coordinates and one with no location'
  ], {
    'success shows accuracy in metres': /Accuracy ±18 m/.test(geoOk.detail),
    'watchPosition updates and moves': /Stop tracking/.test(track.btn) && parseInt(track.count, 10) >= 2 && Number((track.count.match(/moved (\d+) m/) || [])[1]) > 0,
    'code 1 message': /permission denied/i.test(denied.title) && denied.manualOpen,
    'code 2 message': /unavailable/i.test(unavailable.title),
    'code 3 message': /timed out/i.test(timedOut.title),
    'three different messages': new Set([denied.help, unavailable.help, timedOut.help]).size === 3,
    'manual entry saved': manualRec.locationStatus === 'manual' && manualRec.lat === 12.9279,
    'pending entry saved': pendingRec.locationStatus === 'pending' && pendingRec.lat === null
  }, { success: geoOk.detail, tracking: track, denied: denied.title + ' – ' + denied.help, unavailable: unavailable.title, timeout: timedOut.title + ' (simulated)', manual: { id: manualRec.id, lat: manualRec.lat, lon: manualRec.lon }, pending: { id: pendingRec.id, status: pendingRec.locationStatus } });

  // ===================== TC8: the whole chain offline =====================
  await waitFor(t, `!document.querySelector('#runBtn').disabled`, 20000);
  const nBefore = await t.eval(text('#chartSub'));
  await stopProxy();                                                      // the server is now unreachable
  await t.s('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await sleep(600);
  await t.go(URL_, 4000);                                                 // reload with no network
  const offlineLoad = await t.eval(`({ title: document.title, badge: document.querySelector('#netBadge').textContent.trim(), online: navigator.onLine, controlled: !!navigator.serviceWorker.controller, entries: document.querySelectorAll('#entriesBody tr').length })`);
  await t.s('Emulation.setGeolocationOverride', {});                      // GPS fails too
  await t.eval(set('#entryForm [name=shopName]', 'Balaji Mart (no signal)'));
  await t.eval(set('#entryForm [name=billAmount]', '64250'));
  await t.eval(set('#entryForm [name=category]', 'groceries'));
  await t.eval(set('#entryForm [name=notes]', 'Basement shop, no network'));
  await t.eval(click('#locateBtn')); await sleep(1500);
  const offlineGeo = await t.eval(text('#locTitle'));
  await t.eval(`document.querySelector('#entryForm').requestSubmit()`); await sleep(1200);
  const offlineRec = await t.eval(lastRec);
  await waitFor(t, `!document.querySelector('#runBtn').disabled && document.querySelector('#chartSub').textContent !== ${JSON.stringify(nBefore)}`, 25000);
  const nAfter = await t.eval(text('#chartSub'));
  const ewayAlert = await t.eval(`[...document.querySelectorAll('.alert b')].map(b => b.textContent).join(' | ')`);
  await t.shot('21-offline-entry-saved.png');
  await t.shot('22-offline-entries-list.png', { selector: '#entries', pad: 0 });
  await t.shot('23-offline-canvas-updated.png', { selector: '.chart-card', pad: 10 });
  const syncOffline = await t.eval(text('#syncChip'));
  // back online → queue syncs
  phase = 'v2';
  await startProxy();
  await t.s('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await waitFor(t, `document.querySelector('#syncChip').textContent === 'all synced'`, 15000);
  const synced = await t.eval(getRec(offlineRec.id));
  const serverHas = fs.existsSync(path.join(ROOT, 'data', 'synced.json')) && JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'synced.json'), 'utf8')).some((e) => e.shopName === 'Balaji Mart (no signal)');
  await t.shot('24-back-online-synced.png', { selector: '#offline', pad: 0 });

  // ===================== cache bump v1 → v2 =====================
  const cachesBefore = await t.eval('caches.keys()');
  await t.go(URL_, 3500);
  await t.go(URL_, 3500);
  const cachesAfter = await t.eval('caches.keys()');
  const swNow = await t.eval(`(async () => { const r = await navigator.serviceWorker.getRegistration(); return r.active && r.active.state; })()`);
  await t.shot('25-cache-v2-old-deleted.png', { selector: '#offline', pad: 0 });
  record('TC8', 'Whole chain offline, sync on reconnect, cache bump to gst-103-v2', [
    'Stop the server and set the network offline; reload', 'Add an entry (Geolocation fails → location pending)', 'Check IndexedDB, the worker re-run and the canvas',
    'Go back online: the queue syncs', 'Serve service-worker.js with CACHE_VERSION v2, reload'
  ], {
    'app shell loaded offline': offlineLoad.controlled && offlineLoad.title.includes('Field Companion') && /Offline/.test(offlineLoad.badge) && !offlineLoad.online,
    'geolocation fell back': /pending|unavailable/i.test(offlineGeo),
    'entry saved to IndexedDB offline': offlineRec.shopName === 'Balaji Mart (no signal)' && offlineRec.locationStatus === 'pending' && offlineRec.syncState === 'pending',
    'worker re-ran and canvas updated': nAfter !== nBefore,
    'queued entry synced when online': synced.syncState === 'synced' && serverHas,
    'old cache deleted, v2 active': cachesBefore.includes('gst-103-v1') && cachesAfter.length === 1 && cachesAfter[0] === 'gst-103-v2' && swNow === 'activated'
  }, { offlineLoad, offlineGeo, offlineEntry: { id: offlineRec.id, sync: offlineRec.syncState, location: offlineRec.locationStatus }, chartBefore: nBefore, chartAfter: nAfter, alerts: ewayAlert, syncChipOffline: syncOffline, syncedAfterReconnect: synced.syncState, cachesBefore, cachesAfter });

  // ===================== responsive screenshots =====================
  await t.shot('26-full-page-desktop.png', { full: true });
  const mob = await openTab(cdp, { width: 390, height: 844, dpr: 1, mobile: true });
  await mob.go(URL_, 4000);
  await mob.shot('27-mobile-hero.png');
  await mob.eval(click('#burger')); await sleep(800);
  await mob.shot('28-mobile-menu.png');
  await mob.eval(click('#burger')); await sleep(300);
  await mob.shot('29-mobile-entry-form.png', { selector: '#entry', pad: 0 });
  await mob.shot('30-mobile-entries.png', { selector: '#entries', pad: 0 });
  await mob.shot('31-mobile-analysis.png', { selector: '#analysis', pad: 0 });
  await mob.close();
  const tabl = await openTab(cdp, { width: 820, height: 1180, dpr: 1, mobile: true });
  await tabl.go(URL_, 4000);
  await tabl.shot('32-tablet-settings.png', { selector: '#settings', pad: 0 });
  await tabl.eval(`(async () => { const f = document.querySelector('#settingsForm'); f.elements.theme.value = 'dark'; f.requestSubmit(); })()`); await sleep(800);
  await tabl.shot('33-tablet-dark-analysis.png', { selector: '#analysis', pad: 0 });
  await tabl.eval(click('#resetSettings')); await sleep(300);
  await tabl.close();

  await t.close().catch(() => {});
  await cdp.send('Browser.close').catch(() => {});
  cdp.close();
  appProc.kill(); await stopProxy().catch(() => {});

  results.sort((a, b) => a.id.localeCompare(b.id));
  const errors = consoleLog.filter((l) => l.type !== 'warning');
  fs.writeFileSync(path.join(__dirname, 'test-results.json'), JSON.stringify({ ranAt: new Date().toISOString(), browser: BROWSER, R: 103, results, consoleMessages: consoleLog }, null, 2));
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nConsole errors/warnings captured: ${consoleLog.length} (${errors.length} errors)`);
  errors.slice(0, 12).forEach((e) => console.log('   ', e.type, e.text.slice(0, 160)));
  console.log(`\n${results.length - failed}/${results.length} test cases passed. Results: tests/test-results.json`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  try { browserProc && browserProc.kill(); appProc && appProc.kill(); proxy && proxy.close(); } catch (_) { /* ignore */ }
  process.exit(1);
});
