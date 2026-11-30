# Viva prep: where each part lives and likely live changes

## Where to point when asked "show me…"

| They ask about | Open | Key lines |
| :--- | :--- | :--- |
| R and the parameters | `js/domain.js`, `js/session.js`, `js/testdata.js`, `js/settings.js` | `R = 103`; `AUTOSAVE_SECONDS = 2 + (R % 4)`; `TEST_COUNT = 5000 + 100 * (R % 50)`; `windowSize: 6` |
| Promise wrapper for IndexedDB | `js/db.js` | `req()`, `txDone()`, `openDB()` |
| Version 2 migration | `js/db.js` → `onupgradeneeded` | `if (from < 1)` creates the store + timestamp index; `if (from < 2)` adds the category/syncState indexes and the cursor back-fill |
| IDBKeyRange | `js/db.js` → `queryEntries()` | `IDBKeyRange.bound(from, to)` on `timestamp`; `IDBKeyRange.only(category)` on `category` |
| One-transaction bulk insert | `js/db.js` → `bulkAdd()`; timing in `app.js` → `generateTestData()` | `performance.now()` before and after |
| Geolocation Promise + options | `js/geo.js` | `getPosition()`, `GEO_OPTIONS`, `GEO_ERRORS` (codes 1/2/3) |
| Worker message flow | `app.js` → `runInWorker()`; `worker.js` | `postMessage({ type: 'run', settings })` → `progress` … `done` |
| Same code on the main thread | `app.js` → `runOnMain()`; `js/analysis.js` | one `analyse()` function imported by both |
| Rolling statistics | `js/analysis.js` | the `start = i - W + 1` loop (sum/min/max) |
| Canvas DPR | `js/chart.js` → `draw()` | `canvas.width = cssW * dpr; ctx.setTransform(dpr, …)` |
| Hit-testing | `js/chart.js` → `hitTest()` | `Math.hypot` for the ring radius and `Math.atan2` for the slice angle |
| Cache versioning | `service-worker.js` | `CACHE_VERSION`, the `activate` handler deleting old `gst-103-*` caches |
| Settings → worker/canvas | `app.js` → `settingsChanged()`, `bindWorker()`, `bindChart()` | the `app:settings` event, `ANALYSIS_KEYS`, `DRAW_KEYS` |

## Practise these live changes (each takes under 2 minutes)

1. **Change the rolling window:** Settings → W = 8 → Save. The worker re-runs, the strip says "W = 8", and the spike count changes. In code, change the default in `js/settings.js`.
2. **Add a new setting that changes the drawing:** for example a "donut hole size" setting. Add it to `DEFAULTS` and `LIMITS` in `settings.js`, add an `<input name="holeSize">` to the settings form, and use `this.settings.holeSize` instead of `0.58` in `chart.js`.
3. **Bump the cache to v3:** change `CACHE_VERSION` to `'v3'`, reload twice, and show in Application → Cache Storage that only `gst-103-v3` remains.
4. **Add an index (version 3 migration):** set `DB_VERSION = 3` and add `if (from < 3) store.createIndex('shopName', 'shopName');` (get the store with `tx.objectStore(STORE)`). Reload and show the new index in DevTools.
5. **Change the autosave period:** edit `AUTOSAVE_SECONDS` and watch "Draft saved … ago" in the "This tab" card.
6. **Change the geolocation timeout:** edit `GEO_OPTIONS.timeout` in `geo.js` and explain why 10 s suits a rep at a counter.
7. **Show the freeze:** turn on "Run on main thread" → Run, and click the counter during the run; it stops responding. Turn it off → Run, and the counter keeps going.

## One-line answers

- **Why does the worker read IndexedDB itself?** It avoids cloning 5,300 records on the main thread, and the data is always fresh. Workers can't use Local Storage, so settings come by message.
- **Why `skipWaiting()` + `clients.claim()`?** So the new cache version takes over on the next load and the old cache can be deleted straight away.
- **Why `maximumAge: 60000`?** A fix from the last minute is still the same shop, it answers instantly indoors, and it saves battery.
- **What happens offline?** The shell comes from Cache Storage. Geolocation may fail, so the entry is saved as "location pending" with `syncState: "pending"`. The worker and canvas still run. The `online` event triggers the sync.
- **Session vs Local Storage?** Session Storage is per tab and gone when the tab closes, but survives a refresh. Local Storage is shared by all tabs and survives a browser restart.
