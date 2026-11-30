# Ledgerleaf Field Companion: GST sales on the road

**Full Stack Web Development · Lab 4: HTML5 APIs integrated lab · Register number 2340103 (R = 103)**

An offline-first Progressive Web App for a **GST sales representative** who visits small shops (kirana stores, hardware and electrical shops) to take orders. At each shop the rep records the sale on a phone. The app pins the entry to the shop's location, stores it on the device, checks every bill against the rep's rolling average in a background thread, and draws a GST-category donut. All of this works with no signal, for example in a basement market, and the entries sync to head office when the phone is back online.

It uses plain HTML, CSS and JavaScript (ES modules), with no frameworks, chart libraries, IndexedDB wrappers or Workbox.

## 1. Running it on localhost

```bash
cd Lab4
node server.js          # → http://localhost:5503
```

Open **http://localhost:5503** in Chrome or Edge. `server.js` is a zero-dependency static server. It also provides `/api/sync`, which stands in for head office and receives the offline queue. Service Workers and Geolocation need a secure context, so the app must run from `http://localhost`, not from a double-clicked `file://`.

Any static server also works (for example VS Code Live Server). Only syncing is unavailable then, and the app says so.

| To try | How |
| :--- | :--- |
| The v1 → v2 database migration | Delete the `gst_103` database in DevTools, open `http://localhost:5503/?dbv=1`, save an entry, then open the page without `?dbv=1` |
| The offline chain | Load once online, then DevTools → Network → **Offline** → reload, add an entry |
| The automated evidence run | `node tests/run-tests.js` (needs Edge or Chrome; about 3 minutes) |

## 2. Personal parameters from R = 103

| Code | Rule | Calculation | Result in this app |
| :--- | :--- | :--- | :--- |
| **P1** | R mod 3 picks the worker analysis | 103 = 3 × 34 + **1** → rolling statistics; W = 3 + (103 mod 5) = 3 + 3 = **6** | Moving average, minimum and maximum of the bill amount over the last 6 entries, in time order (`js/analysis.js`) |
| **P2** | R mod 4 picks the canvas visual | 103 = 4 × 25 + **3** → donut chart by category | Donut of GST categories, with the P1 results highlighted (`js/chart.js`) |
| **P3** | 5,000 + 100 × (R mod 50) test records | 103 mod 50 = 3 → 5,000 + 300 = **5,300** | "Generate 5,300 test entries" around the real location, in one transaction (`js/testdata.js`) |
| **P4** | Database `<domain>_<R>`; index on timestamp if R is odd; version 2 migration | 103 is odd → database **`gst_103`**, index on **`timestamp`** | v1: store `entries` + `timestamp` index. v2 migration adds the `category` and `syncState` indexes and back-fills `gstAmount` and `syncState` (`js/db.js`) |
| **P5** | Cache `<domain>-<R>-v1`, then `-v2`, old cache deleted in `activate` | → **`gst-103-v1`** → **`gst-103-v2`** | `service-worker.js`; the bump is its own commit |
| **P6** | Autosave the draft every K = 2 + (R mod 4) seconds and on every input | 103 mod 4 = 3 → K = 2 + 3 = **5 s** | `js/session.js` (`AUTOSAVE_SECONDS = 2 + (R % 4)`) |

## 3. The seven APIs as one chain

![Data flow](docs/data-flow.png)

1. **Geolocation** fills the form with latitude, longitude and accuracy (`getCurrentPosition` in a Promise; Start/Stop tracking with `watchPosition`/`clearWatch`).
2. **Session Storage** protects the half-typed entry. It autosaves every 5 s and on every input, and is restored after a refresh. The tab also keeps its own ID, the number of entries added in this tab, and the current list filter.
3. **IndexedDB** (`gst_103`, version 2) stores the entry. It supports add, list, edit and delete. The date filter uses `IDBKeyRange.bound` on the timestamp index, and the category filter and donut click use `IDBKeyRange.only` on the category index.
4. The **Web Worker** (`worker.js`) opens IndexedDB itself, reads every entry through the timestamp index, and runs P1. It reports progress every 10%, Cancel calls `terminate()`, and a toggle runs the same code on the main thread for comparison.
5. **Canvas** draws the P2 donut from the worker's result, with a legend and spike highlights. It handles `devicePixelRatio`, shows details on hover, lists matching entries on click, and exports a PNG with `toBlob`.
6. **Local Storage** holds one settings object. Window W, spike %, bootstrap resamples and the e-way limit are sent to the worker. Palette, donut measure and strip points change the drawing. Default category and GPS accuracy shape the form. There is also a Reset Settings button.
7. The **Service Worker**, Cache Storage and `manifest.json` make all of this load offline. There is an online/offline badge (`navigator.onLine` and the `online`/`offline` events) and an install prompt.

