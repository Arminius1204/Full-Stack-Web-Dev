/* Ledgerleaf Field Companion – P1 analysis (pure function, no DOM).
   P1: 103 mod 3 = 1 → ROLLING STATISTICS of the numeric field (bill amount) over a window of
   W = 3 + (103 mod 5) = 6 entries, in time order: moving average, minimum and maximum.

   On top of the required statistics the analysis also computes:
   - a bootstrap 90 % confidence band for each moving average (B resamples per window),
     which is what makes this a genuinely heavy job for 5,300+ entries;
   - spike flags: a bill more than spikePct % above the average of the previous W bills
     of the same GST category;
   - e-way bill alerts: bill + GST above the e-way limit (₹50,000 by default);
   - the same rolling statistics per GST category.
   It is imported by worker.js (background thread) and by app.js (main-thread comparison). */
import { CATEGORIES } from './domain.js';

export function analyse(entries, settings, onProgress) {
  const t0 = performance.now();
  const W = settings.windowSize, B = settings.bootstrap;
  const spikeFactor = 1 + settings.spikePct / 100;
  const eWay = settings.eWayLimit;
  const n = entries.length;

  // entries arrive in timestamp order from the index; sort defensively (stable)
  const rows = entries.slice().sort((a, b) => a.timestamp - b.timestamp);
  const amt = new Float64Array(n);
  for (let i = 0; i < n; i++) amt[i] = Number(rows[i].billAmount) || 0;

  const ma = new Float64Array(n), mn = new Float64Array(n), mx = new Float64Array(n);
  const lo = new Float64Array(n), hi = new Float64Array(n);
  const spike = new Uint8Array(n);

  const cats = new Map(CATEGORIES.map((c) => [c.key, {
    key: c.key, label: c.label, rate: c.rate, count: 0, amount: 0, gst: 0, spikes: 0, eway: 0,
    window: [], ma: 0, min: 0, max: 0
  }]));

  // deterministic RNG (seeded with R) so the same data gives the same band
  let seed = 103;
  const rand = () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const boot = new Float64Array(B);
  const loIdx = Math.floor(0.05 * B), hiIdx = Math.max(loIdx, Math.ceil(0.95 * B) - 1);

  const spikeIds = [], spikeList = [], ewayList = [];
  let pendingLoc = 0, total = 0, totalGst = 0;
  let nextReport = 0.1;

  for (let i = 0; i < n; i++) {
    const a = amt[i];
    const e = rows[i];

    // ---- rolling window of the last W entries (inclusive) ----
    const start = i - W + 1 < 0 ? 0 : i - W + 1;
    const len = i - start + 1;
    let sum = 0, min = Infinity, max = -Infinity;
    for (let k = start; k <= i; k++) { const v = amt[k]; sum += v; if (v < min) min = v; if (v > max) max = v; }
    ma[i] = sum / len; mn[i] = min; mx[i] = max;

    // ---- bootstrap band for the moving average ----
    for (let b = 0; b < B; b++) {
      let s = 0;
      for (let k = 0; k < len; k++) s += amt[start + ((rand() * len) | 0)];
      boot[b] = s / len;
    }
    boot.sort();
    lo[i] = boot[loIdx]; hi[i] = boot[hiIdx];

    // ---- per category ----
    const c = cats.get(e.category);
    const gst = e.gstAmount != null ? Number(e.gstAmount) : a * (c ? c.rate : 0) / 100;
    if (c) {
      // spike: compare with the previous W bills of the SAME category (a dairy bill is not
      // a spike just because the bill before it was for electricals)
      if (c.window.length >= 3) {
        let ps = 0;
        for (let k = 0; k < c.window.length; k++) ps += c.window[k];
        const prevAvg = ps / c.window.length;
        if (a > prevAvg * spikeFactor) {
          spike[i] = 1; c.spikes++;
          spikeIds.push(e.id);
          spikeList.push({ id: e.id, shop: e.shopName, amount: a, avg: prevAvg, t: e.timestamp, category: e.category });
        }
      }
      c.count++; c.amount += a; c.gst += gst;
      c.window.push(a); if (c.window.length > W) c.window.shift();
    }
    total += a; totalGst += gst;
    if (a + gst > eWay) {
      if (c) c.eway++;
      ewayList.push({ id: e.id, shop: e.shopName, total: a + gst, t: e.timestamp, category: e.category });
    }
    if (e.lat == null) pendingLoc++;

    if (onProgress && n > 0 && (i + 1) / n >= nextReport) {
      onProgress(Math.min(100, Math.round(((i + 1) / n) * 100)), i + 1);
      nextReport += 0.1;
    }
  }

  for (const c of cats.values()) {
    if (c.window.length) {
      c.ma = c.window.reduce((s, v) => s + v, 0) / c.window.length;
      c.min = Math.min(...c.window); c.max = Math.max(...c.window);
    }
    delete c.window;
  }

  const P = Math.min(n, settings.stripPoints);
  const strip = [];
  for (let i = n - P; i < n; i++) {
    strip.push({ id: rows[i].id, t: rows[i].timestamp, a: amt[i], ma: ma[i], mn: mn[i], mx: mx[i], lo: lo[i], hi: hi[i], spike: spike[i], cat: rows[i].category, shop: rows[i].shopName });
  }

  return {
    n, W, B, spikePct: settings.spikePct, eWayLimit: eWay,
    total, totalGst, pendingLoc,
    latest: n ? { ma: ma[n - 1], min: mn[n - 1], max: mx[n - 1], lo: lo[n - 1], hi: hi[n - 1] } : null,
    categories: [...cats.values()],
    strip,
    spikeIds,
    spikes: spikeIds.length,
    eway: ewayList.length,
    spikeList: spikeList.slice(-8).reverse(),
    ewayList: ewayList.slice(-8).reverse(),
    analyseMs: performance.now() - t0
  };
}
