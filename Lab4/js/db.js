/* Ledgerleaf Field Companion – IndexedDB, with a hand-written Promise wrapper (no Dexie/idb).
   P4: database "gst_103". R = 103 is odd, so the required index is on `timestamp`.

   Version 1: object store "entries" (keyPath id, autoIncrement) + index "timestamp"
   Version 2: migration in onupgradeneeded adds
              - index "category"   (for IDBKeyRange.only(category) queries / donut click)
              - index "syncState"  (offline sync queue: pending | synced | local)
              - fields gstAmount and syncState, back-filled on every existing record with a cursor

   This module touches no DOM or window APIs, so the Web Worker imports it too. */
import { DB_NAME, gstFor } from './domain.js';

export const DB_VERSION = 2;
export const STORE = 'entries';
const idb = globalThis.indexedDB;

/** Wrap one IDBRequest in a Promise. */
export function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
/** Resolve when a transaction commits; reject if it errors or aborts. */
export function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new DOMException('Transaction aborted', 'AbortError'));
  });
}

function readable(err) {
  const map = {
    QuotaExceededError: 'Phone storage is full. Delete test data or free up space.',
    VersionError: 'This database is already at a newer version. Close other tabs or delete it in DevTools to demo the migration.',
    ConstraintError: 'That record already exists.',
    InvalidStateError: 'The database connection closed. Reload the page.',
    NotFoundError: 'That entry no longer exists (deleted in another tab?).'
  };
  const e = new Error(map[err && err.name] || (err && err.message) || String(err));
  e.name = (err && err.name) || 'Error';
  return e;
}

let connection = null;
let targetVersion = DB_VERSION;
/** Pick the version this page works with (1 only for the ?dbv=1 migration demo). */
export function useVersion(v) { targetVersion = v; connection = null; }
export const currentVersion = () => (connection ? connection.version : null);
export let lastUpgrade = null; // { from, to, backfilled } when this page ran a migration

/**
 * Open (and if needed upgrade) the database.
 * version defaults to 2; pass 1 (via ?dbv=1) to create a v1 database for the migration demo.
 * Pass null to open whatever version exists (used by the worker, which must never upgrade).
 */
export function openDB(version = targetVersion) {
  if (connection && version === targetVersion) return Promise.resolve(connection);
  return new Promise((resolve, reject) => {
    if (!idb) { reject(new Error('IndexedDB is not available in this browser.')); return; }
    let request;
    try { request = version == null ? idb.open(DB_NAME) : idb.open(DB_NAME, version); }
    catch (err) { reject(readable(err)); return; }

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const tx = request.transaction;
      const from = event.oldVersion;
      const info = { from, to: event.newVersion, backfilled: 0 };

      if (from < 1) {
        const store = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        store.createIndex('timestamp', 'timestamp');                      // P4: R odd → timestamp index
      }
      if (from < 2 && event.newVersion >= 2) {
        const store = tx.objectStore(STORE);
        if (!store.indexNames.contains('category')) store.createIndex('category', 'category');
        if (!store.indexNames.contains('syncState')) store.createIndex('syncState', 'syncState');
        // back-fill the new fields on records written by version 1
        store.openCursor().onsuccess = (e) => {
          const cursor = e.target.result;
          if (!cursor) return;
          const v = cursor.value;
          let touched = false;
          if (v.gstAmount == null) { v.gstAmount = gstFor(v.billAmount, v.category); touched = true; }
          if (!v.syncState) { v.syncState = v.source === 'test' ? 'local' : 'pending'; touched = true; }
          if (touched) { cursor.update(v); info.backfilled++; }
          cursor.continue();
        };
      }
      lastUpgrade = info;
    };
    request.onblocked = () => reject(new Error('Database upgrade is blocked: close other Field Companion tabs and reload.'));
    request.onerror = () => reject(readable(request.error));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = null; globalThis.dispatchEvent && globalThis.dispatchEvent(new Event('db-versionchange')); };
      if (version === targetVersion) connection = db;
      resolve(db);
    };
  });
}

async function store(mode) {
  const db = await openDB();
  const tx = db.transaction(STORE, mode);
  return { tx, os: tx.objectStore(STORE) };
}

// ------------------------------------------------------------------ CRUD
export async function addEntry(entry) {
  try {
    const { tx, os } = await store('readwrite');
    const rec = Object.assign({}, entry);
    delete rec.id;
    const id = await req(os.add(rec));
    await txDone(tx);
    return Object.assign(rec, { id });
  } catch (err) { throw readable(err); }
}

export async function getEntry(id) {
  try { const { os } = await store('readonly'); return await req(os.get(id)); }
  catch (err) { throw readable(err); }
}

