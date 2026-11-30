/* Ledgerleaf Field Companion – worker.js (module worker, background thread).

   Design choice: the worker opens IndexedDB ITSELF instead of receiving the records by
   postMessage. Sending 5,300+ records would structured-clone them on the main thread first
   (a visible hitch on a phone) and send a copy that might already be stale. Workers can use
   IndexedDB (but not Local Storage or the DOM), so the page sends only the small settings
   object, and the worker reads the freshest data straight from gst_103. */
import { openDB, getAllByTime } from './js/db.js';
import { analyse } from './js/analysis.js';

self.onmessage = async (event) => {
  const msg = event.data || {};
  if (msg.type !== 'run') return;
  try {
    const t0 = performance.now();
    const conn = await openDB(null);                     // open whatever version exists; never upgrade here
    if (!conn.objectStoreNames.contains('entries')) { conn.close(); throw new Error('No entries yet: save an entry first.'); }
    const entries = await getAllByTime(conn);            // timestamp index → already in time order
    conn.close();
    const readMs = performance.now() - t0;
    self.postMessage({ type: 'progress', pct: 0, done: 0, total: entries.length, phase: 'read', readMs });

    const result = analyse(entries, msg.settings, (pct, done) => {
      self.postMessage({ type: 'progress', pct, done, total: entries.length, phase: 'analyse' });
    });
    result.readMs = readMs;
    self.postMessage({ type: 'done', result });
  } catch (err) {
    self.postMessage({ type: 'error', message: (err && err.message) || String(err) });
  }
};
