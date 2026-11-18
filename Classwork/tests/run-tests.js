/* Ledgerleaf – automated test run + screenshots.
   Usage (from the Classwork folder):  node tests/run-tests.js
   Needs Node 22+ (built-in WebSocket/fetch) and Microsoft Edge (or set BROWSER=path to Chrome).

   It serves the app on http://localhost:5501, drives a headless browser over the
   DevTools Protocol, runs the five required test cases, writes
   tests/test-results.json and saves screenshots to screenshots/. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const PORT = 5501;
const CDP_PORT = 9333;
const ORIGIN = `http://localhost:${PORT}`;
const URL_ = ORIGIN + '/index.html';
const PROFILE = path.join(os.tmpdir(), 'ledgerleaf-test-profile');
const BROWSER = process.env.BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function record(id, name, steps, pass, evidence) {
  results.push({ id, name, pass, steps, evidence });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id} ${name}`);
  Object.entries(evidence).forEach(([k, v]) => console.log(`      ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`));
}

// ---------------------------------------------------------------- static server
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(ROOT, p === '/' ? 'index.html' : p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

// ---------------------------------------------------------------- CDP helpers
let browserProc = null;
async function launch() {
  browserProc = spawn(BROWSER, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars',
    '--window-size=1280,900', 'about:blank'
  ], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`); if (r.ok) return (await r.json()).webSocketDebuggerUrl; } catch (_) { /* wait */ }
    await sleep(200);
  }
  throw new Error('Browser did not start');
}

function connect(wsUrl) {
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    let id = 1; const pending = new Map(); const listeners = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
      else if (m.method) listeners.forEach((l) => l(m));
    };
    const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
      const msg = { id: id++, method, params }; if (sessionId) msg.sessionId = sessionId;
      pending.set(msg.id, { res, rej }); ws.send(JSON.stringify(msg));
    });
    ws.onopen = () => resolve({ send, on: (f) => listeners.push(f), close: () => ws.close() });
  });
}

async function openTab(cdp, url, width = 1280, height = 900, mobile = false) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => cdp.send(m, p, sessionId);
  await s('Page.enable'); await s('Runtime.enable');
  await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  const tab = {
    targetId, s,
    async go(u) { await s('Page.navigate', { url: u }); await sleep(2600); },
    async eval(expr) {
      const r = await s('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
      return r.result.value;
    },
    async shot(name, opts = {}) {
      const params = { format: 'png' };
      if (opts.selector) {
        const rect = await tab.eval(`(() => {
          document.querySelectorAll('[data-reveal],[data-split-reveal]').forEach(e => e.classList.add('is-in'));
          const el = document.querySelector(${JSON.stringify(opts.selector)});
          el.scrollIntoView({block:'start'});
          const r = el.getBoundingClientRect();
          return { x: 0, y: r.top + scrollY - ${opts.pad || 0}, width: innerWidth, height: r.height + ${(opts.pad || 0) * 2} };
        })()`);
        await sleep(opts.wait || 900);
        params.clip = Object.assign(rect, { scale: 1 });
        params.captureBeyondViewport = true;
        await tab.eval(`(() => { if (!document.getElementById('shotStyle')) { const st = document.createElement('style'); st.id = 'shotStyle'; st.textContent = '.shooting .site-header,.shooting .toasts,.shooting .scroll-progress{visibility:hidden!important}'; document.head.appendChild(st); } document.documentElement.classList.add('shooting'); })()`);
      }
      if (opts.full) params.captureBeyondViewport = true;
      const { data } = await s('Page.captureScreenshot', params);
      await tab.eval(`document.documentElement.classList.remove('shooting')`).catch(() => {});
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(data, 'base64'));
      console.log('      screenshot → screenshots/' + name);
    },
    close: () => cdp.send('Target.closeTarget', { targetId })
  };
  if (url) await tab.go(url);
  return tab;
}

