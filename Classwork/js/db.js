/* Ledgerleaf – IndexedDB layer for invoice records.
   Database "ledgerleaf" v1, object store "invoices" (keyPath id, autoIncrement)
   Indexes: number (unique), date, status, customer.
   If IndexedDB is unavailable or blocked, an in-memory store with the same API is used
   and the UI is told so it can warn the user. */
(function (global) {
  'use strict';
  const DB_NAME = 'ledgerleaf';
  const DB_VERSION = 1;
  const STORE = 'invoices';

  function promisify(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function friendly(err) {
    if (!err) return new Error('Unknown database error');
    const map = {
      ConstraintError: 'An invoice with this number already exists.',
      QuotaExceededError: 'Browser storage is full – delete old invoices or free up disk space.',
      VersionError: 'The database was upgraded in another tab. Reload this page.',
      InvalidStateError: 'The database connection was closed. Reload the page.',
      NotFoundError: 'That invoice no longer exists (it may have been deleted in another tab).'
    };
    const e = new Error(map[err.name] || err.message || String(err));
    e.name = err.name || 'Error';
    return e;
  }

  class IdbStore {
    constructor() { this.db = null; this.persistent = true; }

    open() {
      return new Promise((resolve, reject) => {
        if (!('indexedDB' in global) || !global.indexedDB) {
          reject(new Error('IndexedDB is not supported in this browser.'));
          return;
        }
        let req;
        try { req = global.indexedDB.open(DB_NAME, DB_VERSION); }
        catch (err) { reject(friendly(err)); return; }

        req.onupgradeneeded = (e) => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) {
            const os = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
            os.createIndex('number', 'number', { unique: true });
            os.createIndex('date', 'date');
            os.createIndex('status', 'status');
            os.createIndex('customer', 'customer.name');
          }
        };
        req.onblocked = () => reject(new Error('Database upgrade is blocked by another open tab. Close other Ledgerleaf tabs.'));
        req.onerror = () => reject(friendly(req.error));
        req.onsuccess = () => {
          this.db = req.result;
          // Another tab upgraded the schema – close cleanly so it can proceed.
          this.db.onversionchange = () => { this.db.close(); global.dispatchEvent(new CustomEvent('ll:db-closed')); };
          resolve(this);
        };
      });
    }

    tx(mode) { return this.db.transaction(STORE, mode).objectStore(STORE); }

    async add(record) {
      try {
        const now = Date.now();
        const rec = Object.assign({}, record, { createdAt: now, updatedAt: now });
        delete rec.id;
        const id = await promisify(this.tx('readwrite').add(rec));
        return Object.assign(rec, { id });
      } catch (err) { throw friendly(err); }
    }

    async put(record) {
      try {
        if (record.id == null) throw new Error('Cannot update a record without an id');
        const existing = await promisify(this.tx('readonly').get(record.id));
        if (!existing) { const e = new Error('missing'); e.name = 'NotFoundError'; throw e; }
        const rec = Object.assign({}, existing, record, { updatedAt: Date.now() });
        await promisify(this.tx('readwrite').put(rec));
        return rec;
      } catch (err) { throw friendly(err); }
    }

    async restore(record) { // re-insert with original id (used by undo-delete)
      try { await promisify(this.tx('readwrite').put(record)); return record; }
      catch (err) { throw friendly(err); }
    }

    async get(id) {
      try { return await promisify(this.tx('readonly').get(id)); } catch (err) { throw friendly(err); }
    }

    async getAll() {
      try {
        const all = await promisify(this.tx('readonly').index('date').getAll());
        return all.reverse(); // newest first
      } catch (err) { throw friendly(err); }
    }

    async remove(id) {
      try { await promisify(this.tx('readwrite').delete(id)); return true; } catch (err) { throw friendly(err); }
    }

    async count() {
      try { return await promisify(this.tx('readonly').count()); } catch (err) { return 0; }
    }

    async clear() {
      try { await promisify(this.tx('readwrite').clear()); } catch (err) { throw friendly(err); }
    }
  }

  /* Same API, kept in memory only. */
  class MemoryStore {
    constructor() { this.rows = new Map(); this.seq = 1; this.persistent = false; }
    async open() { return this; }
    async add(r) {
      if ([...this.rows.values()].some((x) => x.number === r.number)) throw friendly({ name: 'ConstraintError' });
      const now = Date.now();
      const rec = Object.assign({}, r, { id: this.seq++, createdAt: now, updatedAt: now });
      this.rows.set(rec.id, rec); return rec;
    }
    async put(r) {
      if (!this.rows.has(r.id)) throw friendly({ name: 'NotFoundError' });
      const rec = Object.assign({}, this.rows.get(r.id), r, { updatedAt: Date.now() });
      this.rows.set(rec.id, rec); return rec;
    }
    async restore(r) { this.rows.set(r.id, r); return r; }
    async get(id) { return this.rows.get(id); }
    async getAll() { return [...this.rows.values()].sort((a, b) => (b.date || '').localeCompare(a.date || '')); }
    async remove(id) { this.rows.delete(id); return true; }
    async count() { return this.rows.size; }
    async clear() { this.rows.clear(); }
  }

  async function openInvoiceStore() {
    try {
      return await new IdbStore().open();
    } catch (err) {
      console.warn('[Ledgerleaf] IndexedDB unavailable, using memory store:', err);
      const mem = await new MemoryStore().open();
      mem.failure = err;
      return mem;
    }
  }

  global.LL = global.LL || {};
  global.LL.openInvoiceStore = openInvoiceStore;
})(window);
