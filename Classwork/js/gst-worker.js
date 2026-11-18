/* Ledgerleaf – GSTR-1 bulk analyser (Web Worker).

   This one file is used two ways:
   1. As a real worker: new Worker('js/gst-worker.js') – the bottom line wires up onmessage.
   2. Included with <script> on the page, so the app can (a) build a Blob worker from the
      same source when the browser blocks file:// workers, and (b) run gstAnalyse() on the
      main thread for the "see the difference" comparison.

   Everything gstAnalyse needs lives inside it, so its source can be serialised on its own. */

function gstAnalyse(opts, onProgress) {
  'use strict';
  var t0 = Date.now();
  var size = Math.max(0, opts.size | 0);
  var ledger = opts.ledger || [];
  var supplierState = opts.supplierState || '29';

  // ---- deterministic RNG so the same seed gives the same report ----
  var seed = (opts.seed >>> 0) || 20251122;
  function rnd() {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function pick(arr) { return arr[(rnd() * arr.length) | 0]; }

  var CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  var RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
  function checkChar(s) {
    var sum = 0;
    for (var i = 0; i < 14; i++) {
      var p = CH.indexOf(s.charAt(i)) * (i % 2 === 0 ? 1 : 2);
      sum += Math.floor(p / 36) + (p % 36);
    }
    return CH.charAt((36 - (sum % 36)) % 36);
  }
  function gstinValid(g) { return !!g && g.length === 15 && RE.test(g) && checkChar(g) === g.charAt(14); }

  // ---- SHA-256 (pure JS) for e-invoice IRN: hash of supplier GSTIN + FY + doc type + number ----
  var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  var Wd = new Int32Array(64), Hh = new Int32Array(8);
  function sha256(str) { // ASCII input; result left in Hh
    var len = str.length, blocks = (len + 9 + 63) >> 6, buf = new Uint8Array(blocks * 64), i, t;
    for (i = 0; i < len; i++) buf[i] = str.charCodeAt(i) & 255;
    buf[len] = 0x80;
    var bits = len * 8, end = blocks * 64;
    buf[end - 1] = bits & 255; buf[end - 2] = (bits >>> 8) & 255; buf[end - 3] = (bits >>> 16) & 255; buf[end - 4] = (bits >>> 24) & 255;
    var h0 = 0x6a09e667, h1 = 0xbb67ae85 | 0, h2 = 0x3c6ef372, h3 = 0xa54ff53a | 0, h4 = 0x510e527f, h5 = 0x9b05688c | 0, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    for (var b = 0; b < blocks; b++) {
      var o = b * 64;
      for (t = 0; t < 16; t++) Wd[t] = (buf[o + 4 * t] << 24) | (buf[o + 4 * t + 1] << 16) | (buf[o + 4 * t + 2] << 8) | buf[o + 4 * t + 3];
      for (t = 16; t < 64; t++) {
        var x = Wd[t - 15], y = Wd[t - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        Wd[t] = (Wd[t - 16] + s0 + Wd[t - 7] + s1) | 0;
      }
      var a = h0, bb = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (t = 0; t < 64; t++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[t] + Wd[t]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var mj = (a & bb) ^ (a & c) ^ (bb & c);
        var t2 = (S0 + mj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + bb) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
    }
    Hh[0] = h0; Hh[1] = h1; Hh[2] = h2; Hh[3] = h3; Hh[4] = h4; Hh[5] = h5; Hh[6] = h6; Hh[7] = h7;
    return Hh;
  }
  function hex(arr) { var s = ''; for (var i = 0; i < 8; i++) s += ('00000000' + (arr[i] >>> 0).toString(16)).slice(-8); return s; }
  var supplierGstin = opts.supplierGstin || (supplierState + 'AAAAA0000A1Z5');
  var fyTag = opts.fy || '2025-26';
  var fingerprint = new Int32Array(8), firstIrn = '';

  var STATE_CODES = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '18', '19', '20', '21', '22', '23',
    '24', '27', '29', '29', '29', '29', '30', '32', '33', '33', '36', '37'];

  // A small-shop style catalogue: [hsn, description, priceRupees, gstRate]
  var CATALOGUE = [
    ['1006', 'Rice (packaged)', 62, 5], ['1101', 'Wheat flour (atta)', 48, 5], ['0713', 'Pulses / dal', 128, 5],
    ['1507', 'Edible oil', 165, 5], ['0902', 'Tea', 420, 5], ['1701', 'Sugar', 46, 5], ['0401', 'Fresh milk', 56, 0],
    ['0405', 'Ghee', 610, 5], ['1905', 'Biscuits', 30, 5], ['2106', 'Namkeen', 55, 5], ['3401', 'Soap', 42, 5],
    ['3305', 'Shampoo', 180, 18], ['3306', 'Toothpaste', 95, 18], ['3402', 'Detergent', 210, 18],
    ['8516', 'Electric kettle', 1450, 18], ['8509', 'Mixer grinder', 3200, 18], ['8539', 'LED bulb', 120, 18],
    ['8544', 'Copper wire (roll)', 2400, 18], ['6109', 'Cotton T-shirt', 450, 5], ['6403', 'Leather footwear', 2100, 18],
    ['4820', 'Notebooks', 60, 0], ['9608', 'Ball pens (box)', 100, 18], ['7113', 'Gold jewellery (per g)', 7400, 3],
    ['2202', 'Aerated drinks', 40, 40], ['2402', 'Cigarettes', 350, 40], ['8703', 'Two-wheeler accessory', 5200, 18],
    ['9983', 'Repair service', 800, 18], ['9963', 'Catering service', 2500, 5]
  ];

  // Customers: 60% registered businesses (B2B) – a few have a mistyped GSTIN.
  var customers = [];
  for (var c = 0; c < 800; c++) {
    var st = pick(STATE_CODES), g = '';
    if (rnd() < 0.6) {
      var body = st;
      for (var k = 0; k < 5; k++) body += CH.charAt(10 + ((rnd() * 26) | 0));
      for (k = 0; k < 4; k++) body += String((rnd() * 10) | 0);
      body += CH.charAt(10 + ((rnd() * 26) | 0)) + '1Z';
      g = body + checkChar(body);
      if (rnd() < 0.07) g = g.slice(0, 14) + (g.charAt(14) === 'A' ? 'B' : 'A'); // typo
    }
    customers.push({ gstin: g, state: st });
  }

  var totals = { invoices: 0, lines: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
  var byRate = {}, byHsn = {}, byState = {}, byMonth = {};
  var b2b = 0, b2c = 0, badGstin = 0, duplicates = 0, ledgerCount = 0;
  var seen = new Set();

  var now = new Date();
  var months = [];
  for (var m = 11; m >= 0; m--) {
    var d = new Date(now.getFullYear(), now.getMonth() - m, 1);
    months.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'));
  }
  months.forEach(function (ym) { byMonth[ym] = { ym: ym, taxable: 0, tax: 0, count: 0 }; });

  function addInvoice(number, date, gstin, pos, items, fromLedger) {
    if (seen.has(number)) duplicates++; else seen.add(number);
    totals.invoices++;
    // IRN = SHA-256(supplier GSTIN + FY + doc type + doc number), folded into a batch fingerprint
    var irn = sha256(supplierGstin + fyTag + 'INV' + number);
    for (var z = 0; z < 8; z++) fingerprint[z] ^= irn[z];
    if (!firstIrn) firstIrn = number.replace(/^L:/, '') + ' → ' + hex(irn);
    if (gstin) { b2b++; if (!gstinValid(gstin)) badGstin++; } else b2c++;
    var intra = pos === (fromLedger && fromLedger.supplierState ? fromLedger.supplierState : supplierState);
    var ym = date.slice(0, 7);
    var mon = byMonth[ym];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var taxable = Math.round((+it.qty || 0) * Math.round((+it.price || 0) * 100));
      var rate = +it.rate || 0;
      var tax = Math.round(taxable * rate / 100);
      totals.lines++;
      totals.taxable += taxable;
      if (intra) { var half = Math.floor(tax / 2); totals.cgst += half; totals.sgst += tax - half; }
      else totals.igst += tax;

      var r = byRate[rate] || (byRate[rate] = { rate: rate, taxable: 0, tax: 0, lines: 0 });
      r.taxable += taxable; r.tax += tax; r.lines++;

      var hk = it.hsn || '----';
      var h = byHsn[hk] || (byHsn[hk] = { hsn: hk, desc: it.desc || '', qty: 0, taxable: 0, tax: 0 });
      h.qty += +it.qty || 0; h.taxable += taxable; h.tax += tax;

      var s = byState[pos] || (byState[pos] = { code: pos, taxable: 0, tax: 0, invoices: 0 });
      s.taxable += taxable; s.tax += tax;

      if (mon) { mon.taxable += taxable; mon.tax += tax; }
    }
    if (byState[pos]) byState[pos].invoices++;
    if (mon) mon.count++;
  }

  // 1) The user's real invoices from IndexedDB
  for (var li = 0; li < ledger.length; li++) {
    var L = ledger[li];
    var cust = L.customer || {};
    addInvoice('L:' + L.number, L.date || months[11] + '-01', cust.gstin || '', L.placeOfSupply || supplierState, L.items || [], L);
    ledgerCount++;
  }

  // 2) Synthetic history, processed in chunks so progress can be reported
  var chunk = Math.max(500, Math.floor(size / 50));
  var lastReport = 0;
  for (var n = 0; n < size; n++) {
    var cu = customers[(rnd() * customers.length) | 0];
    var ym2 = months[(rnd() * 12) | 0];
    var day = String(1 + ((rnd() * 28) | 0)).padStart(2, '0');
    var count = 1 + ((rnd() * 7) | 0);
    var items = new Array(count);
    for (var q = 0; q < count; q++) {
      var p = pick(CATALOGUE);
      items[q] = { hsn: p[0], desc: p[1], price: p[2] * (0.9 + rnd() * 0.2), qty: 1 + ((rnd() * 12) | 0), rate: p[3] };
    }
    var num = 'SYN/' + (rnd() < 0.001 && n > 10 ? n - 5 : n);
    addInvoice(num, ym2 + '-' + day, cu.gstin, cu.state, items, null);

    if (onProgress && (n - lastReport >= chunk || n === size - 1)) {
      lastReport = n;
      onProgress({ done: n + 1, total: size, lines: totals.lines, elapsed: Date.now() - t0 });
    }
  }

  function sortDesc(obj, key, limit) {
    var arr = Object.keys(obj).map(function (k) { return obj[k]; });
    arr.sort(function (a, b) { return b[key] - a[key]; });
    return limit ? arr.slice(0, limit) : arr;
  }

  return {
    totals: totals,
    tax: totals.cgst + totals.sgst + totals.igst,
    byRate: sortDesc(byRate, 'rate'),
    topHsn: sortDesc(byHsn, 'taxable', 8),
    byState: sortDesc(byState, 'taxable', 8),
    byMonth: months.map(function (ym) { return byMonth[ym]; }),
    b2b: b2b, b2c: b2c, badGstin: badGstin, duplicates: duplicates,
    ledgerCount: ledgerCount, size: size,
    irnSample: firstIrn, fingerprint: hex(fingerprint).slice(0, 16),
    elapsedMs: Date.now() - t0
  };
}

function gstWorkerMain(scope) {
  scope.onmessage = function (e) {
    var msg = e.data || {};
    if (msg.type !== 'analyse') return;
    try {
      var result = gstAnalyse(msg, function (p) { scope.postMessage({ type: 'progress', progress: p }); });
      scope.postMessage({ type: 'done', result: result });
    } catch (err) {
      scope.postMessage({ type: 'error', message: (err && err.message) || String(err) });
    }
  };
}

// Running inside a dedicated worker (no window object)? Start listening.
if (typeof window === 'undefined' && typeof self !== 'undefined' && typeof importScripts === 'function') {
  gstWorkerMain(self);
}