**Feature beyond the class examples:** an **offline sync queue**. Every field entry is saved with `syncState: "pending"`. When the `online` event fires, pending entries are POSTed to `/api/sync` and marked `"synced"`. The worker result also drives **GST-specific alerts**: bills whose total (bill + GST) is over ₹50,000 need an e-way bill, and bills more than 100% above the last six bills in the same category are flagged as spikes.

The full justification of each storage choice is in the one-page **[design note](docs/DESIGN.md)**.

## 4. Entry fields

| Field | Type | Why it exists | Stored in |
| :--- | :--- | :--- | :--- |
| `id` | auto | Primary key (autoIncrement) | IndexedDB |
| `timestamp` | number | Time order for the rolling window and date-range queries (P4 index) | IndexedDB |
| `lat`, `lon`, `accuracy` | numbers or null | Which shop the bill belongs to; null means "location pending" | IndexedDB |
| `billAmount` | **numeric** | Taxable value of the sale; the field P1 analyses | IndexedDB |
| `category` | **categorical** | GST category (5%, 0%, 18%, 40%…); decides the tax and the donut slice | IndexedDB (indexed in v2) |
| `notes` | **free text** | What was ordered, credit terms, follow-ups | IndexedDB |
| `shopName` | text | Who was billed; suggests recent shops | IndexedDB |
| `gstAmount`, `syncState`, `locationStatus` | derived | Tax due, offline queue state, how the location was obtained | IndexedDB (v2 fields) |

## 5. Files

```
Lab4/
├── index.html            app shell (single page, 5 sections)
├── style.css             mobile-first layout (min-width breakpoints at 480/640/960 px), animations, themes
├── app.js                main thread: wires the chain together
├── worker.js             module Web Worker: reads IndexedDB, runs P1
├── manifest.json         PWA manifest (standalone, colours, 192/512/SVG icons)
├── service-worker.js     install / activate / fetch, cache gst-103-v2
├── server.js             localhost static server + /api/sync
├── js/
│   ├── domain.js         R, database/cache names, GST categories, palettes
│   ├── settings.js       Local Storage settings object (sanitised, reset)
│   ├── session.js        Session Storage draft (K = 5 s) and tab values
│   ├── geo.js            Geolocation Promise wrapper, tracking, error messages
│   ├── db.js             IndexedDB Promise wrapper, v2 migration, CRUD, key ranges
│   ├── testdata.js       P3 generator (5,300 records around the real location)
│   ├── analysis.js       P1 rolling statistics (shared by worker and main thread)
│   ├── chart.js          Canvas donut + rolling strip, hit-testing, PNG export
│   ├── sync.js           offline sync queue
│   └── ui.js             toasts, dialogs, formatting, motion
├── docs/                 design note, data-flow diagram, reflection notes, AI-use template
├── tests/run-tests.js    automated evidence run → tests/test-results.json
└── screenshots/          33 screenshots from the run
```

## 6. Test results

`node tests/run-tests.js` starts `server.js` behind a small proxy. In its first phase the proxy serves `service-worker.js` with `CACHE_VERSION 'v1'`, so a single run can show both caches. The script drives headless Edge through the DevTools Protocol: geolocation is emulated in Koramangala, Bengaluru; permission is denied; the network is set offline; the server is stopped. Full output: [tests/test-results.json](tests/test-results.json).

**Result: 8 / 8 test cases passed, with no console errors captured.**

