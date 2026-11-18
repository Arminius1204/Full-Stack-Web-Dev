# Ledgerleaf: GST invoicing for small businesses

**Full Stack Web Development, Classwork: Web APIs application**

Ledgerleaf is a browser app for small Indian shop owners (kirana stores, hardware shops, small traders). They can make GST tax invoices, keep an offline ledger of bills and analyse a year of GSTR-1 figures. It uses plain HTML, CSS and JavaScript, with no framework, build step or server-side code. All data stays in the browser.

It uses five Web APIs, each for a real job in the invoicing workflow:

| Web API | What it does in Ledgerleaf |
| :--- | :--- |
| **Local Storage** | Business profile (name, GSTIN, state, invoice prefix and running number), theme, animation and number-format preferences, saved location, last visit, and a summary of the last GSTR-1 analysis |
| **Session Storage** | The invoice you are currently typing (draft), a tab ID, an activity log for this tab, invoices opened in this tab, the last section you viewed, and the last report computed in this tab |
| **IndexedDB** | The invoice ledger: database `ledgerleaf`, store `invoices`, with indexes on number (unique), date, status and customer. Add, retrieve, update (edit, mark paid) and delete, plus undo after a delete |
| **Geolocation** | Detects the shop's state from the device's coordinates, which decides between **CGST + SGST** (same state) and **IGST** (other state). Also sets the place of supply for counter sales and stores a location tag on each saved invoice |
| **Web Workers** | GSTR-1 bulk analyser. It works through up to 1,000,000 bills (about 4 million line items), computes a SHA-256 e-invoice IRN for each bill, checks GSTIN checksums, finds duplicate numbers, and builds rate-wise, HSN, state and monthly summaries, all off the main thread |

---

## 1. Running it

| Method | Notes |
| :--- | :--- |
| `npx serve .` or VS Code **Live Server**, then open the URL (recommended) | Everything works. `localhost` is a secure context, so Geolocation is allowed. |
| Double-click `index.html` (`file://`) | Works too. Browsers block `new Worker('js/gst-worker.js')` on `file://`, so the app builds the same worker code into a **Blob worker** instead (see section 4.5). Some browsers refuse Geolocation on `file://`, and the app shows that as a handled error. |
| `node tests/run-tests.js` | Runs all five test cases automatically in headless Edge and saves screenshots (section 6). |

### Things to try
1. **Business**: enter a name, click **Detect my state** and allow location. Your state is filled in and saved. Close the browser, reopen it, and it's still there.
2. **New invoice**: type *Copper wire roll* (HSN, rate and price fill in), then enter a GSTIN from another state, e.g. Maharashtra `27…`. The supply pill switches to **Inter-state · IGST** and the totals change.
3. Refresh the page: the draft is restored. Open a **second tab**: it starts with a blank draft but the same profile and ledger.
4. **Ledger**: add 12 sample bills, search, filter, open an invoice (Print / PDF), click a status badge to mark it paid, edit, then delete and undo.
5. **GSTR-1 lab**: choose 1M bills and click **Analyse in worker**. Type in the box and click the counter while it runs, and the FPS stays at 60. Then try **Run on main thread** to see the page freeze.

---

## 2. Files

```
Classwork/
├── index.html            Page shell: hero, 5 sections, 2 dialogs
├── css/styles.css        Design tokens (light/dark), animations, responsive layout, print stylesheet
├── assets/leaf.svg       Favicon
├── js/
│   ├── util.js           Money in paise, GST calculation, GSTIN checksum, state codes, amount in words
│   ├── store.js          Local Storage and Session Storage wrappers with error handling and fallback; profile, prefs, tab identity
│   ├── db.js             IndexedDB wrapper (promise-based CRUD) plus an in-memory fallback with the same API
│   ├── geo.js            Geolocation, offline coordinates→state lookup, Permissions API status
│   ├── gst-worker.js     gstAnalyse() and the worker entry point (pure-JS SHA-256 included)
│   ├── motion.js         Preloader, split-text reveals, scroll reveals, count-ups, magnetic buttons, parallax
│   └── app.js            Controller: wires the APIs together and renders the UI
├── tests/
│   ├── run-tests.js      Automated test run over the Chrome DevTools Protocol (headless Edge)
│   └── test-results.json Output of the last run
└── screenshots/          23 screenshots produced by the test run
```

All scripts are classic `<script>` files (no ES modules), so the app also runs from `file://`, where module scripts are blocked by CORS.

---

## 3. How the APIs work together (Task 2.1)

