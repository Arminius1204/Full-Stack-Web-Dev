/* Ledgerleaf Field Companion – tiny static server for http://localhost (no dependencies).
   Usage: node server.js            → http://localhost:5503
          PORT=8080 node server.js  → another port
   Service Workers and Geolocation need a secure context; localhost counts as one. */
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 5503;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json'
};

function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return;
  }
  const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
  if (p.endsWith('service-worker.js')) headers['Service-Worker-Allowed'] = '/';
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

// ---- /api/sync: a stand-in "head office" that receives queued entries ----
const DATA_DIR = path.join(ROOT, 'data');
const SYNC_FILE = path.join(DATA_DIR, 'synced.json');

function readSynced() {
  try { return JSON.parse(fs.readFileSync(SYNC_FILE, 'utf8')); } catch (_) { return []; }
}

function handleSync(req, res) {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET') { const all = readSynced(); send(200, { count: all.length, last: all.slice(-5) }); return; }
  if (req.method !== 'POST') { send(405, { error: 'Use POST' }); return; }
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 5e6) req.destroy(); });
  req.on('end', () => {
    try {
      const { entries } = JSON.parse(body || '{}');
      if (!Array.isArray(entries)) { send(400, { error: 'entries must be an array' }); return; }
      const bad = entries.find((e) => typeof e.id !== 'number' || typeof e.billAmount !== 'number' || !e.shopName);
      if (bad) { send(422, { error: 'Invalid entry', id: bad.id }); return; }
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const all = readSynced();
      const known = new Map(all.map((e) => [e.id, e]));
      entries.forEach((e) => known.set(e.id, { ...e, receivedAt: new Date().toISOString() }));
      fs.writeFileSync(SYNC_FILE, JSON.stringify([...known.values()], null, 1));
      send(200, { ok: true, received: entries.length, ids: entries.map((e) => e.id), total: known.size });
    } catch (err) { send(400, { error: 'Bad JSON: ' + err.message }); }
  });
}

const server = http.createServer((req, res) => {
  if (new URL(req.url, 'http://x').pathname === '/api/sync') { handleSync(req, res); return; }
  serveStatic(req, res);
});

server.listen(PORT, () => console.log(`Field Companion running at http://localhost:${PORT}`));
