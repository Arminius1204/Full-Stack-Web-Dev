/* Ledgerleaf Field Companion – Session Storage (this tab only).
   draft  → the unfinished entry form, autosaved every K seconds and on every input (P6)
   tab    → tab id, start time, entries added in this tab, current list filter
   Session Storage survives a refresh of the same tab but is cleared when the tab closes,
   and a new tab starts with its own empty copy. */
import { SS_PREFIX, R } from './domain.js';

export const AUTOSAVE_SECONDS = 2 + (R % 4); // P6: K = 2 + (103 mod 4) = 5

const DRAFT_KEY = SS_PREFIX + 'draft';
const TAB_KEY = SS_PREFIX + 'tab';

function read(key, fallback) {
  try { const raw = sessionStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
  catch (_) { return fallback; }
}
function write(key, value) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); return true; }
  catch (err) { console.warn('Session Storage write failed', err); return false; }
}

export const loadDraft = () => read(DRAFT_KEY, null);
export function saveDraft(draft) { return write(DRAFT_KEY, Object.assign({}, draft, { savedAt: Date.now() })); }
export function clearDraft() { try { sessionStorage.removeItem(DRAFT_KEY); } catch (_) { /* ignore */ } }

/** Returns this tab's info, creating it on the first load of a new tab. */
export function initTab() {
  let tab = read(TAB_KEY, null);
  const fresh = !tab;
  if (!tab) {
    tab = { id: 'TAB-' + Math.random().toString(36).slice(2, 7).toUpperCase(), startedAt: Date.now(), added: 0, reloads: 0, filter: { range: 'all', category: '', q: '', from: '', to: '' } };
  } else {
    tab.reloads = (tab.reloads || 0) + 1;
  }
  write(TAB_KEY, tab);
  return Object.assign({ fresh }, tab);
}
export const getTab = () => read(TAB_KEY, null);
export function updateTab(patch) {
  const tab = Object.assign(read(TAB_KEY, {}), patch);
  write(TAB_KEY, tab);
  return tab;
}
export function incrementAdded(n = 1) {
  const tab = read(TAB_KEY, {});
  tab.added = (tab.added || 0) + n;
  write(TAB_KEY, tab);
  return tab.added;
}
