/* Ledgerleaf Field Companion – Service Worker
   P5: cache name gst-<R>-v<N> with R = 103.
   install  → pre-cache the app shell (every file the page needs, worker.js included)
   activate → delete every older gst-103-* cache, then take control of open pages
   fetch    → app shell cache-first, Google Fonts stale-while-revalidate, /api/* network only */
const CACHE_VERSION = 'v2'; // bumped from v1: activate deletes gst-103-v1
const CACHE_NAME = `gst-103-${CACHE_VERSION}`;

const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/ui.js',
  './js/domain.js',
  './js/settings.js',
  './js/session.js',
  './js/geo.js',
  './js/db.js',
  './js/testdata.js',
  './js/analysis.js',
  './js/chart.js',
  './js/sync.js',
  './worker.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL);
    await self.skipWaiting(); // activate the new version on the next load
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const old = keys.filter((k) => k.startsWith('gst-103-') && k !== CACHE_NAME);
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
    const clients = await self.clients.matchAll({ type: 'window' });
    clients.forEach((c) => c.postMessage({ type: 'sw-activated', cache: CACHE_NAME, deleted: old }));
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'cache-name') event.source && event.source.postMessage({ type: 'cache-name', cache: CACHE_NAME });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;                 // POST /api/sync goes straight to the network
  const url = new URL(req.url);

  if (url.origin === self.location.origin && url.pathname.includes('/api/')) return; // never cache API calls

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(staleWhileRevalidate(req));
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match('./index.html');
      if (cached) return cached;
      try { return await fetch(req); } catch (_) { return new Response('<h1>Offline</h1><p>Open the app once while online.</p>', { headers: { 'Content-Type': 'text/html' } }); }
    })());
    return;
  }

  event.respondWith(cacheFirst(req));
});

async function cacheFirst(req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req, { ignoreSearch: true });
  if (cached) return cached;
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    return new Response('', { status: 504, statusText: 'Offline and not cached' });
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req);
  const network = fetch(req).then((res) => {
    if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
    return res;
  }).catch(() => cached);
  return cached || network;
}