| # | What was tested | Result |
| :--- | :--- | :--- |
| TC1 | PWA shell | Service worker `activated` and controlling the page; cache `gst-103-v1` holds 25 files including `worker.js`; manifest is complete; badge shows "Online" |
| TC2 | Settings change the analysis and the drawing | Saving W = 9, the high-contrast palette and "count" made the worker re-run with `W = 9`. The first slice's pixel changed from `79,122,58` to `0,114,178`. Reset restored W = 6 |
| TC3 | Session Storage | The timer re-saved the draft with no typing (gap 3.5 s, inside the 5 s period). The draft survived a refresh with the same tab ID. A second tab had its own empty draft. After closing the tab, a new tab had no draft |
| TC4 | Geolocation | Success showed "±18 m"; tracking gave 3 fixes and 142 m moved. Code 1 (permission denied), code 2 (position unavailable) and code 3 (timeout, simulated) each showed their own message. Manual coordinates and "location pending" entries both saved |
| TC5 | IndexedDB | v1 had only the `timestamp` index. The upgrade to v2 added `category` and `syncState` and back-filled `gstAmount` = ₹372.50. Add, edit (₹46,200 → GST ₹8,316) and delete worked. **5,300 entries were written in one transaction in 646 ms.** The last-7-days filter used `IDBKeyRange.bound` (393 matches) and the category filter used `IDBKeyRange.only("electricals")` |
| TC6 | Worker vs main thread on 5,302 entries | **Worker:** analysis 1,400 ms, **longest page frame 7 ms**, 24 DevTools probes answered (max 5 ms). **Main thread:** analysis 616 ms, **longest frame 625 ms**, a probe waited 456 ms. Cancel stopped the worker with `terminate()` |
| TC7 | Canvas | Hover showed the slice tooltip. Click listed that category's entries using `IDBKeyRange.only`. A PNG was exported with `toBlob`. At DPR 2.625 the backing store was 898 × 2042 px for a 342 × 778 CSS-px canvas |
| TC8 | Offline chain | With the server stopped and the network offline, the reload still loaded the app. Geolocation failed, so the entry was saved as "location pending" and queued. The worker re-ran (5,303 → 5,305 entries) and the canvas updated. Back online, the queue synced. After the v2 bump, caches went from `[gst-103-v1]` to `[gst-103-v2]` |

The worker's own computation is about 2× slower than the main thread's in headless Edge, likely because the browser runs background threads at lower priority. That cost buys a page that never freezes: 7 ms frames versus a 625 ms freeze.

## 7. Evidence screenshots (brief, section 4)

| Brief item | Screenshot(s) |
| :--- | :--- |
| a. Local Storage, Session Storage, IndexedDB `gst_103` v2 with indexes | **Take in DevTools → Application** (see the checklist below). Supporting app shots: `01-migration-v1-banner.png`, `02-migration-v2-toast.png`, `09-settings.png` |
| b. Service worker activated; cache before/after the v2 bump | `04-offline-panel-cache-v1.png`, `25-cache-v2-old-deleted.png`, plus DevTools → Application → Service Workers / Cache Storage |
| c. Offline reload and a new entry saved | `21-offline-entry-saved.png`, `22-offline-entries-list.png`, `23-offline-canvas-updated.png`, `24-back-online-synced.png`, plus DevTools Network "Offline" |
| d. Worker progress mid-run; worker vs main timing for P3 records | `11-worker-progress-mid-run.png`, `12-worker-vs-main-timing.png` |
| e. Geolocation permission-denied message | `20-geolocation-permission-denied.png` |
| f. Canvas with P1 results highlighted | `13-alerts-and-canvas.png`, `14-canvas-hover-tooltip.png`, `16-exported-canvas.png`, `17-mobile-canvas-dpr.png` |
| Responsive layout | `27`–`31` (phone 390 px), `32`–`33` (tablet 820 px), `26-full-page-desktop.png` |

**Screenshots that must be taken by hand in DevTools** (a headless browser cannot capture the DevTools window):

1. Application → **Local Storage** → `gst_103.settings` (the JSON object).
2. Application → **Session Storage** → `gst_103.draft` and `gst_103.tab`.
3. Application → **IndexedDB** → `gst_103` → `entries` showing **version 2** and the indexes `timestamp`, `category`, `syncState`.
4. Application → **Service Workers** showing "activated and is running".
5. Application → **Cache Storage** showing `gst-103-v1`. To get it back, change `CACHE_VERSION` in `service-worker.js` to `'v1'` and reload twice. Then change it back to `'v2'`, reload twice, and capture `gst-103-v2` alone.
6. Network → **Offline** checked, page reloaded, a new entry saved.

## 8. Reflection and AI use

- Notes on the real problems found while building this, with the messages seen, are in [docs/REFLECTION-NOTES.md](docs/REFLECTION-NOTES.md). The 300–400-word reflection itself must be written by the student.
- An AI-use declaration template is in [docs/AI-USE.md](docs/AI-USE.md).