// Fill an input/select and fire the same events a user would
const setVal = (sel, val) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(val)}; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); })()`;
const click = (sel) => `document.querySelector(${JSON.stringify(sel)}).click()`;
const confirmOk = `new Promise(r => setTimeout(() => { document.querySelector('#confirmOk').click(); r(); }, 300))`;
const dbCount = `new Promise((res, rej) => { const q = indexedDB.open('ledgerleaf'); q.onsuccess = () => { const c = q.result.transaction('invoices').objectStore('invoices').count(); c.onsuccess = () => { res(c.result); q.result.close(); }; c.onerror = rej; }; q.onerror = rej; })`;

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.rmSync(PROFILE, { recursive: true, force: true });
  await new Promise((r) => server.listen(PORT, r));
  console.log('Serving', ROOT, 'on', ORIGIN);

  let cdp = await connect(await launch());
  // Location: grant + pretend we are in Bengaluru (Karnataka, GST code 29)
  await cdp.send('Browser.grantPermissions', { origin: ORIGIN, permissions: ['geolocation'] });

  let tab = await openTab(cdp, null);
  await tab.s('Emulation.setGeolocationOverride', { latitude: 12.9716, longitude: 77.5946, accuracy: 35 });
  await tab.go(URL_);
  await tab.shot('01-hero-desktop.png');

  // ===================== Geolocation success =====================
  await tab.eval(click('#geoBtn')); await sleep(1200);
  const geoOk = await tab.eval(`({ title: document.querySelector('#geoTitle').textContent, detail: document.querySelector('#geoDetail').textContent, state: document.querySelector('#stateSelect').value, perm: document.querySelector('#geoPerm').textContent })`);

  // ===================== Profile (Local Storage) =====================
  await tab.eval(setVal('#profileForm [name=businessName]', 'Sharma General Stores'));
  await tab.eval(setVal('#profileForm [name=gstin]', '29AABCS1429B1Z5'));
  const gstinHint = await tab.eval(`document.querySelector('[data-hint=gstin]').textContent`);
  // replace with a checksum-valid GSTIN generated by the app itself
  const validGstin = await tab.eval(`(() => { const b = '29AABCS1429B1Z'; return b + LL.gstinCheckChar(b); })()`);
  await tab.eval(setVal('#profileForm [name=gstin]', validGstin));
  await tab.eval(setVal('#profileForm [name=address]', '14, 2nd Cross, Jayanagar, Bengaluru 560041'));
  await tab.eval(setVal('#profileForm [name=phone]', '9845012345'));
  await tab.eval(setVal('#profileForm [name=invoicePrefix]', 'SGS'));
  await tab.eval(`document.querySelector('#profileForm').requestSubmit()`); await sleep(500);
  await tab.eval(`document.querySelector('#themeSeg [data-v=dark]').click()`); await sleep(300);
  await tab.eval(`document.querySelector('#themeSeg [data-v=light]').click()`); await sleep(300);
  await tab.eval(`document.querySelector('#compactSwitch').click()`); await sleep(200);
  await tab.shot('02-profile-geolocation.png', { selector: '#profile', pad: 0 });

  // ===================== IndexedDB: ADD =====================
  const countBefore = await tab.eval(dbCount);
  await tab.eval(setVal('#invoiceForm [name=customerName]', 'Patil Hardware'));
  const custGstin = await tab.eval(`(() => { const b = '27AAFCP7788K1Z'; return b + LL.gstinCheckChar(b); })()`);
  await tab.eval(setVal('#invoiceForm [name=customerGstin]', custGstin));
  await tab.eval(setVal('.item-row[data-i="0"] [data-k=desc]', 'Copper wire roll'));
  await tab.eval(setVal('.item-row[data-i="0"] [data-k=qty]', '3'));
  await tab.eval(click('#addRow')); await sleep(200);
  await tab.eval(setVal('.item-row[data-i="1"] [data-k=desc]', 'LED bulb 9W'));
  await tab.eval(setVal('.item-row[data-i="1"] [data-k=qty]', '20'));
  await sleep(400);
  const interState = await tab.eval(`({ pill: document.querySelector('#supplyText').textContent, igst: document.querySelector('#tIgst').textContent, total: document.querySelector('#tTotal').textContent })`);
  await tab.shot('03-invoice-editor-igst.png', { selector: '#invoice' });
  await tab.eval(click('#saveInvoice')); await sleep(900);
  const countAfterAdd = await tab.eval(dbCount);

  // a second, intra-state B2C bill
  await tab.eval(setVal('#invoiceForm [name=customerName]', 'Walk-in customer'));
  await tab.eval(setVal('.item-row[data-i="0"] [data-k=desc]', 'Ghee (1 L)'));
  await tab.eval(setVal('.item-row[data-i="0"] [data-k=qty]', '2'));
  await sleep(300);
  const intraState = await tab.eval(`({ pill: document.querySelector('#supplyText').textContent, cgst: document.querySelector('#tCgst').textContent, sgst: document.querySelector('#tSgst').textContent })`);
  await tab.eval(click('#saveInvoice')); await sleep(900);
  await tab.eval(click('#seedBtn')); await sleep(1500);
  const countAfterSeed = await tab.eval(dbCount);
  await tab.shot('04-ledger-indexeddb.png', { selector: '#ledger' });

  // ===================== IndexedDB: RETRIEVE (open) =====================
  await tab.eval(`document.querySelector('#ledgerBody tr[data-id] [data-act=view]').click()`); await sleep(700);
  await tab.shot('05-invoice-dialog.png');
  await tab.eval(click('#dlgClose')); await sleep(300);

  // ===================== IndexedDB: UPDATE (status + edit) =====================
  const firstId = await tab.eval(`(async () => { const all = await new Promise(r => { const q = indexedDB.open('ledgerleaf'); q.onsuccess = () => { const g = q.result.transaction('invoices').objectStore('invoices').getAll(); g.onsuccess = () => { r(g.result); q.result.close(); }; }; }); return all.find(x => x.customer.name === 'Patil Hardware').id; })()`);
  const getRec = (id) => `new Promise(r => { const q = indexedDB.open('ledgerleaf'); q.onsuccess = () => { const g = q.result.transaction('invoices').objectStore('invoices').get(${id}); g.onsuccess = () => { r(g.result || null); q.result.close(); }; }; })`;
  const before = await tab.eval(getRec(firstId));
  await tab.eval(`document.querySelector('#ledgerBody tr[data-id="${firstId}"] [data-act=status]').click()`); await sleep(700);
  const afterStatus = await tab.eval(getRec(firstId));
  await tab.eval(`document.querySelector('#ledgerBody tr[data-id="${firstId}"] [data-act=edit]').click()`); await sleep(900);
  await tab.eval(setVal('.item-row[data-i="1"] [data-k=qty]', '40'));
  await tab.eval(setVal('#invoiceForm [name=notes]', 'Qty corrected to 40 bulbs'));
  await sleep(300);
  await tab.shot('06-edit-invoice.png', { selector: '#invoice' });
  await tab.eval(click('#saveInvoice')); await sleep(900);
  const afterEdit = await tab.eval(getRec(firstId));

  // ===================== IndexedDB: DELETE =====================
  const delId = await tab.eval(`Number(document.querySelector('#ledgerBody tr[data-id]:last-child').dataset.id)`);
  await tab.eval(`document.querySelector('#ledgerBody tr[data-id="${delId}"] [data-act=delete]').click()`);
  await sleep(400);
  await tab.shot('07-delete-confirm.png');
  await tab.eval(confirmOk); await sleep(900);
  const afterDelete = await tab.eval(getRec(delId));
  const countAfterDelete = await tab.eval(dbCount);

  record('TC3', 'Add, retrieve, update and delete records in IndexedDB', [
    'Fill a B2B invoice (Patil Hardware, Maharashtra GSTIN) and save it',
    'Save a B2C walk-in bill and add 12 sample bills',
    'Open an invoice from the ledger (retrieve)',
    'Toggle status to paid, then edit quantity and notes (update)',
    'Delete the last invoice and confirm (delete)'
  ],
  countAfterAdd === countBefore + 1 && countAfterSeed === countBefore + 14 && before.status === 'unpaid' && afterStatus.status === 'paid' &&
    afterEdit.items[1].qty === 40 && afterEdit.totals.total > before.totals.total && afterDelete === null && countAfterDelete === countAfterSeed - 1,
  {
    countBefore, countAfterAdd, countAfterSeed, countAfterDelete,
    statusBefore: before.status, statusAfter: afterStatus.status,
    totalBefore: before.totals.total / 100, totalAfterEdit: afterEdit.totals.total / 100,
    deletedRecordFound: afterDelete !== null,
    interStateCheck: interState, intraStateCheck: intraState
  });

  // ===================== Session storage: draft in tab A =====================
  await tab.eval(setVal('#invoiceForm [name=customerName]', 'Draft only in tab A'));
  await tab.eval(setVal('.item-row[data-i="0"] [data-k=desc]', 'Tea powder (500 g)'));
  await sleep(500);
  const tabA = await tab.eval(`({ id: JSON.parse(sessionStorage.getItem('ll.tab')).id, draftCustomer: (JSON.parse(sessionStorage.getItem('ll.draft'))||{}).customerName, business: JSON.parse(localStorage.getItem('ll.profile')).businessName })`);
  // reload tab A – draft must survive
  await tab.go(URL_);
  const tabAReload = await tab.eval(`({ id: JSON.parse(sessionStorage.getItem('ll.tab')).id, reloads: JSON.parse(sessionStorage.getItem('ll.tab')).reloads, field: document.querySelector('#invoiceForm [name=customerName]').value, chip: document.querySelector('#draftChip').textContent })`);
  await tab.shot('08-session-tab-A.png', { selector: '#session' });

  // ===================== TC2 second tab =====================
  const tabB = await openTab(cdp, URL_);
  const tabBInfo = await tabB.eval(`({ id: JSON.parse(sessionStorage.getItem('ll.tab')).id, field: document.querySelector('#invoiceForm [name=customerName]').value, draft: sessionStorage.getItem('ll.draft'), business: document.querySelector('#profileForm [name=businessName]').value, ledgerRows: document.querySelectorAll('#ledgerBody tr').length })`);
  await tabB.shot('09-session-tab-B.png', { selector: '#session' });
  // change profile in tab B → tab A should pick it up via the storage event
  await tabB.eval(setVal('#profileForm [name=phone]', '9900011122'));
  await tabB.eval(`document.querySelector('#profileForm').requestSubmit()`); await sleep(800);
  const tabASynced = await tab.eval(`document.querySelector('#profileForm [name=phone]').value`);
  const tabALedgerRows = await tab.eval(`document.querySelectorAll('#ledgerBody tr').length`);
  await tabB.close();

  record('TC2', 'Open the application in two tabs to test session behaviour', [
    'In tab A type a draft bill, then reload tab A',
    'Open tab B on the same URL',
    'Compare tab IDs and drafts (Session Storage) and the profile/ledger (Local Storage/IndexedDB)',
    'Change the phone number in tab B and check tab A'
  ],
  tabA.id === tabAReload.id && tabAReload.field === 'Draft only in tab A' && tabBInfo.id !== tabA.id && !tabBInfo.field && tabBInfo.business === tabA.business && tabBInfo.ledgerRows === tabALedgerRows && tabASynced === '9900011122',
  {
    tabA_id: tabA.id, tabA_afterReload_id: tabAReload.id, tabA_reloads: tabAReload.reloads, tabA_draftAfterReload: tabAReload.field, tabA_chip: tabAReload.chip,
    tabB_id: tabBInfo.id, tabB_draftCustomer: tabBInfo.field || '(empty)', tabB_sessionDraft: tabBInfo.draft,
    sharedBusinessName: tabBInfo.business, ledgerRowsA: tabALedgerRows, ledgerRowsB: tabBInfo.ledgerRows,
    tabA_phoneAfterTabBSave: tabASynced
  });

  // ===================== TC4 deny location =====================
  await cdp.send('Browser.setPermission', { origin: ORIGIN, permission: { name: 'geolocation' }, setting: 'denied' });
  await tab.eval(`document.querySelector('#profile').scrollIntoView()`);
  await tab.eval(click('#geoBtn')); await sleep(1200);
  const denied = await tab.eval(`({ title: document.querySelector('#geoTitle').textContent, help: document.querySelector('#geoDetail').textContent, cls: document.querySelector('#geoVisual').className, perm: document.querySelector('#geoPerm').textContent, stateKept: document.querySelector('#stateSelect').value, toast: [...document.querySelectorAll('.toast b')].map(b => b.textContent).pop() })`);
  await tab.shot('10-geolocation-denied.png', { selector: '.card-geo', pad: 24, wait: 200 });
  await tab.eval(`document.querySelector('#invoice').scrollIntoView()`);
  await tab.eval(click('#posGeoBtn')); await sleep(1000);
  const posDenied = await tab.eval(`document.querySelector('[data-hint=pos]').textContent`);
  record('TC4', 'Deny location permission and demonstrate error handling', [
    'Set the geolocation permission to "denied" for the origin',
    'Click "Detect my state" in the profile and the location button on the invoice'
  ],
  /denied/i.test(denied.title) && denied.cls.includes('error') && /denied/.test(denied.perm) && denied.stateKept === '29' && /denied/i.test(posDenied),
  { title: denied.title, help: denied.help, permissionChip: denied.perm, stateStillSet: denied.stateKept, toast: denied.toast, invoiceHint: posDenied, successRunBeforeDenial: geoOk });
  await cdp.send('Browser.grantPermissions', { origin: ORIGIN, permissions: ['geolocation'] });

  // ===================== TC5 Web Worker =====================
  await tab.eval(`document.querySelector('#reports').scrollIntoView()`);
  await tab.eval(`document.querySelector('#sizeSeg [data-v="1000000"]').click()`);
  await sleep(1500);
  await tab.eval(click('#runWorker'));
  const pings = [];
  let midShot = false;
  for (let i = 0; i < 400; i++) {
    const t0 = Date.now();
    const st = await tab.eval(`(() => { const inp = document.querySelector('#typeTest'); inp.value += 'a'; document.querySelector('#clickTest').click(); return { running: document.querySelector('#cancelWorker').disabled === false, fps: +document.querySelector('#fpsValue').textContent, progress: document.querySelector('#progressText').textContent }; })()`);
    pings.push({ ms: Date.now() - t0, fps: st.fps });
    if (!midShot && /\//.test(st.progress) && st.running && i > 2) { midShot = true; await tab.shot('11-worker-running.png', { selector: '#reports', wait: 50 }); }
    if (!st.running && i > 1) break;
    await sleep(100);
  }
  const workerRes = await tab.eval(`({ text: document.querySelector('#progressText').textContent, longest: document.querySelector('#longestFrame').textContent, typed: document.querySelector('#typeTest').value.length, clicks: +document.querySelector('#clickCount').textContent, meta: document.querySelector('#reportMeta').textContent, session: !!sessionStorage.getItem('ll.report'), local: JSON.parse(localStorage.getItem('ll.lastReport')) })`);
  await tab.shot('12-worker-report.png', { selector: '#reports' });
  const maxPing = Math.max(...pings.map((p) => p.ms));
  const avgPing = Math.round(pings.reduce((s, p) => s + p.ms, 0) / pings.length);
  const minFps = Math.min(...pings.slice(1).map((p) => p.fps));

  // same job on the main thread, for contrast
  await tab.eval(`document.querySelector('#sizeSeg [data-v="250000"]').click()`);
  await tab.eval(click('#runMain'));
  await sleep(80); const t0 = Date.now(); await tab.eval('1'); const firstMainPing = Date.now() - t0;
  let mainDone = false; for (let i = 0; i < 200 && !mainDone; i++) { await sleep(150); mainDone = await tab.eval(`document.querySelector('#runWorker').disabled === false`); }
  await sleep(700);
  const mainRes = await tab.eval(`({ text: document.querySelector('#progressText').textContent, longest: document.querySelector('#longestFrame').textContent })`);
  await tab.shot('13-main-thread-compare.png', { selector: '#reports .grid-lab', pad: 10 });

  record('TC5', 'Process a large dataset in a Web Worker while the page stays responsive', [
    'Choose 1M bills (about 4 million line items, 1M SHA-256 IRNs) and click "Analyse in worker"',
    'Every 100 ms while it runs: type a character, click a button and read the FPS meter',
    'Repeat with "Run on main thread" for comparison'
  ],
  workerRes.session && workerRes.local && workerRes.local.mode === 'worker' && maxPing < 300,
  {
    workerResult: workerRes.text, longestFrameDuringWorker: workerRes.longest,
    pageRoundTripsWhileRunning: pings.length, avgRoundTripMs: avgPing, maxRoundTripMs: maxPing, minFpsWhileRunning: minFps,
    charactersTypedDuringRun: workerRes.typed, clicksDuringRun: workerRes.clicks,
    cachedInSessionStorage: workerRes.session, summaryInLocalStorage: workerRes.local,
    mainThreadResult: mainRes.text, mainThreadLongestFrame: mainRes.longest, firstPingDuringMainThreadRunMs: firstMainPing
  });

  // ===================== responsive + dark screenshots =====================
  await tab.go(URL_);
  await tab.shot('14-full-page-desktop.png', { full: true });
  await tab.eval(`document.querySelector('#themeSeg [data-v=dark]').click()`); await sleep(600);
  await tab.go(URL_);
  await tab.shot('15-hero-dark.png');
  await tab.shot('16-invoice-dark.png', { selector: '#invoice' });
  await tab.eval(`document.querySelector('#themeSeg [data-v=light]').click()`); await sleep(300);
  const mob = await openTab(cdp, null, 390, 844, true);
  await mob.go(URL_);
  await mob.shot('17-mobile-hero.png');
  await mob.eval(click('#burger')); await sleep(800);
  await mob.shot('18-mobile-menu.png');
  await mob.eval(click('#burger')); await sleep(300);
  await mob.shot('19-mobile-invoice.png', { selector: '#invoice' });
  await mob.shot('20-mobile-ledger.png', { selector: '#ledger' });
  await mob.close();
  const tabl = await openTab(cdp, null, 820, 1180, true);
  await tabl.go(URL_);
  await tabl.shot('21-tablet-profile.png', { selector: '#profile' });
  await tabl.close();

  // ===================== TC1 close + reopen browser =====================
  const beforeClose = await tab.eval(`(async () => ({ business: document.querySelector('#profileForm [name=businessName]').value, state: document.querySelector('#stateSelect').value, compact: document.querySelector('#compactSwitch').checked, invoices: await ${dbCount}, lastReport: !!localStorage.getItem('ll.lastReport'), sessionTab: JSON.parse(sessionStorage.getItem('ll.tab')).id }))()`);
  await cdp.send('Browser.close').catch(() => {});
  cdp.close();
  await new Promise((r) => { if (browserProc.exitCode !== null) r(); else browserProc.once('exit', r); setTimeout(r, 8000); });
  await sleep(1500);
  console.log('      browser closed; relaunching with the same profile…');
  cdp = await connect(await launch());
  tab = await openTab(cdp, URL_);
  await sleep(800);
  const afterReopen = await tab.eval(`(async () => ({ business: document.querySelector('#profileForm [name=businessName]').value, state: document.querySelector('#stateSelect').value, compact: document.querySelector('#compactSwitch').checked, invoices: await ${dbCount}, ledgerRows: document.querySelectorAll('#ledgerBody tr').length, welcome: document.querySelector('#welcomeLine').textContent, geo: document.querySelector('#geoTitle').textContent, lastReport: document.querySelector('#lastReport').textContent, sessionTab: JSON.parse(sessionStorage.getItem('ll.tab')).id, draft: sessionStorage.getItem('ll.draft') }))()`);
  await tab.shot('22-after-browser-restart.png');
  await tab.shot('23-after-restart-profile.png', { selector: '#profile' });
  record('TC1', 'Close and reopen the browser to test persistent data', [
    'Save the profile, preferences and invoices, then close the whole browser (Browser.close)',
    'Relaunch the browser with the same user profile and open the app'
  ],
  afterReopen.business === beforeClose.business && afterReopen.state === beforeClose.state && afterReopen.compact === beforeClose.compact &&
    afterReopen.invoices === beforeClose.invoices && afterReopen.ledgerRows === beforeClose.invoices && afterReopen.sessionTab !== beforeClose.sessionTab,
  {
    beforeClose, afterReopen_business: afterReopen.business, afterReopen_state: afterReopen.state, afterReopen_compactPref: afterReopen.compact,
    afterReopen_invoicesInDB: afterReopen.invoices, afterReopen_ledgerRowsShown: afterReopen.ledgerRows,
    welcomeLine: afterReopen.welcome, savedLocation: afterReopen.geo, lastReport: afterReopen.lastReport,
    newSessionTabId: afterReopen.sessionTab, sessionDraftAfterRestart: afterReopen.draft
  });

  await cdp.send('Browser.close').catch(() => {});
  cdp.close();
  server.close();

  results.sort((a, b) => a.id.localeCompare(b.id));
  fs.writeFileSync(path.join(__dirname, 'test-results.json'), JSON.stringify({ ranAt: new Date().toISOString(), browser: BROWSER, results }, null, 2));
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} test cases passed. Results: tests/test-results.json`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  try { browserProc && browserProc.kill(); } catch (_) { /* ignore */ }
  server.close();
  process.exit(1);
});
