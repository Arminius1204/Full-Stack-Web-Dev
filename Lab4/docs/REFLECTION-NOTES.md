# Notes for the reflection (raw material, not the reflection itself)

The brief asks for a 300–400-word reflection **in your own words**: at least three things that broke, the exact Console message for each, what you tried, and the fix. Below is what actually broke while this app was built. Use it as a starting point, reproduce each problem yourself (the steps are given), and copy the messages from **your** Console. Graders check the viva against the reflection.

## 1. A newer filter result was overwritten by an older one (race condition)
- **Symptom:** choosing "All dates" and then the category "Electricals" quickly left the list showing *all* entries. The query line read `Query: timestamp index · all entries · 5,302 matches`, even though Electricals was selected.
- **Console:** nothing. No error, just wrong output, which made it harder to find.
- **Cause:** each change called `renderEntries()`, which opens an IndexedDB cursor. The "all entries" scan walks 5,302 records and finished *after* the faster category-index scan, so it painted last.
- **Fix:** a request counter (`list.seq`); a result is drawn only if no newer query has started. Commit "Fix list query race…".
- **To reproduce:** remove the two `seq` lines in `renderEntries` in `app.js`, generate test data, then change the date select and the category select within half a second.

## 2. Tracking stopped for good after one lost fix
- **Symptom:** with "Start tracking" on, moving the emulated location made the button flip back to "Start tracking" and the panel said **"Position unavailable"**.
- **Console / API:** the `watchPosition` error callback received `GeolocationPositionError` with `code: 2` (POSITION_UNAVAILABLE). Check the exact `message` text in your browser.
- **Cause:** the error handler treated every error as fatal and called `clearWatch`. A rep walking under a flyover would lose tracking the same way.
- **Fix:** keep watching on codes 2 and 3 (show "signal lost"); stop only on code 1, PERMISSION_DENIED.

## 3. A quarter of all bills were flagged as "spikes"
- **Symptom:** the first analysis flagged **1,251 of 5,300** bills (24%).
- **Cause:** one rolling window mixed every category. An electricals bill (~₹12,000) after a few dairy bills (~₹2,500) always looked like a spike.
- **Fix:** compare each bill with the previous W bills **of the same category** and raise the default threshold to 100%. Result: 371 of 5,300 flagged (about 7%), close to the roughly 3% bulk orders the generator inserts plus natural variation. The required overall moving average, min and max are unchanged.

## 4. The worker looked "janky" in one measurement
- **Symptom:** one automated run reported the worker's longest page frame as **111 ms** (other runs: 7–63 ms).
- **Cause:** the test took a full-page screenshot during that run. `Page.captureScreenshot` with `captureBeyondViewport` stalls the renderer, so the stall came from the measuring tool, not the worker.
- **Fix:** take the progress-bar screenshot in one run and do the timing in a separate run. Lesson: make sure the tool isn't affecting what it measures.

## 5. Garbled characters in the exported diagram
- **Symptom:** the rendered PNG showed `Â·` instead of `·`, `â†'` instead of `→` and `â‚¹` instead of `₹`.
- **Cause:** the SVG was wrapped in an HTML page without `<meta charset="utf-8">`, so the UTF-8 bytes were read as Windows-1252.
- **Fix:** add the charset meta tag.

## Other things worth mentioning
- **Worker slower than the main thread in raw time** (1,400 ms vs 616 ms in headless Edge), but the page never froze (7 ms vs 625 ms frames). The likely reason is that background threads run at lower priority. Say what *you* measure on your laptop.
- **Cache-first while developing:** after editing `app.js`, the old file kept loading because the Service Worker served it from cache. Use DevTools → Application → Service Workers → "Update on reload" while coding, or bump the cache version.
