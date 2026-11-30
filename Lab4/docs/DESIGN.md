# Design note: Ledgerleaf Field Companion (R = 103)

**Problem.** A GST sales rep visits 20–40 shops a day, often in markets with no signal. Each sale must be tied to the right shop, must not be lost when the call drops or the tab reloads, and must reach head office later. The rep also wants to know when a bill is unusual (a spike against recent bills, or large enough to need an e-way bill).

## a. Every piece of data and where it lives

| Data | API | Why this API and not another |
| :--- | :--- | :--- |
| Entries: id, timestamp, lat, lon, accuracy, shop, **bill ₹** (numeric), **GST category** (categorical), **notes** (free text), gstAmount, syncState, locationStatus | **IndexedDB** `gst_103` / `entries` | Thousands of structured records that need indexes (timestamp, category, syncState) and range queries. Too big and too structured for Web Storage's ~5 MB of strings, and readable from the worker |
| Settings: window W, spike %, bootstrap B, e-way limit, palette, donut measure, strip points, default category, GPS accuracy, rep name, theme | **Local Storage** (one JSON object `gst_103.settings`) | Small preferences that must survive closing the browser and be read before first paint (theme). Not needed by other devices, so no server |
| Time of the last successful sync | **Local Storage** `gst_103.lastSync` | One tiny value that must survive restarts |
| Half-typed entry (all form fields + the location fix) | **Session Storage** `gst_103.draft` | Must survive a refresh but must not leak into another tab or into tomorrow's session: one draft per tab |
| Tab ID, reload count, entries added in this tab, current list filter | **Session Storage** `gst_103.tab` | Belongs to this tab only, which is exactly Session Storage's scope |
| App shell: HTML, CSS, JS modules, worker.js, manifest, icons, fonts | **Cache Storage** `gst-103-v2` (via the Service Worker) | Request/response pairs for offline loading; versioned so `activate` can delete the old cache |
| Entries received by head office | `data/synced.json` on the server | Stands in for the company's server; the device keeps its own copy |

## b. Data flow

![Data flow diagram](data-flow.png)

Geolocation → form (draft in Session Storage) → IndexedDB → Web Worker (P1) → Canvas (P2). Local Storage settings go to the worker (via `postMessage`) and to the canvas (redraw). The Service Worker caches every part. Side paths: a failed fix becomes "location pending" or manual coordinates; pending entries flow to `/api/sync` when the `online` event fires; clicking a donut slice queries IndexedDB through the category index.

## c. Task 6 choice: the worker reads IndexedDB itself

The page sends the worker only the small **settings object**. The worker opens `gst_103` and reads every entry through the timestamp index. The reasons:

1. **The main thread stays free.** Sending 5,300+ records with `postMessage` would first read them on the main thread and then structured-clone them there, which causes a visible hitch on a phone before the worker even starts.
2. **Fresh data.** The worker reads exactly what is stored at the moment it runs, including entries saved a second ago in another tab.
3. **It is allowed.** Workers can use IndexedDB but not Local Storage or the DOM, which is why the settings travel by message instead.

The trade-off is that `db.js` must not touch `window` or the DOM, so it uses `globalThis.indexedDB`. The worker opens the database without a version number, so it can never trigger an upgrade.
