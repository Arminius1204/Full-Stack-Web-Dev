/* Ledgerleaf Field Companion – P3 synthetic data generator.
   P3: 5,000 + 100 × (103 mod 50) = 5,300 records, scattered around the rep's real location. */
import { R, CATEGORIES, gstFor } from './domain.js';

export const TEST_COUNT = 5000 + 100 * (R % 50); // 5300

const PREFIX = ['Sri', 'New', 'Royal', 'Balaji', 'Ganesh', 'Lakshmi', 'Om Sai', 'Annapurna', 'Krishna', 'Metro', 'City', 'Janata', 'Patel', 'Sharma', 'Reddy', 'Iyer', 'Kaveri', 'Deccan', 'Shree Ram', 'Vinayaka'];
const SUFFIX = ['Traders', 'Stores', 'Provisions', 'Mart', 'Agencies', 'Enterprises', 'Electricals', 'Supermarket', 'General Store', 'Fancy Store', 'Hardware', 'Textiles'];
const NOTES = [
  'Regular weekly order', 'Asked for 15-day credit', 'Paid by UPI on the spot', 'Wants new stock next visit',
  'Festival season order', 'Owner away, spoke to manager', 'Returned two damaged units', 'Bulk order for wedding',
  'Cash payment', 'Requested GST invoice copy on WhatsApp', 'Price comparison with competitor', 'New shop, first order'
];
// typical taxable bill per category (₹) – a field sale to a small shop
const BASE = { groceries: 6000, dairy: 2500, personal: 4500, electricals: 12000, apparel: 9000, sin: 3500 };
const WEIGHT = { groceries: 0.32, dairy: 0.16, personal: 0.16, electricals: 0.12, apparel: 0.12, sin: 0.12 };

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Build `count` entries within `radiusM` metres of center, spread over the last `days` days. */
export function generateEntries(center, count = TEST_COUNT, { radiusM = 3000, days = 90, seed = Date.now() } = {}) {
  const rand = rng(seed);
  const now = Date.now();
  const shops = Array.from({ length: 160 }, (_, i) => `${PREFIX[i % PREFIX.length]} ${SUFFIX[(i * 7) % SUFFIX.length]}`);
  const cats = CATEGORIES.map((c) => c.key);
  const cum = []; let acc = 0;
  cats.forEach((k) => { acc += WEIGHT[k]; cum.push(acc); });
  const mPerDegLat = 111320, mPerDegLon = 111320 * Math.cos(center.lat * Math.PI / 180);
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const r = radiusM * Math.sqrt(rand()), th = rand() * 2 * Math.PI;     // uniform over a disc
    const lat = center.lat + (r * Math.sin(th)) / mPerDegLat;
    const lon = center.lon + (r * Math.cos(th)) / mPerDegLon;
    const u = rand();
    const category = cats[cum.findIndex((c) => u <= c)] || cats[0];
    // log-normal-ish amount; about 3 % of bills are spikes (bulk orders)
    let amount = BASE[category] * Math.exp((rand() + rand() + rand() - 1.5) * 0.9);
    if (rand() < 0.03) amount *= 3 + rand() * 5;
    amount = Math.round(amount * 100) / 100;
    out[i] = {
      timestamp: now - Math.floor(rand() * days * 86400000),
      lat: +lat.toFixed(6), lon: +lon.toFixed(6), accuracy: 5 + Math.floor(rand() * 35), locationStatus: 'ok',
      shopName: shops[Math.floor(rand() * shops.length)],
      billAmount: amount, category, gstAmount: gstFor(amount, category),
      notes: NOTES[Math.floor(rand() * NOTES.length)],
      syncState: 'local', source: 'test'
    };
  }
  return out;
}