```
             ┌──────────────┐  state code   ┌─────────────────┐  tax type   ┌────────────────────┐
 Geolocation │ coordinates  ├──────────────►│ Local Storage   ├────────────►│ Session Storage    │
             │ → GST state  │               │ profile.state   │             │ draft invoice      │
             └──────┬───────┘               └─────────────────┘             │ CGST+SGST / IGST   │
                    │ location tag                                          └─────────┬──────────┘
                    ▼                                                                 │ Save
             ┌─────────────────────────────────────────────────────────────────────────▼──┐
             │ IndexedDB  ledgerleaf → invoices   (add / get / put / delete)              │
             └──────────────────────────────┬─────────────────────────────────────────────┘
                                            │ all invoices posted to worker
                                            ▼
             ┌──────────────────────────────────────┐   full report    ┌─────────────────┐
             │ Web Worker  gstAnalyse()             ├─────────────────►│ Session Storage │
             │ IRN hashes, GSTIN checks, summaries  │   summary        ├─────────────────┤
             └──────────────────────────────────────┘ ────────────────►│ Local Storage   │
                                                                       └─────────────────┘
```

1. **Geolocation → Local Storage → Session Storage**: the detected state is saved as the business state, and the draft invoice compares it with the place of supply to choose CGST + SGST or IGST.
2. **Session Storage → Local Storage → IndexedDB**: when a draft is saved, it gets the next invoice number from the profile counter (Local Storage). The record goes into IndexedDB, the counter is incremented and the draft is cleared.
3. **IndexedDB → Web Worker → Session/Local Storage**: the analyser receives every ledger invoice plus generated history. The full report is cached for this tab, and a short summary ("last analysed …") is kept across browser restarts.
4. **IndexedDB → Session Storage**: customer names already in the ledger appear as suggestions in the draft, and picking one fills in the GSTIN.
5. **Cross-tab**: the `storage` event pushes profile and preference changes to other open tabs. A `BroadcastChannel` tells other tabs to reload the ledger after an IndexedDB change.

---

## 4. Implementation notes

### 4.1 Local Storage (`store.js`)
- All keys are prefixed `ll.` and stored as JSON. `get(key, fallback)` returns the fallback if the value is missing or the JSON is corrupt.
- At startup the wrapper writes and removes a probe key. If that throws (private mode, site data blocked), the store switches to an in-memory `Map` and the UI shows a banner saying data will be lost when the page closes.
- `QuotaExceededError` is caught on every write. The value is kept in memory for this page and an `ll:storage-error` event shows a toast and a banner.
- An inline script in `<head>` reads `ll.prefs` before first paint, so the saved dark theme or reduced motion applies without a flash.
- On load the app retrieves everything automatically: profile form, saved location ("Karnataka · saved 2 days ago"), "Welcome back, *business* · last visit …", visit count and last report summary.

### 4.2 Session Storage
- On first load each tab gets an ID (`TAB-XXXXXX`) and a start time. A reload keeps the ID and increments `reloads`, which is how the **This tab** panel tells "new tab" from "restored after reload".
- The draft invoice is saved on every input (debounced to 180 ms) and restored on reload, with a "Draft restored" toast.
- The activity log (last 40 actions), the invoices viewed, the last visible section, the chosen dataset size and the last computed report all live here, so a second tab has none of them.
- Note: Chrome's **Duplicate tab** copies Session Storage. A tab opened with a link or a new URL starts empty, as the specification says.

### 4.3 IndexedDB (`db.js`)
- `indexedDB.open('ledgerleaf', 1)` creates the `invoices` store in `onupgradeneeded` (keyPath `id`, autoIncrement) with the indexes listed above.
- `add`, `get`, `getAll` (newest first through the `date` index), `put` (merges with the existing record and sets `updatedAt`), `remove`, `restore` (used by undo), `count` and `clear`. Each request is wrapped in a Promise.
- DOMExceptions are translated into plain messages: `ConstraintError` → "An invoice with this number already exists", `QuotaExceededError`, `NotFoundError` (deleted in another tab), `VersionError`. `onblocked` and `onversionchange` are handled too.
- If IndexedDB is missing or fails to open, a `MemoryStore` with the same API is used. The ledger keeps working, with a warning banner.
- A stored record holds the number, date, customer (name, GSTIN, state), supplier snapshot, supply type, B2B/B2C, items, totals in paise, status, notes, location tag, `createdAt` and `updatedAt`.

