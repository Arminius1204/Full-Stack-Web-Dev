/* Ledgerleaf – application controller.
   Wires the five Web APIs into one GST invoicing workflow:

   Geolocation ──► business state (Local Storage) ──► CGST/SGST vs IGST on the draft (Session Storage)
        └────────► location tag on the saved invoice (IndexedDB)
   IndexedDB ledger ──► Web Worker GSTR-1 analysis ──► report cached in Session Storage,
                                                     summary kept in Local Storage
*/
(function () {
  'use strict';
  const LL = window.LL;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const CATALOGUE = [
    { desc: 'Rice (5 kg bag)', hsn: '1006', rate: 5, price: 310 },
    { desc: 'Wheat atta (10 kg)', hsn: '1101', rate: 5, price: 460 },
    { desc: 'Toor dal (1 kg)', hsn: '0713', rate: 5, price: 165 },
    { desc: 'Sunflower oil (1 L)', hsn: '1512', rate: 5, price: 155 },
    { desc: 'Tea powder (500 g)', hsn: '0902', rate: 5, price: 260 },
    { desc: 'Ghee (1 L)', hsn: '0405', rate: 5, price: 640 },
    { desc: 'Fresh milk (1 L)', hsn: '0401', rate: 0, price: 56 },
    { desc: 'Bath soap', hsn: '3401', rate: 5, price: 42 },
    { desc: 'Shampoo (340 ml)', hsn: '3305', rate: 18, price: 220 },
    { desc: 'Detergent powder (1 kg)', hsn: '3402', rate: 18, price: 135 },
    { desc: 'LED bulb 9W', hsn: '8539', rate: 18, price: 110 },
    { desc: 'Mixer grinder', hsn: '8509', rate: 18, price: 3200 },
    { desc: 'Copper wire roll', hsn: '8544', rate: 18, price: 2400 },
    { desc: 'Cotton T-shirt', hsn: '6109', rate: 5, price: 450 },
    { desc: 'Notebook (200 pages)', hsn: '4820', rate: 0, price: 60 },
    { desc: 'Gold ring (per g)', hsn: '7113', rate: 3, price: 7400 },
    { desc: 'Aerated drink (750 ml)', hsn: '2202', rate: 40, price: 45 },
    { desc: 'Bike servicing', hsn: '9987', rate: 18, price: 850 },
    { desc: 'Catering per plate', hsn: '9963', rate: 5, price: 280 }
  ];

  const state = {
    store: null,
    invoices: [],
    filter: 'all',
    query: '',
    draft: null,
    worker: null,
    running: false,
    size: 500000,
    tab: null,
    lastSupply: '',
    channel: null
  };

  // ------------------------------------------------------------------ helpers
  const prefs = () => LL.Prefs.prefs();
  const money = (p) => (prefs().compactNumbers ? LL.fmtCompact(p) : LL.fmt(p));
  const stateName = (code) => LL.STATES[code] || '–';

  function toast(title, msg, opts = {}) {
    const box = $('#toasts');
    const el = document.createElement('div');
    el.className = 'toast ' + (opts.type || '');
    el.setAttribute('role', opts.type === 'error' ? 'alert' : 'status');
    el.innerHTML = `<div><b>${LL.esc(title)}</b>${msg ? `<span>${LL.esc(msg)}</span>` : ''}</div>`;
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

  function banner(html, dismissable = true) {
    const b = $('#banner');
    b.innerHTML = `<span>${html}</span>` + (dismissable ? '<button type="button">Dismiss</button>' : '');
    b.hidden = false;
    const btn = b.querySelector('button');
    if (btn) btn.onclick = () => { b.hidden = true; };
  }

  function confirmBox(title, text, okLabel = 'Delete') {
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

  function setSeg(seg, value) {
    $$('button', seg).forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === String(value))));
  }

  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  function stateOptions(select, placeholder) {
    select.innerHTML = `<option value="">${placeholder}</option>` + Object.entries(LL.STATES)
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([c, n]) => `<option value="${c}">${n} (${c})</option>`).join('');
  }

  const log = (a, d) => LL.Tab.log(a, d);

  // ------------------------------------------------------------------ prefs (Local Storage)
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  function applyPrefs() {
    const p = prefs();
    const dark = p.theme === 'dark' || (p.theme === 'auto' && mql.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const reducedOS = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.documentElement.classList.toggle('no-motion', !p.motion || reducedOS);
    setSeg($('#themeSeg'), p.theme);
    $('#motionSwitch').checked = p.motion;
    $('#compactSwitch').checked = p.compactNumbers;
    $('#motionToggle').setAttribute('aria-pressed', String(p.motion));
    $('meta[name="theme-color"]').content = dark ? '#0e1a14' : '#173326';
  }
  function updatePrefs(patch, label) {
    const p = Object.assign(prefs(), patch);
    LL.Prefs.savePrefs(p);
    applyPrefs();
    if (label) log('Preference changed', label);
    renderInspector();
  }

  function bindPrefs() {
    $('#themeSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      updatePrefs({ theme: b.dataset.v }, 'Theme → ' + b.dataset.v);
    });
    $('#themeToggle').addEventListener('click', () => {
      const dark = document.documentElement.dataset.theme === 'dark';
      updatePrefs({ theme: dark ? 'light' : 'dark' }, 'Theme → ' + (dark ? 'light' : 'dark'));
    });
    $('#motionSwitch').addEventListener('change', (e) => updatePrefs({ motion: e.target.checked }, 'Animations ' + (e.target.checked ? 'on' : 'off')));
    $('#motionToggle').addEventListener('click', () => updatePrefs({ motion: !prefs().motion }, 'Animations ' + (!prefs().motion ? 'on' : 'off')));
    $('#compactSwitch').addEventListener('change', (e) => {
      updatePrefs({ compactNumbers: e.target.checked }, 'Short amounts ' + (e.target.checked ? 'on' : 'off'));
      renderLedger(); recompute();
    });
    mql.addEventListener && mql.addEventListener('change', () => { if (prefs().theme === 'auto') applyPrefs(); });
  }

  // ------------------------------------------------------------------ profile (Local Storage)
  function fillProfileForm() {
    const p = LL.Prefs.profile();
    const f = $('#profileForm');
    ['businessName', 'gstin', 'address', 'phone', 'invoicePrefix', 'nextInvoiceNo'].forEach((k) => { f.elements[k].value = p[k] ?? ''; });
    f.elements.stateCode.value = p.stateCode || '';
    f.elements.defaultRate.value = String(p.defaultRate ?? 18);
    validateProfileGstin();
    $('#nextNoPreview').textContent = LL.Prefs.nextInvoiceNumber();
    const saved = LL.local.get('profileSavedAt', null);
    const chip = $('#profileSaved');
    if (p.businessName && saved) { chip.textContent = 'Saved · ' + LL.timeAgo(saved); chip.className = 'chip ok'; }
    else { chip.textContent = 'Not saved yet'; chip.className = 'chip'; }
    renderGeoSaved();
  }

  function validateProfileGstin() {
    const f = $('#profileForm');
    const input = f.elements.gstin;
    const hint = $('[data-hint="gstin"]');
    const v = LL.validateGstin(input.value);
    input.classList.remove('invalid', 'valid');
    hint.className = 'hint';
    if (v.empty) { hint.textContent = "Leave empty if you're not registered yet."; return true; }
    if (!v.ok) { input.classList.add('invalid'); hint.classList.add('bad'); hint.textContent = v.reason; return false; }
    input.classList.add('valid'); hint.classList.add('ok');
    hint.textContent = 'Valid GSTIN · registered in ' + stateName(v.stateCode);
    if (!f.elements.stateCode.value) {
      f.elements.stateCode.value = v.stateCode;
      $('[data-hint="state"]').textContent = 'Filled from your GSTIN.';
    }
    return true;
  }

  function bindProfile() {
    const f = $('#profileForm');
    f.elements.gstin.addEventListener('input', () => { f.elements.gstin.value = f.elements.gstin.value.toUpperCase().replace(/\s/g, ''); validateProfileGstin(); });
    f.elements.invoicePrefix.addEventListener('input', () => {
      const prefix = f.elements.invoicePrefix.value.toUpperCase() || 'INV';
      const no = Number(f.elements.nextInvoiceNo.value) || 1;
      $('#nextNoPreview').textContent = `${prefix}/${LL.financialYear()}/${String(no).padStart(4, '0')}`;
    });
    f.elements.nextInvoiceNo.addEventListener('input', () => f.elements.invoicePrefix.dispatchEvent(new Event('input')));
    f.elements.stateCode.addEventListener('change', () => { f.elements.stateCode.classList.remove('invalid'); });

    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = f.elements.businessName.value.trim();
      let ok = true;
      f.elements.businessName.classList.toggle('invalid', !name);
      if (!name) ok = false;
      if (!validateProfileGstin()) ok = false;
      const gst = LL.validateGstin(f.elements.gstin.value);
      const st = f.elements.stateCode.value;
      f.elements.stateCode.classList.toggle('invalid', !st);
      if (!st) ok = false;
      if (gst.ok && st && gst.stateCode !== st) {
        f.elements.stateCode.classList.add('invalid');
        $('[data-hint="state"]').textContent = `Your GSTIN is registered in ${stateName(gst.stateCode)}. Bill from that state.`;
        ok = false;
      }
      if (!ok) { toast('Check the highlighted fields', 'The profile was not saved.', { type: 'error' }); return; }

      const old = LL.Prefs.profile();
      const oldNext = LL.Prefs.nextInvoiceNumber();
      const p = Object.assign(old, {
        businessName: name,
        gstin: gst.ok ? gst.value : '',
        stateCode: st,
        address: f.elements.address.value.trim(),
        phone: f.elements.phone.value.trim(),
        invoicePrefix: (f.elements.invoicePrefix.value.trim() || 'INV').toUpperCase(),
        defaultRate: Number(f.elements.defaultRate.value),
        nextInvoiceNo: Math.max(1, parseInt(f.elements.nextInvoiceNo.value, 10) || 1)
      });
      if (p.geo && p.geo.stateCode && p.geo.stateCode !== st) p.geo.overridden = true;
      const saved = LL.Prefs.saveProfile(p);
      LL.local.set('profileSavedAt', Date.now());
      fillProfileForm();
      // keep an untouched draft number in sync with the new numbering
      if (state.draft && !state.draft.editingId && state.draft.number === oldNext) {
        state.draft.number = LL.Prefs.nextInvoiceNumber();
        $('#invoiceForm').elements.number.value = state.draft.number;
      }
      if (state.draft && !state.draft.placeOfSupply) { state.draft.placeOfSupply = st; $('#posSelect').value = st; }
      saveDraft(); recompute(); renderWelcome(); renderInspector();
      log('Profile saved', name + ' · ' + stateName(st));
      toast(saved ? 'Profile saved' : 'Saved for this page only', saved ? 'It will still be here after you close the browser.' : 'Local Storage refused the write.', { type: saved ? '' : 'warn' });
    });

    $('#profileReset').addEventListener('click', async () => {
      if (!(await confirmBox('Forget business details?', 'This clears your profile and saved location from Local Storage. Invoices in the ledger are not touched.', 'Forget'))) return;
      LL.local.remove('profile'); LL.local.remove('profileSavedAt');
      fillProfileForm(); recompute(); renderWelcome(); renderInspector();
      log('Profile cleared');
      toast('Profile cleared');
    });
  }

  function renderWelcome() {
    const p = LL.Prefs.profile();
    const last = LL.local.get('lastVisit', null);
    const line = $('#welcomeLine');
    if (p.businessName) {
      line.textContent = `Welcome back, ${p.businessName}` + (last ? ` · last visit ${LL.timeAgo(last)}` : '');
    } else if (last) {
      line.textContent = `Good to see you again · last visit ${LL.timeAgo(last)}`;
    }
    $('#lastVisit').textContent = last
      ? `Last visit: ${LL.fmtDateTime(last)} (Local Storage). Visits on this browser: ${LL.local.get('visits', 1)}.`
      : 'First visit on this browser.';
  }

  // ------------------------------------------------------------------ Geolocation
  function setGeoUI(mode, title, detail) {
    const box = $('#geoVisual');
    box.classList.remove('searching', 'found', 'error');
    if (mode) box.classList.add(mode);
    $('#geoTitle').textContent = title;
    $('#geoDetail').textContent = detail;
  }

  function renderGeoSaved() {
    const g = LL.Prefs.profile().geo;
    if (!g) { setGeoUI('', 'Location not detected yet', 'Your coordinates stay on this device.'); return; }
    setGeoUI('found', `${stateName(g.stateCode)} (${g.stateCode})`,
      `${g.lat.toFixed(4)}°, ${g.lon.toFixed(4)}° · ±${g.accuracy} m · saved ${LL.timeAgo(g.at)}` + (g.overridden ? ' · state changed by hand' : ''));
  }

  async function updatePermChip() {
    const chip = $('#geoPerm');
    const s = await LL.permissionState((ns) => { paint(ns); log('Location permission changed', ns); });
    paint(s);
    function paint(v) {
      chip.textContent = 'permission: ' + v;
      chip.className = 'chip ' + (v === 'granted' ? 'ok' : v === 'denied' ? 'bad' : v === 'prompt' ? 'warn' : '');
    }
  }

  async function detectBusinessState() {
    const btn = $('#geoBtn');
    btn.disabled = true;
    setGeoUI('searching', 'Finding you…', 'Your browser may ask for permission.');
    try {
      const r = await LL.locate();
      if (!r.inIndia) {
        setGeoUI('error', 'Outside India?', `${r.lat.toFixed(3)}°, ${r.lon.toFixed(3)}° doesn't match an Indian state. Pick your state from the list.`);
        log('Location outside India', `${r.lat.toFixed(3)}, ${r.lon.toFixed(3)}`);
        flagStateSelect();
        return;
      }
      const p = LL.Prefs.profile();
      const gst = LL.validateGstin(p.gstin);
      p.geo = { lat: r.lat, lon: r.lon, accuracy: r.accuracy, at: r.at, stateCode: r.stateCode };
      if (gst.ok && gst.stateCode !== r.stateCode) {
        // registered elsewhere – keep the GSTIN state but tell the user
        toast('You seem to be in ' + r.stateName, `Your GSTIN is registered in ${stateName(gst.stateCode)}, so that stays your billing state.`, { type: 'warn', timeout: 7000 });
        p.geo.overridden = true;
      } else {
        p.stateCode = r.stateCode;
      }
      LL.Prefs.saveProfile(p);
      $('#profileForm').elements.stateCode.value = p.stateCode;
      $('[data-hint="state"]').textContent = 'Detected from your location.';
      renderGeoSaved();
      if (state.draft && !state.draft.placeOfSupply) { state.draft.placeOfSupply = p.stateCode; $('#posSelect').value = p.stateCode; saveDraft(); }
      recompute(); renderInspector();
      log('Location detected', `${r.stateName} · ±${r.accuracy} m`);
      toast('Location found: ' + r.stateName, 'Saved to your profile. Intra-state bills will use CGST + SGST.');
    } catch (err) {
      setGeoUI('error', err.title, err.help);
      flagStateSelect();
      log('Location failed', err.title);
      toast(err.title, err.help, { type: 'error', timeout: 8000 });
    } finally {
      btn.disabled = false;
      updatePermChip();
    }
  }

  function flagStateSelect() {
    const sel = $('#profileForm').elements.stateCode;
    sel.classList.add('invalid');
    $('[data-hint="state"]').textContent = 'Choose your state here instead.';
    setTimeout(() => sel.classList.remove('invalid'), 4000);
  }

  function bindGeo() {
    $('#geoBtn').addEventListener('click', detectBusinessState);
    $('#geoClear').addEventListener('click', () => {
      const p = LL.Prefs.profile(); p.geo = null; LL.Prefs.saveProfile(p);
      renderGeoSaved(); renderInspector(); log('Saved location cleared');
      toast('Saved location cleared', 'Your state selection is kept.');
    });
    // Counter-sale shortcut: place of supply = where you are right now
    $('#posGeoBtn').addEventListener('click', async () => {
      const btn = $('#posGeoBtn'); const hint = $('[data-hint="pos"]');
      btn.classList.add('busy'); hint.className = 'hint'; hint.textContent = 'Locating…';
      try {
        const r = await LL.locate();
        if (!r.inIndia) throw { title: 'Outside India', help: 'Choose the place of supply manually.' };
        state.draft.placeOfSupply = r.stateCode;
        state.draft.geo = { lat: r.lat, lon: r.lon, accuracy: r.accuracy, at: r.at, stateCode: r.stateCode };
        $('#posSelect').value = r.stateCode;
        hint.className = 'hint ok'; hint.textContent = `Counter sale at your location: ${r.stateName}`;
        saveDraft(); recompute();
        log('Place of supply from location', r.stateName);
      } catch (err) {
        hint.className = 'hint bad'; hint.textContent = (err.title || 'Location error') + '. Pick the state from the list.';
        $('#posSelect').classList.add('invalid'); setTimeout(() => $('#posSelect').classList.remove('invalid'), 3000);
        log('Location failed', err.title || '');
        toast(err.title || 'Location error', err.help || '', { type: 'error' });
      } finally { btn.classList.remove('busy'); updatePermChip(); }
    });
  }

  // ------------------------------------------------------------------ Draft invoice (Session Storage)
  function emptyItem() { return { desc: '', hsn: '', qty: 1, price: '', rate: LL.Prefs.profile().defaultRate ?? 18 }; }
  function newDraft() {
    const p = LL.Prefs.profile();
    return {
      number: LL.Prefs.nextInvoiceNumber(), date: LL.todayISO(), customerName: '', customerGstin: '',
      placeOfSupply: p.stateCode || '', notes: '', items: [emptyItem()], editingId: null, geo: null
    };
  }
  const draftHasContent = (d) => d && (d.customerName || d.customerGstin || d.items.some((i) => i.desc || Number(i.price)));

  const saveDraft = debounce(function () {
    if (!state.draft) return;
    LL.session.set('draft', state.draft);
    renderDraftChip(); renderSession(); renderInspector();
  }, 180);

  function renderDraftChip(restored) {
    const chip = $('#draftChip');
    const n = state.draft.items.filter((i) => i.desc || Number(i.price)).length;
    if (state.draft.editingId) { chip.textContent = 'Editing saved invoice'; chip.className = 'chip warn'; }
    else if (restored) { chip.textContent = 'Restored from this tab'; chip.className = 'chip ok'; }
    else if (draftHasContent(state.draft)) { chip.textContent = `Draft kept in this tab · ${n} item${n === 1 ? '' : 's'}`; chip.className = 'chip ok'; }
    else { chip.textContent = 'Empty draft'; chip.className = 'chip'; }
  }

  function fillInvoiceForm() {
    const f = $('#invoiceForm');
    const d = state.draft;
    f.elements.number.value = d.number;
    f.elements.date.value = d.date;
    f.elements.customerName.value = d.customerName;
    f.elements.customerGstin.value = d.customerGstin;
    f.elements.placeOfSupply.value = d.placeOfSupply;
    f.elements.notes.value = d.notes;
    $('#editorTitle').textContent = d.editingId ? 'Editing ' + d.number : 'Tax invoice';
    $('#saveInvoice span').textContent = d.editingId ? 'Update invoice' : 'Save to ledger';
    validateCustomerGstin(false);
    renderRows();
    recompute();
  }

  function rowHTML(it, i) {
    const rates = LL.GST_RATES.map((r) => `<option value="${r}" ${Number(it.rate) === r ? 'selected' : ''}>${r}%</option>`).join('');
    return `<div class="item-row" data-i="${i}">
      <label class="cell cell-desc"><span class="row-label">Item</span><input data-k="desc" value="${LL.esc(it.desc)}" placeholder="Item or service" list="itemList" aria-label="Item ${i + 1} description"></label>
      <label class="cell"><span class="row-label">HSN/SAC</span><input data-k="hsn" value="${LL.esc(it.hsn)}" inputmode="numeric" maxlength="8" placeholder="1006" class="mono" aria-label="HSN code"></label>
      <label class="cell"><span class="row-label">Qty</span><input data-k="qty" type="number" min="0" step="any" value="${LL.esc(it.qty)}" aria-label="Quantity"></label>
      <label class="cell"><span class="row-label">Rate ₹</span><input data-k="price" type="number" min="0" step="0.01" value="${LL.esc(it.price)}" placeholder="0.00" aria-label="Unit price"></label>
      <label class="cell"><span class="row-label">GST</span><select data-k="rate" aria-label="GST rate">${rates}</select></label>
      <div class="cell item-amt" data-amt>₹0.00</div>
      <button type="button" class="row-del" aria-label="Remove item ${i + 1}">✕</button>
    </div>`;
  }

  function renderRows() {
    $('#itemRows').innerHTML = state.draft.items.map(rowHTML).join('');
  }

  function bindInvoice() {
    const f = $('#invoiceForm');
    const dl = document.createElement('datalist');
    dl.id = 'itemList';
    dl.innerHTML = CATALOGUE.map((c) => `<option value="${LL.esc(c.desc)}">HSN ${c.hsn} · ${c.rate}% · ₹${c.price}</option>`).join('');
    document.body.appendChild(dl);

    f.addEventListener('input', (e) => {
      const t = e.target;
      const row = t.closest('.item-row');
      if (row) {
        const i = Number(row.dataset.i), k = t.dataset.k;
        state.draft.items[i][k] = t.value;
        if (k === 'desc') {
          const hit = CATALOGUE.find((c) => c.desc.toLowerCase() === t.value.trim().toLowerCase());
          if (hit) {
            const it = state.draft.items[i];
            it.hsn = hit.hsn; it.rate = hit.rate; if (!Number(it.price)) it.price = hit.price;
            row.querySelector('[data-k="hsn"]').value = it.hsn;
            row.querySelector('[data-k="rate"]').value = String(it.rate);
            row.querySelector('[data-k="price"]').value = it.price;
          }
        }
      } else if (t.name) {
        const map = { number: 'number', date: 'date', customerName: 'customerName', customerGstin: 'customerGstin', placeOfSupply: 'placeOfSupply', notes: 'notes' };
        if (map[t.name]) state.draft[map[t.name]] = t.value;
        if (t.name === 'customerGstin') {
          t.value = t.value.toUpperCase().replace(/\s/g, '');
          state.draft.customerGstin = t.value;
          validateCustomerGstin(true);
        }
        if (t.name === 'customerName') {
          const known = knownCustomers().find((c) => c.name === t.value);
          if (known && known.gstin && !state.draft.customerGstin) {
            state.draft.customerGstin = known.gstin; f.elements.customerGstin.value = known.gstin; validateCustomerGstin(true);
          }
        }
        if (t.name === 'placeOfSupply') { $('[data-hint="pos"]').textContent = ''; state.draft.geo = null; }
      }
      recompute(); saveDraft();
    });

    $('#itemRows').addEventListener('click', (e) => {
      const del = e.target.closest('.row-del'); if (!del) return;
      const row = del.closest('.item-row');
      const i = Number(row.dataset.i);
      row.classList.add('removing');
      setTimeout(() => {
        state.draft.items.splice(i, 1);
        if (!state.draft.items.length) state.draft.items.push(emptyItem());
        renderRows(); recompute(); saveDraft();
      }, document.documentElement.classList.contains('no-motion') ? 0 : 320);
    });

    $('#addRow').addEventListener('click', () => {
      state.draft.items.push(emptyItem());
      const i = state.draft.items.length - 1;
      $('#itemRows').insertAdjacentHTML('beforeend', rowHTML(state.draft.items[i], i));
      $(`.item-row[data-i="${i}"] input`).focus();
      recompute(); saveDraft();
    });

    $('#clearDraft').addEventListener('click', async () => {
      if (draftHasContent(state.draft) && !(await confirmBox('Clear this draft?', 'The bill you are typing will be discarded from this tab.', 'Clear'))) return;
      state.draft = newDraft();
      LL.session.remove('draft');
      fillInvoiceForm(); renderDraftChip(); renderSession(); renderInspector();
      log('Draft cleared');
    });

    $('#saveInvoice').addEventListener('click', saveInvoice);
    $('#previewInvoice').addEventListener('click', () => {
      const rec = buildRecord();
      openInvoiceDialog(Object.assign(rec, { id: state.draft.editingId, status: 'draft' }), true);
    });

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && document.activeElement.closest('#invoiceForm')) { e.preventDefault(); saveInvoice(); }
    });
  }

  function validateCustomerGstin(autoPos) {
    const f = $('#invoiceForm');
    const input = f.elements.customerGstin;
    const hint = $('[data-hint="custGstin"]');
    const v = LL.validateGstin(input.value);
    input.classList.remove('invalid', 'valid'); hint.className = 'hint';
    if (v.empty) { hint.textContent = 'B2C sale (unregistered customer)'; return; }
    if (!v.ok) { input.classList.add('invalid'); hint.classList.add('bad'); hint.textContent = v.reason; return; }
    input.classList.add('valid'); hint.classList.add('ok'); hint.textContent = 'B2B · ' + stateName(v.stateCode);
    if (autoPos && state.draft.placeOfSupply !== v.stateCode) {
      state.draft.placeOfSupply = v.stateCode; state.draft.geo = null;
      f.elements.placeOfSupply.value = v.stateCode;
      $('[data-hint="pos"]').className = 'hint ok';
      $('[data-hint="pos"]').textContent = 'Set from the customer GSTIN';
    }
  }

  function supplyInfo() {
    const p = LL.Prefs.profile();
    const sup = p.stateCode, pos = state.draft.placeOfSupply;
    return { sup, pos, intra: !!sup && sup === pos, ready: !!sup && !!pos };
  }

  function recompute() {
    if (!state.draft) return;
    const s = supplyInfo();
    const pill = $('#supplyPill');
    let cls = '', text;
    if (!s.sup) text = 'Set your business state in the profile (or detect it) to work out the tax type';
    else if (!s.pos) text = 'Choose the place of supply';
    else if (s.intra) { cls = 'intra'; text = `Intra-state · ${stateName(s.sup)} → ${stateName(s.pos)} · CGST + SGST`; }
    else { cls = 'inter'; text = `Inter-state · ${stateName(s.sup)} → ${stateName(s.pos)} · IGST`; }
    pill.className = 'supply-pill ' + cls;
    if (state.lastSupply && state.lastSupply !== cls) { void pill.offsetWidth; pill.classList.add('flip'); }
    state.lastSupply = cls;
    $('#supplyText').textContent = text;

    const t = LL.computeInvoice(state.draft.items, s.intra);
    $$('#itemRows .item-row').forEach((row) => {
      const l = t.lines[Number(row.dataset.i)];
      if (l) row.querySelector('[data-amt]').textContent = LL.fmt(l.total);
    });
    $('.totals').classList.toggle('inter', s.ready && !s.intra);
    $('#tTaxable').textContent = money(t.taxable);
    $('#tCgst').textContent = money(t.cgst);
    $('#tSgst').textContent = money(t.sgst);
    $('#tIgst').textContent = money(t.igst);
    $('#tRound').textContent = (t.roundOff >= 0 ? '+' : '−') + LL.fmt(Math.abs(t.roundOff));
    const total = $('#tTotal');
    const newTotal = LL.fmt0(t.total);
    if (total.textContent !== newTotal) { total.textContent = newTotal; total.classList.remove('bump'); void total.offsetWidth; total.classList.add('bump'); }
    $('#tWords').textContent = LL.amountInWords(t.total);
    renderGuard();
    return t;
  }

  function invoiceIssues() {
    const d = state.draft, p = LL.Prefs.profile(), issues = [];
    if (!p.businessName) issues.push('Add your business name in the profile.');
    if (!p.stateCode) issues.push('Your business state is not set.');
    if (!d.number.trim()) issues.push('Invoice number is empty.');
    else if (state.invoices.some((r) => r.number === d.number.trim() && r.id !== d.editingId)) issues.push(`Invoice number ${d.number} is already in the ledger.`);
    if (!d.date) issues.push('Pick an invoice date.');
    else if (d.date > LL.todayISO()) issues.push('Invoice date is in the future.');
    if (!d.customerName.trim()) issues.push('Customer name is missing.');
    const g = LL.validateGstin(d.customerGstin);
    if (!g.empty && !g.ok) issues.push('Customer GSTIN: ' + g.reason);
    if (g.ok && d.placeOfSupply && g.stateCode !== d.placeOfSupply) issues.push(`Place of supply differs from the customer's GSTIN state (${stateName(g.stateCode)}).`);
    if (!d.placeOfSupply) issues.push('Choose the place of supply.');
    if (g.ok && p.gstin && g.value === p.gstin) issues.push('Customer GSTIN is the same as yours.');
    const valid = d.items.filter((i) => Number(i.qty) > 0 && Number(i.price) > 0);
    if (!valid.length) issues.push('Add at least one item with a quantity and price.');
    if (d.items.some((i) => (i.desc || Number(i.price)) && i.hsn && !/^\d{4,8}$/.test(i.hsn))) issues.push('HSN/SAC codes should be 4–8 digits.');
    return issues;
  }

  function renderGuard() {
    const issues = invoiceIssues();
    $('#guardList').innerHTML = issues.length
      ? issues.slice(0, 4).map((i) => `<li>${LL.esc(i)}</li>`).join('') + (issues.length > 4 ? `<li>+${issues.length - 4} more</li>` : '')
      : '<li class="ok">Ready to save ✓</li>';
    return issues;
  }

  function buildRecord() {
    const d = state.draft, p = LL.Prefs.profile();
    const s = supplyInfo();
    const items = d.items
      .filter((i) => Number(i.qty) > 0 && Number(i.price) > 0)
      .map((i) => ({ desc: i.desc.trim() || 'Item', hsn: (i.hsn || '').trim(), qty: Number(i.qty), price: Number(i.price), rate: Number(i.rate) }));
    const g = LL.validateGstin(d.customerGstin);
    const totals = LL.computeInvoice(items, s.intra);
    delete totals.lines;
    let geo = null;
    if ($('#geoTag').checked) {
      const src = d.geo || p.geo;
      if (src) geo = { lat: src.lat, lon: src.lon, accuracy: src.accuracy, stateCode: src.stateCode, source: d.geo ? 'counter' : 'business' };
    }
    return {
      number: d.number.trim(), date: d.date,
      customer: { name: d.customerName.trim(), gstin: g.ok ? g.value : '', stateCode: g.ok ? g.stateCode : d.placeOfSupply },
      supplier: { name: p.businessName, gstin: p.gstin, stateCode: p.stateCode, address: p.address, phone: p.phone },
      supplierState: p.stateCode, placeOfSupply: d.placeOfSupply,
      supplyType: s.intra ? 'intra' : 'inter', type: g.ok ? 'B2B' : 'B2C',
      items, totals, notes: d.notes.trim(), geo
    };
  }

  async function saveInvoice() {
    const issues = renderGuard();
    if (issues.length) {
      toast('Not saved yet', issues[0], { type: 'error' });
      const card = $('.totals'); card.animate && !document.documentElement.classList.contains('no-motion') &&
        card.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-8px)' }, { transform: 'translateX(8px)' }, { transform: 'translateX(0)' }], { duration: 320 });
      return;
    }
    const rec = buildRecord();
    const btn = $('#saveInvoice'); btn.disabled = true;
    try {
      let saved;
      if (state.draft.editingId) {
        saved = await state.store.put(Object.assign(rec, { id: state.draft.editingId }));
        log('Invoice updated', saved.number);
        toast('Invoice updated', saved.number + ' · ' + LL.fmt(saved.totals.total));
      } else {
        saved = await state.store.add(Object.assign(rec, { status: 'unpaid' }));
        LL.Prefs.bumpInvoiceCounter();
        log('Invoice saved', `${saved.number} · ${LL.fmt(saved.totals.total)}`);
        toast('Saved to ledger', `${saved.number} · ${LL.fmt(saved.totals.total)}`, {
          action: { label: 'View', fn: () => openInvoiceDialog(saved) }
        });
      }
      state.draft = newDraft();
      LL.session.remove('draft');
      fillInvoiceForm(); renderDraftChip(); fillProfileForm();
      await refreshLedger(saved.id);
      notifyOtherTabs();
    } catch (err) {
      toast('Could not save invoice', err.message, { type: 'error', timeout: 8000 });
      log('Save failed', err.message);
    } finally { btn.disabled = false; }
  }

  // ------------------------------------------------------------------ Ledger (IndexedDB)
  async function refreshLedger(flashId) {
    try { state.invoices = await state.store.getAll(); }
    catch (err) { toast('Could not read the ledger', err.message, { type: 'error' }); state.invoices = []; }
    renderLedger(flashId); renderStats(); renderCustomerList(); renderInspector(); recompute();
  }

  function filtered() {
    const q = state.query.trim().toLowerCase();
    return state.invoices.filter((r) => {
      if (state.filter !== 'all' && r.status !== state.filter) return false;
      if (!q) return true;
      return [r.number, r.customer && r.customer.name, r.customer && r.customer.gstin, stateName(r.placeOfSupply)]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
  }

  const ICONS = {
    view: '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="m14 6 4 4"/></svg>',
    del: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>'
  };

  function renderLedger(flashId) {
    const rows = filtered();
    const body = $('#ledgerBody');
    body.innerHTML = rows.map((r, idx) => `
      <tr data-id="${r.id}" class="${r.id === flashId ? 'flash' : ''}" style="animation-delay:${Math.min(idx, 12) * 30}ms">
        <td data-l="number"><span class="inv-no mono">${LL.esc(r.number)}</span></td>
        <td data-l="date">${LL.fmtDate(r.date)}</td>
        <td data-l="customer" class="cust">${LL.esc(r.customer.name)}<small>${r.customer.gstin ? LL.esc(r.customer.gstin) : stateName(r.placeOfSupply)}</small></td>
        <td data-l="type"><span class="type-tag">${r.type}</span> ${r.supplyType === 'intra' ? 'CGST+SGST' : 'IGST'}</td>
        <td data-l="gst" class="num">${money(r.totals.tax)}</td>
        <td data-l="total" class="num">${money(r.totals.total)}</td>
        <td data-l="status"><button type="button" class="status ${r.status}" data-act="status" title="Click to mark ${r.status === 'paid' ? 'unpaid' : 'paid'}">${r.status === 'paid' ? 'Paid' : 'Unpaid'}</button></td>
        <td data-l="actions"><div class="row-actions">
          <button type="button" data-act="view" title="Open" aria-label="Open ${LL.esc(r.number)}">${ICONS.view}</button>
          <button type="button" data-act="edit" title="Edit" aria-label="Edit ${LL.esc(r.number)}">${ICONS.edit}</button>
          <button type="button" data-act="delete" class="del" title="Delete" aria-label="Delete ${LL.esc(r.number)}">${ICONS.del}</button>
        </div></td>
      </tr>`).join('');
    const empty = !rows.length;
    $('#ledgerEmpty').hidden = !empty;
    $('#ledgerTable').hidden = empty;
    if (empty && state.invoices.length) {
      $('#ledgerEmpty h3').textContent = 'Nothing matches';
      $('#ledgerEmpty p').textContent = 'Try another search or status filter.';
    } else {
      $('#ledgerEmpty h3').textContent = 'No invoices yet';
      $('#ledgerEmpty p').textContent = 'Save your first bill above, or add a few sample bills to explore.';
    }
    $('#ledgerMeta').textContent = state.store
      ? `${rows.length} of ${state.invoices.length} invoice${state.invoices.length === 1 ? '' : 's'} · ${state.store.persistent ? 'stored in IndexedDB "ledgerleaf" → "invoices"' : 'held in memory only (IndexedDB unavailable)'}`
      : '';
  }

  function renderStats() {
    const inv = state.invoices;
    const billed = inv.reduce((s, r) => s + r.totals.total, 0);
    const tax = inv.reduce((s, r) => s + r.totals.tax, 0);
    const unpaid = inv.filter((r) => r.status !== 'paid');
    const due = unpaid.reduce((s, r) => s + r.totals.total, 0);
    const set = (id, v) => { const el = $(id); el.dataset.count = v; LL.Motion.countUp(el); };
    set('#statCount', inv.length); set('#statBilled', billed); set('#statTax', tax); set('#statDue', due);
    $('#statDueFoot').textContent = `${unpaid.length} unpaid bill${unpaid.length === 1 ? '' : 's'}`;
    $('#statCountFoot').textContent = state.store && state.store.persistent ? 'saved in IndexedDB' : 'memory only';
    const b2b = inv.filter((r) => r.type === 'B2B').length;
    $('#statTaxFoot').textContent = inv.length ? `${b2b} B2B · ${inv.length - b2b} B2C` : 'CGST + SGST + IGST';
  }

  function knownCustomers() {
    const map = new Map();
    state.invoices.forEach((r) => { if (r.customer && r.customer.name && !map.has(r.customer.name)) map.set(r.customer.name, r.customer); });
    return [...map.values()];
  }
  function renderCustomerList() {
    $('#customerList').innerHTML = knownCustomers().map((c) => `<option value="${LL.esc(c.name)}">${c.gstin || 'B2C'}</option>`).join('');
  }

  function bindLedger() {
    $('#ledgerSearch').addEventListener('input', debounce((e) => { state.query = e.target.value; renderLedger(); }, 120));
    $('#statusFilter').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      state.filter = b.dataset.v; setSeg($('#statusFilter'), state.filter); renderLedger();
    });
    $('#ledgerBody').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-act]'); if (!btn) return;
      const tr = btn.closest('tr'); const id = Number(tr.dataset.id);
      const rec = state.invoices.find((r) => r.id === id);
      if (!rec) return;
      const act = btn.dataset.act;
      if (act === 'view') openInvoiceDialog(rec);
      if (act === 'edit') loadIntoEditor(rec);
      if (act === 'status') {
        try {
          const updated = await state.store.put({ id, status: rec.status === 'paid' ? 'unpaid' : 'paid', paidAt: rec.status === 'paid' ? null : Date.now() });
          log('Status changed', `${updated.number} → ${updated.status}`);
          toast(`${updated.number} marked ${updated.status}`);
          await refreshLedger(id); notifyOtherTabs();
        } catch (err) { toast('Update failed', err.message, { type: 'error' }); refreshLedger(); }
      }
      if (act === 'delete') {
        if (!(await confirmBox(`Delete ${rec.number}?`, `${rec.customer.name} · ${LL.fmt(rec.totals.total)}. You can undo for a few seconds.`))) return;
        tr.classList.add('leaving');
        try {
          await state.store.remove(id);
          log('Invoice deleted', rec.number);
          setTimeout(() => refreshLedger(), 300);
          notifyOtherTabs();
          toast('Invoice deleted', rec.number, {
            timeout: 7000,
            action: { label: 'Undo', fn: async () => {
              try { await state.store.restore(rec); log('Delete undone', rec.number); await refreshLedger(rec.id); notifyOtherTabs(); }
              catch (err) { toast('Could not restore', err.message, { type: 'error' }); }
            } }
          });
        } catch (err) { tr.classList.remove('leaving'); toast('Delete failed', err.message, { type: 'error' }); }
      }
    });
    $('#seedBtn').addEventListener('click', seedSamples);
    $('#exportBtn').addEventListener('click', () => {
      if (!state.invoices.length) { toast('Nothing to export', 'The ledger is empty.', { type: 'warn' }); return; }
      const blob = new Blob([JSON.stringify(state.invoices, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `ledgerleaf-invoices-${LL.todayISO()}.json`;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      log('Ledger exported', state.invoices.length + ' invoices');
    });
  }

  async function loadIntoEditor(rec) {
    if (draftHasContent(state.draft) && !state.draft.editingId &&
      !(await confirmBox('Replace current draft?', 'You have an unsaved bill in this tab. Editing will replace it.', 'Replace'))) return;
    state.draft = {
      number: rec.number, date: rec.date, customerName: rec.customer.name, customerGstin: rec.customer.gstin || '',
      placeOfSupply: rec.placeOfSupply, notes: rec.notes || '', editingId: rec.id, geo: null,
      items: rec.items.map((i) => ({ desc: i.desc, hsn: i.hsn, qty: i.qty, price: i.price, rate: i.rate }))
    };
    fillInvoiceForm(); renderDraftChip(); LL.session.set('draft', state.draft); renderSession();
    log('Editing invoice', rec.number);
    if ($('#invoiceDialog').open) $('#invoiceDialog').close();
    $('#invoice').scrollIntoView({ behavior: document.documentElement.classList.contains('no-motion') ? 'auto' : 'smooth' });
  }

  async function seedSamples() {
    const p = LL.Prefs.profile();
    const sup = p.stateCode || '29';
    const custs = [
      { name: 'Sri Lakshmi Traders', st: '29' }, { name: 'Walk-in customer' }, { name: 'Patil Hardware', st: '27' },
      { name: 'Anand Caterers', st: sup }, { name: 'Meera Iyer' }, { name: 'Kaveri Electricals', st: '33' },
      { name: 'Rahul Verma' }, { name: 'Deccan Mart', st: '36' }
    ];
    const mkGstin = (st, name) => {
      const letters = (name.replace(/[^A-Z]/gi, '').toUpperCase() + 'XYZAB').slice(0, 5);
      const body = st + letters + String(1000 + (name.length * 373) % 9000).slice(0, 4) + 'K1Z';
      return body + LL.gstinCheckChar(body);
    };
    const existing = new Set(state.invoices.map((r) => r.number));
    let n = 1, added = 0;
    try {
      for (let k = 0; k < 12; k++) {
        while (existing.has(`SMP/${LL.financialYear()}/${String(n).padStart(4, '0')}`)) n++;
        const number = `SMP/${LL.financialYear()}/${String(n).padStart(4, '0')}`; existing.add(number);
        const c = custs[k % custs.length];
        const gstin = c.st ? mkGstin(c.st, c.name) : '';
        const pos = c.st || sup;
        const items = [];
        const count = 1 + (k * 7 % 4);
        for (let j = 0; j < count; j++) {
          const it = CATALOGUE[(k * 5 + j * 3) % CATALOGUE.length];
          items.push({ desc: it.desc, hsn: it.hsn, qty: 1 + ((k + j) * 3 % 9), price: it.price, rate: it.rate });
        }
        const d = new Date(); d.setDate(d.getDate() - k * 9 - 1);
        const totals = LL.computeInvoice(items, pos === sup); delete totals.lines;
        await state.store.add({
          number, date: d.toISOString().slice(0, 10),
          customer: { name: c.name, gstin, stateCode: pos },
          supplier: { name: p.businessName || 'Sample Store', gstin: p.gstin, stateCode: sup, address: p.address, phone: p.phone },
          supplierState: sup, placeOfSupply: pos, supplyType: pos === sup ? 'intra' : 'inter', type: gstin ? 'B2B' : 'B2C',
          items, totals, notes: 'Sample bill', status: k % 3 === 0 ? 'unpaid' : 'paid', geo: null
        });
        added++;
      }
      log('Sample bills added', added + ' invoices');
      toast(`${added} sample bills added`, p.stateCode ? '' : 'Your state is not set, so Karnataka was assumed.');
    } catch (err) {
      toast('Could not add samples', err.message, { type: 'error' });
    }
    await refreshLedger(); notifyOtherTabs();
  }

  // ------------------------------------------------------------------ Invoice dialog
  function openInvoiceDialog(r, isPreview) {
    const intra = r.supplyType === 'intra';
    const s = r.supplier || {};
    const t = r.totals;
    const lineRows = r.items.map((i, idx) => {
      const taxable = Math.round(i.qty * LL.toPaise(i.price));
      return `<tr><td>${idx + 1}</td><td>${LL.esc(i.desc)}</td><td class="mono">${LL.esc(i.hsn || '–')}</td><td class="num">${i.qty}</td><td class="num">${LL.fmt(LL.toPaise(i.price))}</td><td class="num">${i.rate}%</td><td class="num">${LL.fmt(taxable)}</td></tr>`;
    }).join('');
    const geo = r.geo ? `Billed near ${r.geo.lat.toFixed(4)}°, ${r.geo.lon.toFixed(4)}° (${stateName(r.geo.stateCode)}, ±${r.geo.accuracy} m)` : 'No location tag';
    $('#dlgTitle').textContent = isPreview ? 'Preview · ' + r.number : r.number;
    $('#dlgBody').innerHTML = `
      <article class="inv-doc">
        <div class="inv-top">
          <div><h2>${LL.esc(s.name || 'Your business')}</h2>
            <p class="muted">${LL.esc(s.address || '')}${s.phone ? ' · ' + LL.esc(s.phone) : ''}</p>
            <p>${s.gstin ? 'GSTIN <b class="mono">' + LL.esc(s.gstin) + '</b>' : 'Unregistered supplier'} · ${stateName(r.supplierState)} (${r.supplierState || '–'})</p></div>
          <div class="inv-title"><b>Tax Invoice</b><span class="mono">${LL.esc(r.number)}</span><br>${LL.fmtDate(r.date)}
            ${r.status && r.status !== 'draft' ? `<div style="margin-top:10px"><span class="stamp ${r.status}">${r.status}</span></div>` : ''}</div>
        </div>
        <div class="inv-parties">
          <div><h4>Bill to</h4><p><b>${LL.esc(r.customer.name)}</b></p><p>${r.customer.gstin ? 'GSTIN <span class="mono">' + LL.esc(r.customer.gstin) + '</span>' : 'Unregistered (B2C)'}</p></div>
          <div><h4>Place of supply</h4><p><b>${stateName(r.placeOfSupply)} (${r.placeOfSupply})</b></p><p>${intra ? 'Intra-state supply · CGST + SGST' : 'Inter-state supply · IGST'}</p></div>
        </div>
        <div style="overflow-x:auto"><table class="inv-table">
          <thead><tr><th>#</th><th>Item</th><th>HSN/SAC</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">GST</th><th class="num">Taxable</th></tr></thead>
          <tbody>${lineRows || '<tr><td colspan="7" class="muted">No items yet</td></tr>'}</tbody>
        </table></div>
        <div class="inv-sum">
          <div><span>Taxable value</span><b>${LL.fmt(t.taxable)}</b></div>
          ${intra ? `<div><span>CGST</span><b>${LL.fmt(t.cgst)}</b></div><div><span>SGST</span><b>${LL.fmt(t.sgst)}</b></div>` : `<div><span>IGST</span><b>${LL.fmt(t.igst)}</b></div>`}
          <div><span>Round off</span><b>${LL.fmt(t.roundOff)}</b></div>
          <div class="big"><span>Total</span><span>${LL.fmt(t.total)}</span></div>
        </div>
        <p class="words">${LL.amountInWords(t.total)}</p>
        <div class="inv-foot"><span>${LL.esc(r.notes || '')}</span><span>${geo}</span></div>
      </article>`;
    $('#dlgEdit').hidden = !!isPreview;
    $('#dlgEdit').onclick = () => loadIntoEditor(r);
    const dlg = $('#invoiceDialog');
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    if (!isPreview) {
      const viewed = LL.session.get('viewed', []);
      if (!viewed.includes(r.number)) { viewed.push(r.number); LL.session.set('viewed', viewed); }
      log('Invoice opened', r.number); renderSession(); renderInspector();
    }
  }
  function bindDialog() {
    const dlg = $('#invoiceDialog');
    $('#dlgClose').addEventListener('click', () => dlg.close());
    $('#dlgPrint').addEventListener('click', () => window.print());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  }

  // ------------------------------------------------------------------ Web Worker (GSTR-1 lab)
  let workerFallbackUsed = false;
  function createWorker() {
    try {
      if (!workerFallbackUsed && location.protocol !== 'file:') return { w: new Worker('js/gst-worker.js'), kind: 'file' };
    } catch (err) { console.warn('Worker file blocked, using Blob worker', err); }
    // file:// pages (or a blocked script URL): build the same code into a Blob worker
    const src = gstAnalyse.toString() + '\n' + gstWorkerMain.toString() + '\ngstWorkerMain(self);';
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { w, kind: 'blob' };
  }

  function setRunning(on, label) {
    state.running = on;
    $('#runWorker').disabled = on; $('#runMain').disabled = on;
    $('#cancelWorker').disabled = !on;
    $('.progress').classList.toggle('running', on);
    const chip = $('#workerChip');
    chip.textContent = label; chip.className = 'chip ' + (on ? 'warn' : 'ok');
  }

  function analysisOptions() {
    const p = LL.Prefs.profile();
    return {
      type: 'analyse', size: state.size, seed: 20251122,
      supplierState: p.stateCode || '29', supplierGstin: p.gstin || '', fy: LL.financialYear(),
      ledger: state.invoices.map((r) => ({ number: r.number, date: r.date, customer: r.customer, placeOfSupply: r.placeOfSupply, supplierState: r.supplierState, items: r.items }))
    };
  }

  function runInWorker() {
    if (!('Worker' in window)) { toast('Web Workers not supported', 'Use the main-thread button instead (the page will freeze).', { type: 'error' }); return; }
    let handle;
    try { handle = createWorker(); }
    catch (err) { toast('Could not start the worker', err.message, { type: 'error' }); return; }
    const w = handle.w;
    state.worker = w;
    const opts = analysisOptions();
    resetFrameStats();
    setRunning(true, 'Worker running');
    $('#progressBar').style.width = '0%';
    $('#progressText').textContent = `Starting ${handle.kind === 'blob' ? 'Blob' : ''} worker…`;
    log('Worker analysis started', `${opts.size.toLocaleString('en-IN')} bills + ${opts.ledger.length} from ledger`);
    let gotMessage = false;

    w.onmessage = (e) => {
      gotMessage = true;
      const m = e.data;
      if (m.type === 'progress') {
        const pr = m.progress;
        const pct = (pr.done / pr.total) * 100;
        $('#progressBar').style.width = pct.toFixed(1) + '%';
        $('#progressText').textContent = `${pr.done.toLocaleString('en-IN')} / ${pr.total.toLocaleString('en-IN')} bills · ${pr.lines.toLocaleString('en-IN')} line items · ${(pr.elapsed / 1000).toFixed(1)} s`;
      } else if (m.type === 'done') {
        finishRun(m.result, 'worker');
        w.terminate(); state.worker = null;
      } else if (m.type === 'error') {
        failRun(m.message);
        w.terminate(); state.worker = null;
      }
    };
    w.onerror = (e) => {
      e.preventDefault && e.preventDefault();
      w.terminate(); state.worker = null;
      if (!gotMessage && handle.kind === 'file' && !workerFallbackUsed) {
        // e.g. the script was blocked or 404 – try again with the Blob version
        workerFallbackUsed = true;
        setRunning(false, 'Retrying');
        runInWorker();
        return;
      }
      failRun(e.message || 'The worker crashed.');
    };
    w.postMessage(opts);
  }

  function runOnMainThread() {
    const opts = analysisOptions();
    resetFrameStats();
    setRunning(true, 'Main thread busy');
    $('#progressBar').style.width = '0%';
    $('#progressText').textContent = 'Running on the main thread. The page will freeze until it finishes…';
    log('Main-thread analysis started', `${opts.size.toLocaleString('en-IN')} bills`);
    // two frames so the message actually paints before we block
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const t0 = performance.now();
      try {
        const res = gstAnalyse(opts, null);
        const blocked = Math.round(performance.now() - t0);
        $('#progressBar').style.width = '100%';
        finishRun(res, 'main', blocked);
      } catch (err) { failRun(err.message); }
    }));
  }

  function finishRun(res, mode, blockedMs) {
    setRunning(false, mode === 'worker' ? 'Worker finished' : 'Main thread finished');
    $('#progressBar').style.width = '100%';
    const secs = (res.elapsedMs / 1000).toFixed(2);
    $('#progressText').textContent = mode === 'worker'
      ? `Done in ${secs} s in the background. ${res.totals.lines.toLocaleString('en-IN')} line items, and the page kept running.`
      : `Done in ${secs} s, but the page was frozen for ${blockedMs} ms. Compare the longest frame with a worker run.`;
    const summary = { at: Date.now(), mode, size: res.size, invoices: res.totals.invoices, lines: res.totals.lines, tax: res.tax, elapsedMs: res.elapsedMs, ledgerCount: res.ledgerCount };
    LL.session.set('report', Object.assign({ mode, at: Date.now() }, res));
    LL.local.set('lastReport', summary);
    renderReport(res, mode);
    renderLastReport();
    renderInspector();
    log(mode === 'worker' ? 'Worker analysis done' : 'Main-thread analysis done', `${secs} s · ${res.totals.lines.toLocaleString('en-IN')} lines`);
    toast('GSTR-1 summary ready', `${res.totals.invoices.toLocaleString('en-IN')} bills in ${secs} s (${mode === 'worker' ? 'Web Worker' : 'main thread'})`);
  }

  function failRun(message) {
    setRunning(false, 'Worker error');
    $('#workerChip').className = 'chip bad';
    $('#progressText').textContent = 'Analysis failed: ' + message;
    log('Analysis failed', message);
    toast('Analysis failed', message, { type: 'error' });
  }

  function renderReport(res, mode, restored) {
    $('#report').hidden = false;
    const t = res.totals;
    $('#reportMeta').textContent = `${mode === 'worker' ? 'Web Worker' : 'Main thread'} · ${(res.elapsedMs / 1000).toFixed(2)} s` + (restored ? ' · restored from this tab' : '');
    const kpi = (label, value, warn) => `<div class="kpi ${warn ? 'warn' : ''}"><span>${label}</span><strong>${value}</strong></div>`;
    $('#reportKpis').innerHTML = [
      kpi('Bills analysed', t.invoices.toLocaleString('en-IN')),
      kpi('Line items', t.lines.toLocaleString('en-IN')),
      kpi('Taxable value', LL.fmtCompact(t.taxable)),
      kpi('Total GST', LL.fmtCompact(res.tax)),
      kpi('CGST / SGST', LL.fmtCompact(t.cgst) + ' / ' + LL.fmtCompact(t.sgst)),
      kpi('IGST', LL.fmtCompact(t.igst)),
      kpi('B2B · B2C', res.b2b.toLocaleString('en-IN') + ' · ' + res.b2c.toLocaleString('en-IN')),
      kpi('Invalid GSTINs', res.badGstin.toLocaleString('en-IN'), res.badGstin > 0),
      kpi('Duplicate numbers', res.duplicates.toLocaleString('en-IN'), res.duplicates > 0),
      kpi('From your ledger', res.ledgerCount.toLocaleString('en-IN')),
      kpi('IRNs hashed (SHA-256)', t.invoices.toLocaleString('en-IN')),
      kpi('Batch fingerprint', `<span class="mono" style="font-size:.85em">${res.fingerprint || '–'}</span>`)
    ].join('') + (res.irnSample ? `<p class="irn mono">First IRN: ${LL.esc(res.irnSample)}</p>` : '');
    $$('.kpi', $('#reportKpis')).forEach((k, i) => { k.style.animationDelay = i * 50 + 'ms'; });

    const max = Math.max(1, ...res.byMonth.map((m) => m.taxable));
    $('#monthBars').innerHTML = res.byMonth.map((m, i) => {
      const [y, mo] = m.ym.split('-');
      const label = new Date(+y, +mo - 1, 1).toLocaleDateString('en-IN', { month: 'short' });
      return `<div class="bar" title="${label} ${y}: ${LL.fmtCompact(m.taxable)} taxable, ${LL.fmtCompact(m.tax)} GST"><i style="height:${Math.max(2, (m.taxable / max) * 100)}%;animation-delay:${i * 40}ms"></i><span>${label}</span></div>`;
    }).join('');

    const totalTax = Math.max(1, res.tax);
    $('#rateTable').innerHTML = '<tr><th>Rate</th><th class="num">Taxable</th><th class="num">Tax</th></tr>' + res.byRate.map((r) =>
      `<tr><td class="share">${r.rate}%<b style="width:${(r.tax / totalTax) * 100}%"></b></td><td class="num">${LL.fmtCompact(r.taxable)}</td><td class="num">${LL.fmtCompact(r.tax)}</td></tr>`).join('');
    $('#hsnTable').innerHTML = '<tr><th>HSN</th><th>Description</th><th class="num">Taxable</th></tr>' + res.topHsn.map((h) =>
      `<tr><td class="mono">${LL.esc(h.hsn)}</td><td>${LL.esc(h.desc)}</td><td class="num">${LL.fmtCompact(h.taxable)}</td></tr>`).join('');
    $('#stateTable').innerHTML = '<tr><th>State</th><th class="num">Bills</th><th class="num">Taxable</th></tr>' + res.byState.map((s) =>
      `<tr><td>${stateName(s.code)}</td><td class="num">${s.invoices.toLocaleString('en-IN')}</td><td class="num">${LL.fmtCompact(s.taxable)}</td></tr>`).join('');
  }

  function renderLastReport() {
    const r = LL.local.get('lastReport', null);
    $('#lastReport').textContent = r
      ? `Last analysis on this browser: ${LL.fmtDateTime(r.at)} · ${r.invoices.toLocaleString('en-IN')} bills in ${(r.elapsedMs / 1000).toFixed(2)} s (${r.mode === 'worker' ? 'Web Worker' : 'main thread'}). Summary kept in Local Storage.`
      : 'No analysis has been run on this browser yet.';
  }

  function bindWorker() {
    $('#sizeSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b || state.running) return;
      state.size = Number(b.dataset.v); setSeg($('#sizeSeg'), state.size);
      LL.session.set('labSize', state.size);
    });
    $('#runWorker').addEventListener('click', runInWorker);
    $('#runMain').addEventListener('click', runOnMainThread);
    $('#cancelWorker').addEventListener('click', () => {
      if (state.worker) { state.worker.terminate(); state.worker = null; }
      setRunning(false, 'Cancelled');
      $('#workerChip').className = 'chip';
      $('#progressText').textContent = 'Cancelled. The worker was terminated.';
      log('Worker cancelled');
    });
    let clicks = 0;
    $('#clickTest').addEventListener('click', () => { clicks++; $('#clickCount').textContent = clicks; });
  }

  // FPS meter – proves the main thread is (or isn't) free
  const frame = { last: performance.now(), frames: 0, windowStart: performance.now(), longest: 0, history: [] };
  function resetFrameStats() { frame.longest = 0; $('#longestFrame').textContent = 'Longest frame: measuring…'; }
  function fpsLoop(now) {
    const delta = now - frame.last;
    frame.last = now;
    frame.frames++;
    if (delta > frame.longest && document.visibilityState === 'visible') frame.longest = delta;
    if (now - frame.windowStart >= 500) {
      const fps = Math.min(60, Math.round((frame.frames * 1000) / (now - frame.windowStart)));
      frame.frames = 0; frame.windowStart = now;
      const el = $('#fpsValue'); el.textContent = fps; el.classList.toggle('low', fps < 30);
      frame.history.push(fps); if (frame.history.length > 40) frame.history.shift();
      $('#fpsGraph').innerHTML = frame.history.map((f) => `<i class="${f < 30 ? 'low' : ''}" style="height:${Math.max(4, (f / 60) * 100)}%"></i>`).join('');
      $('#longestFrame').textContent = `Longest frame since last run: ${Math.round(frame.longest)} ms ${frame.longest > 200 ? '(page froze)' : frame.longest > 50 ? '(a small hitch)' : '(smooth)'}`;
    }
    requestAnimationFrame(fpsLoop);
  }

  // ------------------------------------------------------------------ Session panel + inspector
  function renderSession() {
    const tab = LL.session.get('tab', state.tab) || state.tab;
    $('#tabId').textContent = tab.id;
    $('#tabStarted').textContent = LL.fmtDateTime(tab.startedAt);
    $('#tabReloads').textContent = tab.reloads || 0;
    $('#tabFresh').textContent = state.tab.fresh ? 'new tab' : 'restored after reload';
    $('#tabFresh').className = 'chip ' + (state.tab.fresh ? 'ok' : 'warn');
    $('#tabDraft').textContent = state.draft ? state.draft.items.filter((i) => i.desc || Number(i.price)).length : 0;
    $('#tabViewed').textContent = LL.session.get('viewed', []).length;
    const sec = LL.session.get('lastSection', null);
    $('#tabSection').textContent = sec ? '#' + sec : '–';
    const acts = LL.Tab.activity();
    $('#activityList').innerHTML = acts.length
      ? acts.map((a) => `<li><time>${new Date(a.t).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time><div><b>${LL.esc(a.action)}</b>${a.detail ? `<span class="muted">${LL.esc(a.detail)}</span>` : ''}</div></li>`).join('')
      : '<li><time>–</time><div class="muted">Nothing yet in this tab.</div></li>';
  }

  let prevKeys = '';
  async function renderInspector() {
    const count = state.store ? await state.store.count() : 0;
    const lk = LL.local.keys().sort(), sk = LL.session.keys().sort();
    const kb = (n) => (n / 1024).toFixed(1) + ' KB';
    const sig = lk.join() + '|' + sk.join();
    const fresh = new Set(sig !== prevKeys ? [...lk, ...sk].filter((k) => !prevKeys.includes(k)) : []);
    prevKeys = sig;
    const list = (keys) => keys.length ? keys.map((k) => `<li class="${fresh.has(k) ? 'bump' : ''}">${k}</li>`).join('') : '<li>empty</li>';
    $('#inspector').innerHTML = `
      <div><h5><span>localStorage · shared</span><span>${kb(LL.local.bytesUsed())}</span></h5><ul>${list(lk)}</ul></div>
      <div><h5><span>sessionStorage · this tab</span><span>${kb(LL.session.bytesUsed())}</span></h5><ul>${list(sk)}</ul></div>
      <div><h5><span>IndexedDB · shared</span><span>${state.store && state.store.persistent ? 'ledgerleaf v1' : 'unavailable'}</span></h5><ul><li>invoices: ${count} record${count === 1 ? '' : 's'}</li></ul></div>`;
  }

  // Cross-tab sync: storage event (Local Storage) + BroadcastChannel (IndexedDB changes)
  function bindCrossTab() {
    window.addEventListener('storage', (e) => {
      if (!e.key || !e.key.startsWith('ll.')) return;
      if (e.key === 'll.profile') {
        fillProfileForm(); recompute(); renderWelcome();
        toast('Profile changed in another tab', 'This tab has picked up the new details.');
        log('Profile synced from another tab');
      }
      if (e.key === 'll.prefs') { applyPrefs(); log('Preferences synced from another tab'); }
      if (e.key === 'll.lastReport') renderLastReport();
      renderInspector();
    });
    if ('BroadcastChannel' in window) {
      state.channel = new BroadcastChannel('ledgerleaf');
      state.channel.onmessage = (e) => {
        if (e.data === 'ledger-changed') { refreshLedger(); log('Ledger synced from another tab'); }
      };
    }
  }
  function notifyOtherTabs() { try { state.channel && state.channel.postMessage('ledger-changed'); } catch (_) { /* ignore */ } }

  // ------------------------------------------------------------------ misc UI
  function bindNav() {
    const burger = $('#burger');
    burger.addEventListener('click', () => {
      const open = document.body.classList.toggle('nav-open');
      burger.setAttribute('aria-expanded', String(open));
    });
    $$('.nav a').forEach((a) => a.addEventListener('click', () => { document.body.classList.remove('nav-open'); burger.setAttribute('aria-expanded', 'false'); }));
    window.addEventListener('ll:section', debounce((e) => { LL.session.set('lastSection', e.detail); renderSession(); }, 400));
    const base = location.href.split('#')[0];
    $('#newTabLink').href = base + '#session';
    $('#newTabLink').addEventListener('click', () => log('Opened a second tab'));
  }

  function bindErrors() {
    window.addEventListener('ll:storage-error', (e) => {
      const d = e.detail;
      toast(d.quota ? 'Storage full' : 'Storage problem', d.message, { type: 'error', timeout: 8000 });
      if (d.quota) banner('Browser storage is full. Some changes are only kept until you close this page.');
    });
    window.addEventListener('ll:db-closed', () => banner('The database was upgraded in another tab. <b>Reload this page</b> to keep saving invoices.', false));
    window.addEventListener('unhandledrejection', (e) => { console.error(e.reason); toast('Something went wrong', String(e.reason && e.reason.message || e.reason), { type: 'error' }); });
  }

  // ------------------------------------------------------------------ boot
  async function boot() {
    // static selects
    stateOptions($('#stateSelect'), 'Select state…');
    stateOptions($('#posSelect'), 'Select place of supply…');
    $('#defaultRateSelect').innerHTML = LL.GST_RATES.map((r) => `<option value="${r}">${r}%</option>`).join('');

    // Session Storage: who is this tab?
    state.tab = LL.Tab.init();
    log(state.tab.fresh ? 'Tab opened' : 'Page reloaded', state.tab.id);

    // Local Storage: preferences, profile, visit history
    applyPrefs(); bindPrefs();
    fillProfileForm(); bindProfile(); bindGeo();
    renderWelcome();
    LL.local.set('lastVisit', Date.now());
    LL.local.set('visits', (LL.local.get('visits', 0) || 0) + 1);

    if (!LL.local.available) banner('Local Storage is blocked (private mode or site data disabled). Your profile will be forgotten when you close this page.');
    if (!LL.session.available) toast('Session Storage unavailable', 'Your draft will not survive a refresh.', { type: 'warn' });

    // Session Storage: restore draft for this tab
    const saved = LL.session.get('draft', null);
    state.draft = saved && Array.isArray(saved.items) ? Object.assign(newDraft(), saved) : newDraft();
    bindInvoice(); fillInvoiceForm(); renderDraftChip(!!saved && draftHasContent(saved));
    if (saved && draftHasContent(saved)) toast('Draft restored', 'Your unsaved bill from this tab is back.', { timeout: 3500 });

    state.size = LL.session.get('labSize', 500000);
    setSeg($('#sizeSeg'), state.size);

    bindLedger(); bindDialog(); bindWorker(); bindCrossTab(); bindNav(); bindErrors();
    renderSession();
    requestAnimationFrame(fpsLoop);

    LL.Motion.init();

    // IndexedDB: open and load the ledger automatically
    state.store = await LL.openInvoiceStore();
    if (!state.store.persistent) {
      banner(`IndexedDB is unavailable (${LL.esc(state.store.failure && state.store.failure.message)}). Invoices are kept in memory and will be lost when you close the tab.`);
      toast('Ledger is in memory only', 'IndexedDB could not be opened.', { type: 'error' });
    }
    await refreshLedger();

    // Previously computed report for this tab (Session) and last summary (Local)
    const rep = LL.session.get('report', null);
    if (rep && rep.totals) renderReport(rep, rep.mode, true);
    renderLastReport();
    renderInspector();
    updatePermChip();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
