/* Ledgerleaf – shared helpers (money, GSTIN, states, formatting).
   Loaded as a classic script so the app also runs from file://. */
(function (global) {
  'use strict';

  // GST state codes (first two digits of a GSTIN).
  const STATES = {
    '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh',
    '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
    '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
    '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
    '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
    '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
    '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
    '35': 'Andaman & Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh'
  };

  // GST slabs after the Sept 2025 rationalisation (3% kept for gold/jewellery).
  const GST_RATES = [0, 3, 5, 18, 40];

  const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

  function gstinCheckChar(first14) {
    let sum = 0;
    for (let i = 0; i < 14; i++) {
      const v = GSTIN_CHARS.indexOf(first14[i]);
      const p = v * (i % 2 === 0 ? 1 : 2);
      sum += Math.floor(p / 36) + (p % 36);
    }
    return GSTIN_CHARS[(36 - (sum % 36)) % 36];
  }

  /** Returns { ok, reason, stateCode } */
  function validateGstin(raw) {
    const g = String(raw || '').trim().toUpperCase();
    if (!g) return { ok: false, empty: true, reason: 'Empty' };
    if (g.length !== 15) return { ok: false, reason: 'A GSTIN has 15 characters (' + g.length + ' entered)' };
    if (!GSTIN_RE.test(g)) return { ok: false, reason: 'Format should be 2 digits + PAN + entity code + Z + check' };
    if (!STATES[g.slice(0, 2)]) return { ok: false, reason: 'Unknown state code ' + g.slice(0, 2) };
    if (gstinCheckChar(g.slice(0, 14)) !== g[14]) return { ok: false, reason: 'Check digit does not match – likely a typo' };
    return { ok: true, stateCode: g.slice(0, 2), value: g };
  }

  // ---- Money is kept in integer paise to avoid floating point drift ----
  const toPaise = (rupees) => Math.round((Number(rupees) || 0) * 100);
  const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
  const inr0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
  const fmt = (paise) => inr.format((paise || 0) / 100);
  const fmt0 = (paise) => inr0.format((paise || 0) / 100);
  function fmtCompact(paise) {
    const r = (paise || 0) / 100;
    if (Math.abs(r) >= 1e7) return '₹' + (r / 1e7).toFixed(2) + ' Cr';
    if (Math.abs(r) >= 1e5) return '₹' + (r / 1e5).toFixed(2) + ' L';
    return fmt0(paise);
  }

  /**
   * Core GST calculation for an invoice.
   * items: [{ qty, price (rupees), rate }]; intra = same state supply.
   */
  function computeInvoice(items, intra) {
    let taxable = 0, cgst = 0, sgst = 0, igst = 0;
    const lines = (items || []).map((it) => {
      const qty = Math.max(0, Number(it.qty) || 0);
      const lineTaxable = Math.round(qty * toPaise(it.price));
      const rate = Number(it.rate) || 0;
      const tax = Math.round(lineTaxable * rate / 100);
      let c = 0, s = 0, i = 0;
      if (intra) { c = Math.floor(tax / 2); s = tax - c; } else { i = tax; }
      taxable += lineTaxable; cgst += c; sgst += s; igst += i;
      return { taxable: lineTaxable, tax, cgst: c, sgst: s, igst: i, total: lineTaxable + tax };
    });
    const exact = taxable + cgst + sgst + igst;
    const rounded = Math.round(exact / 100) * 100;
    return { lines, taxable, cgst, sgst, igst, tax: cgst + sgst + igst, roundOff: rounded - exact, total: rounded };
  }

  // ---- Indian-system amount in words ----
  const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven',
    'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  function twoDigits(n) { return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : ''); }
  function threeDigits(n) {
    const h = Math.floor(n / 100), r = n % 100;
    return (h ? ONES[h] + ' Hundred' + (r ? ' ' : '') : '') + (r ? twoDigits(r) : '');
  }
  function amountInWords(paise) {
    const rupees = Math.floor(Math.abs(paise) / 100);
    const p = Math.abs(paise) % 100;
    if (rupees === 0 && p === 0) return 'Zero Rupees Only';
    const parts = [];
    let n = rupees;
    const crore = Math.floor(n / 1e7); n %= 1e7;
    const lakh = Math.floor(n / 1e5); n %= 1e5;
    const thousand = Math.floor(n / 1e3); n %= 1e3;
    if (crore) parts.push(threeDigits(crore) + ' Crore');
    if (lakh) parts.push(twoDigits(lakh) + ' Lakh');
    if (thousand) parts.push(twoDigits(thousand) + ' Thousand');
    if (n) parts.push(threeDigits(n));
    let out = parts.length ? 'Rupees ' + parts.join(' ') : '';
    if (p) out += (out ? ' and ' : '') + twoDigits(p) + ' Paise';
    return out + ' Only';
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const todayISO = () => {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  };
  const fmtDate = (iso) => {
    if (!iso) return '–';
    const d = new Date(iso.length <= 10 ? iso + 'T00:00:00' : iso);
    return isNaN(d) ? iso : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };
  const fmtDateTime = (ts) => new Date(ts).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
  });
  function timeAgo(ts) {
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return 'just now';
    const m = Math.round(s / 60); if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60); if (h < 24) return h + ' hr ago';
    const d = Math.round(h / 24); return d + ' day' + (d > 1 ? 's' : '') + ' ago';
  }
  const uid = () => Math.random().toString(36).slice(2, 8).toUpperCase();

  global.LL = global.LL || {};
  Object.assign(global.LL, {
    STATES, GST_RATES, validateGstin, gstinCheckChar, toPaise, fmt, fmt0, fmtCompact,
    computeInvoice, amountInWords, esc, todayISO, fmtDate, fmtDateTime, timeAgo, uid
  });
})(window);