### 4.4 Geolocation (`geo.js`)
- `navigator.geolocation.getCurrentPosition` with a 12 s timeout and a 5 min `maximumAge`.
- Coordinates are matched to a GST state code offline, with no map API: the app finds the nearest of 171 anchor towns (capitals and major cities of every state and UT) by haversine distance. Points outside India's bounding box, or more than 450 km from any anchor, are reported as "Outside India?". The match is approximate near state borders, so the state can always be changed by hand. If the GSTIN is registered in a different state, the GSTIN state wins and the user gets a warning.
- **Error handling:** `PERMISSION_DENIED` → explains how to re-allow it from the address bar and highlights the manual state picker. `POSITION_UNAVAILABLE` and `TIMEOUT` → retry advice. Missing API and insecure context are handled too. The Permissions API shows a live `permission: granted | denied | prompt` chip that updates when the user changes the setting.

### 4.5 Web Workers (`gst-worker.js`)
- `gstAnalyse(opts, onProgress)` is self-contained. Its RNG, SHA-256, GSTIN checksum and catalogue all live inside the function, so the same source serves three purposes:
  1. a real worker (`new Worker('js/gst-worker.js')`), where the last line wires up `onmessage`;
  2. a **Blob worker** built from `gstAnalyse.toString()` when the page is on `file://` or the script URL fails to load;
  3. a direct call on the main thread for the "freezes" comparison.
- For each bill it computes an IRN = SHA-256(supplier GSTIN + FY + "INV" + number), as in GST e-invoicing. The SHA-256 is written in pure JS and checked against Node's `crypto`. It then validates the customer GSTIN checksum, detects duplicate numbers and aggregates taxable value and tax by rate, HSN, place of supply and month. CGST/SGST/IGST is decided from the place of supply.
- Progress is posted about 50 times per run. **Cancel** calls `worker.terminate()`. `onerror` falls back to the Blob worker once, then reports the error.
- An FPS meter driven by `requestAnimationFrame`, a typing box and a click counter show whether the main thread is free.

### 4.6 GST logic (`util.js`)
- Money is held in integer **paise** to avoid floating-point errors. Intra-state tax is split as CGST = ⌊tax/2⌋ and SGST = the remainder, so the two always add up to the tax. The total is rounded to the nearest rupee and the round-off is shown.
- GSTIN check: 15 characters, format regex, known state code, and the official mod-36 check character.
- Slabs: 0, 3, 5, 18 and 40 % (rates after the September 2025 rationalisation, with 3 % for gold).
- Before saving, **Invoice Guard** checks for: missing profile or state, duplicate invoice number, future date, missing customer, invalid GSTIN, a GSTIN state that differs from the place of supply, the customer GSTIN matching your own, no priced items, and malformed HSN codes.

---

## 5. Requirements checklist (Task 2)

| Requirement | Where |
| :--- | :--- |
| Interaction of at least three APIs | Section 3: five chains, using all five APIs |
| Automatic retrieval of stored data | Profile, preferences, saved location, welcome line, draft, ledger, statistics and last report all load on page open |
| Denied permissions | Geolocation denied, unavailable, timed out, unsupported or insecure, with the manual state picker as fallback (TC4) |
| Unavailable data | Empty-ledger and no-search-results states, "No analysis yet", "Location not detected yet", missing profile prompts in Invoice Guard |
| Storage errors | Blocked Local or Session Storage → memory fallback and banner; quota errors → toast and banner; corrupt JSON → defaults; IndexedDB missing or blocked → memory store and banner; DB constraint and not-found errors → readable toasts |
| Responsive | Fluid type with `clamp()`, grid layouts that collapse at 1100/960/760/480 px, a burger menu, invoice item rows that become cards, and ledger rows that become cards on phones (screenshots 17–21) |
| Real application feature | GST invoices with correct CGST/SGST/IGST, GSTIN validation, amount in words, printable invoice, payment status, GSTR-1 style summaries with IRN hashing |

### Design
The design takes inspiration from the reference site's style, using an earthy palette and lively motion. Colours are cream paper `#f4eee0`, deep forest `#173326`, moss `#4f7a3a`, lime `#c6e35a` and berry `#d4553a`. Fonts are Fraunces (display serif) and Outfit (body). The animations are a curtain preloader, word-by-word headline reveals, staggered scroll reveals, a tilted marquee, morphing blobs, swaying leaves with mouse parallax, magnetic buttons with a fill-sweep hover, wavy section dividers, count-up statistics and a scroll progress bar. A light/dark theme and an animations on/off switch are saved in Local Storage, and `prefers-reduced-motion` is respected.

---

## 6. Test results (Task 3)

Run with `node tests/run-tests.js`. The script serves the folder on `http://localhost:5501` and drives headless Microsoft Edge through the Chrome DevTools Protocol. It uses `Emulation.setGeolocationOverride` to place the browser in Bengaluru, `Browser.setPermission` to deny location, real separate tabs, and `Browser.close` followed by a relaunch on the same profile for the restart test. The full output is in [tests/test-results.json](tests/test-results.json).

