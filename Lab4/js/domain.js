/* Ledgerleaf Field Companion – domain constants shared by the page and the worker. */

export const R = 103;                       // last three digits of register number 2340103
export const DB_NAME = `gst_${R}`;          // P4
export const LS_KEY = `gst_${R}.settings`;  // Local Storage settings object
export const SS_PREFIX = `gst_${R}.`;       // Session Storage keys

// Categorical field: the GST category of the goods sold at the shop.
export const CATEGORIES = [
  { key: 'groceries', label: 'Groceries & staples', rate: 5 },
  { key: 'dairy', label: 'Dairy & fresh', rate: 0 },
  { key: 'personal', label: 'Personal care', rate: 18 },
  { key: 'electricals', label: 'Electricals', rate: 18 },
  { key: 'apparel', label: 'Apparel & footwear', rate: 5 },
  { key: 'sin', label: 'Tobacco & aerated', rate: 40 }
];
export const CAT = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));

export const PALETTES = {
  leaf: ['#4f7a3a', '#c6e35a', '#2f6f73', '#e3a83b', '#8a6bbd', '#d4553a'],
  contrast: ['#0072B2', '#E69F00', '#009E73', '#F0E442', '#CC79A7', '#D55E00'], // Okabe–Ito, colour-blind safe
  warm: ['#b5442c', '#e3a83b', '#7a4e2d', '#d97b5b', '#9c6b98', '#5e7f3a']
};

/** GST on a taxable amount in rupees, rounded to paise. */
export function gstFor(amount, catKey) {
  const rate = (CAT[catKey] || { rate: 0 }).rate;
  return Math.round(Number(amount) * rate) / 100;
}