export async function updateEntry(patch) {
  try {
    const { tx, os } = await store('readwrite');
    const existing = await req(os.get(patch.id));
    if (!existing) { const e = new Error('missing'); e.name = 'NotFoundError'; throw e; }
    const rec = Object.assign(existing, patch, { updatedAt: Date.now() });
    await req(os.put(rec));
    await txDone(tx);
    return rec;
  } catch (err) { throw readable(err); }
}

/** Put a full record back with its original id (undo after delete). */
export async function putEntry(rec) {
  try { const { tx, os } = await store('readwrite'); await req(os.put(rec)); await txDone(tx); return rec; }
  catch (err) { throw readable(err); }
}

export async function deleteEntry(id) {
  try { const { tx, os } = await store('readwrite'); await req(os.delete(id)); await txDone(tx); return true; }
  catch (err) { throw readable(err); }
}

export async function countAll() {
  try { const { os } = await store('readonly'); return await req(os.count()); } catch (_) { return 0; }
}
export async function countSync(stateName) {
  try { const { os } = await store('readonly'); return await req(os.index('syncState').count(IDBKeyRange.only(stateName))); }
  catch (_) { return 0; }
}
export async function getBySync(stateName) {
  const { os } = await store('readonly');
  return req(os.index('syncState').getAll(IDBKeyRange.only(stateName)));
}

/** Every entry in time order, read through the timestamp index. */
export async function getAllByTime(db) {
  const conn = db || await openDB();
  const tx = conn.transaction(STORE, 'readonly');
  return req(tx.objectStore(STORE).index('timestamp').getAll());
}

export async function getByCategory(category, limit = 200) {
  const { os } = await store('readonly');
  return req(os.index('category').getAll(IDBKeyRange.only(category), limit));
}

/**
 * Filtered, newest-first page of entries.
 * - date range → timestamp index + IDBKeyRange.bound(from, to)
 * - category only → category index + IDBKeyRange.only(category)
 * Text search is applied while the cursor walks.
 * Resolves { rows, total, plan } where plan describes which index and key range were used.
 */
export async function queryEntries({ from = null, to = null, category = '', q = '', offset = 0, limit = 50 } = {}) {
  try {
    const { os } = await store('readonly');
    let source, range, plan;
    if (from != null || to != null) {
      range = IDBKeyRange.bound(from ?? 0, to ?? Number.MAX_SAFE_INTEGER);
      source = os.index('timestamp');
      plan = `timestamp index · IDBKeyRange.bound(${fmt(from)}, ${fmt(to)})` + (category ? ` · category = ${category} (filtered)` : '');
    } else if (category) {
      range = IDBKeyRange.only(category);
      source = os.index('category');
      plan = `category index · IDBKeyRange.only("${category}")`;
    } else {
      range = null;
      source = os.index('timestamp');
      plan = 'timestamp index · all entries';
    }
    const needle = q.trim().toLowerCase();
    if (needle) plan += ` · text "${q.trim()}"`;
    const rows = [];
    let total = 0;
    await new Promise((resolve, reject) => {
      const cur = source.openCursor(range, 'prev');
      cur.onerror = () => reject(cur.error);
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) { resolve(); return; }
        const v = c.value;
        const okCat = !category || v.category === category;
        const okText = !needle || (v.shopName || '').toLowerCase().includes(needle) || (v.notes || '').toLowerCase().includes(needle);
        if (okCat && okText) {
          if (total >= offset && rows.length < limit) rows.push(v);
          total++;
        }
        c.continue();
      };
    });
    // category index orders by category then id, so sort the page newest first
    if (range && source.name === 'category') rows.sort((a, b) => b.timestamp - a.timestamp);
    return { rows, total, plan };
  } catch (err) { throw readable(err); }
}
function fmt(ts) { return ts == null ? '…' : new Date(ts).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }

/** Write many records in ONE transaction. Resolves the number written. */
export async function bulkAdd(entries) {
  try {
    const { tx, os } = await store('readwrite');
    for (const e of entries) os.add(e);
    await txDone(tx);
    return entries.length;
  } catch (err) { throw readable(err); }
}

/** Delete every generated test record in one transaction. */
export async function deleteTestData() {
  try {
    const { tx, os } = await store('readwrite');
    let n = 0;
    os.openCursor().onsuccess = (e) => {
      const c = e.target.result;
      if (!c) return;
      if (c.value.source === 'test') { c.delete(); n++; }
      c.continue();
    };
    await txDone(tx);
    return n;
  } catch (err) { throw readable(err); }
}

/** Recent distinct shop names for the form's autocomplete. */
export async function recentShops(max = 40) {
  const { os } = await store('readonly');
  const names = new Set();
  await new Promise((resolve) => {
    const cur = os.index('timestamp').openCursor(null, 'prev');
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c || names.size >= max) { resolve(); return; }
      if (c.value.source !== 'test') names.add(c.value.shopName);
      c.continue();
    };
    cur.onerror = () => resolve();
  });
  return [...names];
}