**Result: 5 / 5 test cases passed.**

| # | Test case | Steps | Result |
| :--- | :--- | :--- | :--- |
| TC1 | Close and reopen the browser | Save the profile, preferences and 13 invoices, close the whole browser, relaunch on the same profile | ✅ Business name, state (29), "short amounts" preference, saved location and all 13 invoices came back. The welcome line read "Welcome back, Sharma General Stores". The tab got a **new** session ID and an empty draft, as expected for Session Storage. |
| TC2 | Two tabs | Type a draft in tab A and reload it, open tab B, compare, then change the phone number in tab B | ✅ Tab A kept the same ID after reload (`reloads: 1`) and restored its draft. Tab B had a different ID and an empty draft, but the same business name and the same 13 ledger rows. Tab A picked up tab B's phone change straight away through the `storage` event. |
| TC3 | IndexedDB CRUD | Add a B2B invoice, add a B2C invoice and 12 samples, open one, mark it paid, edit it, delete one | ✅ Count went 0 → 1 → 14 → 13. Status went unpaid → paid. Editing the quantity raised the total from ₹11,092 to ₹13,688. The deleted record was gone from the store. Inter-state showed IGST ₹1,692; intra-state showed CGST ₹32 + SGST ₹32. |
| TC4 | Deny location | Set the permission to denied, click **Detect my state** and the invoice location button | ✅ Showed "Location permission denied" with recovery steps, the chip changed to `permission: denied`, the state picker was highlighted, the saved state (Karnataka) was kept, and the invoice hint read "Location permission denied. Pick the state from the list." |
| TC5 | Large dataset in a Web Worker | 1,000,000 bills (4,000,557 line items, 1M SHA-256 IRNs). Every 100 ms: type a character, click a button, read the FPS | ✅ Finished in about **2.9 s** in the background. The page answered **26 of 26** probes (average round trip 1 ms, worst 6 ms), FPS never dropped below **60**, and the longest frame was 42 ms. For comparison, 250k bills **on the main thread** froze the page for about **0.7 s** (longest frame ≈ 700 ms; a DevTools probe waited 615 ms). |

Timings come from the last run on the development laptop and will vary from machine to machine.

---

## 7. Screenshots

| | |
| :--- | :--- |
| ![Hero (dark, OS theme)](screenshots/01-hero-desktop.png) Hero (follows OS dark theme) | ![Profile + geolocation](screenshots/02-profile-geolocation.png) Profile saved, location detected |
| ![Invoice editor IGST](screenshots/03-invoice-editor-igst.png) Inter-state invoice with IGST | ![Ledger](screenshots/04-ledger-indexeddb.png) IndexedDB ledger |
| ![Invoice dialog](screenshots/05-invoice-dialog.png) Retrieved invoice (printable) | ![Edit](screenshots/06-edit-invoice.png) Update: editing a saved invoice |
| ![Delete](screenshots/07-delete-confirm.png) Delete confirmation | ![Tab A](screenshots/08-session-tab-A.png) Tab A after reload |
| ![Tab B](screenshots/09-session-tab-B.png) Tab B: new ID, empty session | ![Denied](screenshots/10-geolocation-denied.png) Location permission denied |
| ![Worker running](screenshots/11-worker-running.png) Worker running, page responsive | ![Report](screenshots/12-worker-report.png) GSTR-1 summary |
| ![Main thread](screenshots/13-main-thread-compare.png) Main-thread comparison | ![Full page](screenshots/14-full-page-desktop.png) Full page (light) |
| ![Dark hero](screenshots/15-hero-dark.png) Dark theme | ![Dark invoice](screenshots/16-invoice-dark.png) Dark invoice editor |
| ![Mobile hero](screenshots/17-mobile-hero.png) Mobile 390 px | ![Mobile menu](screenshots/18-mobile-menu.png) Mobile menu |
| ![Mobile invoice](screenshots/19-mobile-invoice.png) Mobile invoice (rows become cards) | ![Mobile ledger](screenshots/20-mobile-ledger.png) Mobile ledger cards |
| ![Tablet](screenshots/21-tablet-profile.png) Tablet 820 px | ![After restart](screenshots/22-after-browser-restart.png) After browser restart |
| ![After restart profile](screenshots/23-after-restart-profile.png) Profile restored after restart | |

---

*GST rates and rules are simplified for a classroom project. Check them against the latest CBIC notifications before using them for real filings.*
