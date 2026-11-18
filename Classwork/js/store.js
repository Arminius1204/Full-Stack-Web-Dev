/* Ledgerleaf – Web Storage layer.
   Local Storage  -> business profile, preferences, invoice counter, last report summary (survives browser restart)
   Session Storage -> invoice draft, tab activity log, viewed invoices (this tab only)
   Every call is wrapped so a disabled / full storage never crashes the app. */
(function (global) {
  'use strict';
  const PREFIX = 'll.';

  function makeStore(kind) {
    const memory = new Map(); // fallback when the real storage is blocked
    let area = null;
    let available = false;
    let lastError = null;

    try {
      area = global[kind];
      const probe = PREFIX + '__probe';
      area.setItem(probe, '1');
      area.removeItem(probe);
      available = true;
    } catch (err) {
      lastError = err;
      available = false;
    }

    function get(key, fallback) {
      try {
        const raw = available ? area.getItem(PREFIX + key) : memory.get(key);
        if (raw == null) return fallback;
        return JSON.parse(raw);
      } catch (err) {
        // Corrupt JSON (e.g. edited by hand in DevTools) – report and use default
        report(kind, 'read', key, err);
        return fallback;
      }
    }

    function set(key, value) {
      const raw = JSON.stringify(value);
      try {
        if (available) area.setItem(PREFIX + key, raw); else memory.set(key, raw);
        return true;
      } catch (err) {
        report(kind, 'write', key, err);
        memory.set(key, raw); // keep it for this page at least
        return false;
      }
    }

    function remove(key) {
      try { if (available) area.removeItem(PREFIX + key); memory.delete(key); } catch (err) { report(kind, 'remove', key, err); }
    }

    function keys() {
      try {
        if (!available) return [...memory.keys()];
        const out = [];
        for (let i = 0; i < area.length; i++) {
          const k = area.key(i);
          if (k && k.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
        }
        return out;
      } catch (err) { return []; }
    }

    function bytesUsed() {
      let n = 0;
      keys().forEach((k) => {
        try { n += (k.length + ((available ? area.getItem(PREFIX + k) : memory.get(k)) || '').length) * 2; } catch (_) { /* ignore */ }
      });
      return n;
    }

    return { kind, get, set, remove, keys, bytesUsed, get available() { return available; }, get initError() { return lastError; } };
  }

  function report(kind, op, key, err) {
    const quota = err && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014);
    const msg = quota
      ? `${kind === 'localStorage' ? 'Local' : 'Session'} storage is full – "${key}" was kept only for this page.`
      : `Could not ${op} "${key}" in ${kind}: ${err && err.message}`;
    console.warn('[Ledgerleaf storage]', msg, err);
    global.dispatchEvent(new CustomEvent('ll:storage-error', { detail: { kind, op, key, quota, message: msg } }));
  }

  const local = makeStore('localStorage');
  const session = makeStore('sessionStorage');

  // ---------- Domain helpers ----------
  const DEFAULT_PROFILE = {
    businessName: '', gstin: '', stateCode: '', address: '', phone: '', email: '',
    invoicePrefix: 'INV', nextInvoiceNo: 1, defaultRate: 18, geo: null
  };
  const DEFAULT_PREFS = { theme: 'auto', motion: true, compactNumbers: false };

  const Prefs = {
    profile: () => Object.assign({}, DEFAULT_PROFILE, local.get('profile', {})),
    saveProfile: (p) => local.set('profile', p),
    prefs: () => Object.assign({}, DEFAULT_PREFS, local.get('prefs', {})),
    savePrefs: (p) => local.set('prefs', p),
    nextInvoiceNumber() {
      const p = Prefs.profile();
      const fy = financialYear();
      return `${(p.invoicePrefix || 'INV').toUpperCase()}/${fy}/${String(p.nextInvoiceNo || 1).padStart(4, '0')}`;
    },
    bumpInvoiceCounter() {
      const p = Prefs.profile();
      p.nextInvoiceNo = (Number(p.nextInvoiceNo) || 1) + 1;
      Prefs.saveProfile(p);
    }
  };

  function financialYear(d = new Date()) {
    const y = d.getFullYear();
    const start = d.getMonth() >= 3 ? y : y - 1; // FY starts 1 April
    return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
  }

  // Tab identity lives in sessionStorage, so every new tab gets its own id.
  const Tab = {
    init() {
      let info = session.get('tab', null);
      const fresh = !info;
      if (!info) { info = { id: 'TAB-' + global.LL.uid(), startedAt: Date.now(), reloads: 0 }; }
      else { info.reloads = (info.reloads || 0) + 1; }
      session.set('tab', info);
      return Object.assign({ fresh }, info);
    },
    log(action, detail) {
      const log = session.get('activity', []);
      log.unshift({ t: Date.now(), action, detail: detail || '' });
      session.set('activity', log.slice(0, 40));
      global.dispatchEvent(new CustomEvent('ll:activity'));
    },
    activity: () => session.get('activity', []),
    clearActivity: () => session.set('activity', [])
  };

  global.LL = global.LL || {};
  Object.assign(global.LL, { local, session, Prefs, Tab, financialYear });
})(window);
