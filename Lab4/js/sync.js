/* Ledgerleaf Field Companion – offline sync queue (feature beyond the class examples).
   Every field entry is saved with syncState "pending". When the phone is online, pending
   entries are POSTed in batches to /api/sync (the head-office endpoint served by server.js)
   and marked "synced". Offline, they simply wait in IndexedDB; the `online` event retries. */
import { getBySync, updateEntry } from './db.js';
import { SS_PREFIX } from './domain.js';

const LAST_KEY = SS_PREFIX + 'lastSync'; // Local Storage: when the last sync happened
let running = null;

export function lastSync() {
  try { return JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); } catch (_) { return null; }
}

/** POST with a timeout, wrapped in a Promise via fetch + AbortController. */
async function postJSON(url, body, ms = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = res.status === 404 || res.status === 405
        ? 'No sync endpoint here. Start the app with "node server.js" to enable syncing.'
        : (data.error || `Server replied ${res.status}`);
      throw Object.assign(new Error(msg), { status: res.status });
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('The sync server did not answer within 8 seconds.');
    if (err instanceof TypeError) throw new Error('Could not reach the sync server (network error).');
    throw err;
  } finally { clearTimeout(timer); }
}

/** Send every pending entry. Resolves { sent, skipped?, error? }. Only one run at a time. */
export function flushQueue() {
  if (running) return running;
  running = (async () => {
    if (!navigator.onLine) return { sent: 0, skipped: 'offline' };
    const pending = await getBySync('pending');
    if (!pending.length) return { sent: 0 };
    let sent = 0;
    for (let i = 0; i < pending.length; i += 100) {
      const batch = pending.slice(i, i + 100);
      const reply = await postJSON('./api/sync', { entries: batch });
      for (const id of reply.ids) await updateEntry({ id, syncState: 'synced', syncedAt: Date.now() });
      sent += reply.ids.length;
    }
    try { localStorage.setItem(LAST_KEY, JSON.stringify({ at: Date.now(), sent })); } catch (_) { /* ignore */ }
    return { sent };
  })().catch((err) => ({ sent: 0, error: err.message })).finally(() => { running = null; });
  return running;
}
