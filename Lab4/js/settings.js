/* Ledgerleaf Field Companion – Local Storage settings.
   All preferences live in ONE JSON object under "gst_103.settings".
   They are read at start-up and handed to the Web Worker (analysis rules) and the
   Canvas (drawing rules), so changing one visibly changes the result. */
import { LS_KEY } from './domain.js';

export const DEFAULTS = Object.freeze({
  repName: '',
  windowSize: 6,          // P1: W = 3 + (103 mod 5) = 6
  spikePct: 100,          // flag a bill this % above the rolling average of the previous W bills (same category)
  bootstrap: 1000,        // resamples per window for the confidence band (worker load)
  eWayLimit: 50000,       // ₹ – consignments above this need an e-way bill
  donutMeasure: 'amount', // amount | count | gst
  palette: 'leaf',        // leaf | contrast | warm
  stripPoints: 120,       // how many recent points the rolling strip draws
  defaultCategory: 'groceries',
  highAccuracy: true,
  theme: 'auto'           // auto | light | dark
});

const LIMITS = {
  windowSize: [3, 30], spikePct: [5, 500], bootstrap: [100, 5000], eWayLimit: [1000, 10000000], stripPoints: [20, 300]
};
const CHOICES = {
  donutMeasure: ['amount', 'count', 'gst'], palette: ['leaf', 'contrast', 'warm'], theme: ['auto', 'light', 'dark']
};

/** Clamp and type-check a settings object so a hand-edited value can't break the app. */
export function sanitize(raw) {
  const s = Object.assign({}, DEFAULTS, raw || {});
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    const n = Math.round(Number(s[k]));
    s[k] = Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : DEFAULTS[k];
  }
  for (const [k, list] of Object.entries(CHOICES)) if (!list.includes(s[k])) s[k] = DEFAULTS[k];
  s.highAccuracy = Boolean(s.highAccuracy);
  s.repName = String(s.repName || '').slice(0, 40);
  return s;
}

let available = true;
try { const k = LS_KEY + '.probe'; localStorage.setItem(k, '1'); localStorage.removeItem(k); }
catch (_) { available = false; }
let memory = null; // fallback when Local Storage is blocked

export const storageAvailable = () => available;

export function loadSettings() {
  try {
    const raw = available ? localStorage.getItem(LS_KEY) : memory;
    return { settings: sanitize(raw ? JSON.parse(raw) : null), stored: !!raw };
  } catch (err) {
    console.warn('Settings were unreadable, using defaults', err);
    return { settings: sanitize(null), stored: false, error: 'Saved settings were corrupt, so the defaults were loaded.' };
  }
}

/** Saves the whole object. Resolves to the saved settings; rejects with a readable error. */
export async function saveSettings(next) {
  const s = sanitize(next);
  const json = JSON.stringify(s);
  try {
    if (available) localStorage.setItem(LS_KEY, json); else memory = json;
  } catch (err) {
    memory = json;
    const quota = err && (err.name === 'QuotaExceededError' || err.code === 22);
    throw new Error(quota ? 'Local Storage is full. Settings are kept only until you close this page.' : err.message);
  }
  return s;
}

export function resetSettings() {
  try { if (available) localStorage.removeItem(LS_KEY); } catch (_) { /* ignore */ }
  memory = null;
  return sanitize(null);
}
