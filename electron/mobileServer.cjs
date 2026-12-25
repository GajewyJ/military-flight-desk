'use strict';

/**
 * The server of the mobile page: a phone on the same network opens the address (or scans its QR code) and gets a page with
 * a moving map, the live numbers and the next waypoints. It is read-only: the app puts the plan and about one snapshot a
 * second in, the phone only receives them (server-sent events). Nothing the phone sends changes anything.
 *
 * - Off until started from the app; then it listens on all network interfaces of the PC (a phone must reach it).
 * - A random key is part of the address (and so of the QR code); the page and the data are only given with it. The key is
 *   kept between starts so a bookmark keeps working; a new key can be made, which also drops the phones that are connected.
 * - Files are only served from the folder of the app's web build, never anything else, and never the desktop page.
 * The modules (http, fs, path, os) are passed in so the server can be tested.
 */

const crypto = require('crypto');

const DEFAULT_PORT = 8787;
const MAX_PORT_TRIES = 20;
const MAX_CLIENTS = 8;
const KEEPALIVE_MS = 15000;
/** The plan and the snapshots are small; anything bigger is not from the app and is not passed on (bytes). */
const MAX_PAYLOAD = 1500000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

/** The IPv4 addresses a phone could use, the likeliest first: home networks (192.168), then 10.x, then 172.16-31, then others. */
function rankAddresses(interfaces) {
  const rank = (a) => (a.startsWith('192.168.') ? 0 : a.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : 3);
  const out = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    for (const i of list || []) {
      const family = typeof i.family === 'string' ? i.family : i.family === 4 ? 'IPv4' : 'IPv6';
      if (family !== 'IPv4' || i.internal || !i.address || i.address.startsWith('169.254.')) continue;
      out.push({ address: i.address, name });
    }
  }
  return out.sort((a, b) => rank(a.address) - rank(b.address));
}

function createMobileServer({ http, fs, path, os, staticDir, loadToken, saveToken, onChange = () => {}, log = () => {} }) {
  let server = null;
  let port = 0;
  let token = null;
  let planJson = null;
  let stateJson = null;
  let keepAlive = null;
  const clients = new Set();

  const makeToken = () => crypto.randomBytes(16).toString('hex');

  function getToken() {
    if (!token) {
      const saved = loadToken && loadToken();
      token = typeof saved === 'string' && /^[0-9a-f]{32}$/.test(saved) ? saved : makeToken();
      if (token !== saved && saveToken) saveToken(token);
    }
    return token;
  }

  function keyOk(given) {
    if (typeof given !== 'string') return false;
    const a = Buffer.from(given);
    const b = Buffer.from(getToken());
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function addresses() {
    return rankAddresses(os.networkInterfaces());
  }

  function status() {
    const list = addresses();
    return {
      running: server !== null,
      port,
      clients: clients.size,
      addresses: list,
      token: getToken(),
      urls: server ? list.map((a) => ({ ...a, url: `http://${a.address}:${port}/?k=${getToken()}` })) : [],
    };
  }

  const changed = () => onChange(status());

  function send(res, code, body, type = 'text/plain; charset=utf-8', extra = {}) {
    res.writeHead(code, {
      'Content-Type': type,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      ...extra,
    });
    res.end(body);
  }

  function serveFile(res, relative, cache) {
    // Only plain files of the web build: no folders up, no hidden files, only known kinds, never the page of the desktop app
    const clean = relative.replace(/\\/g, '/');
    if (clean.includes('\0') || clean.split('/').some((p) => p === '..' || p.startsWith('.'))) return send(res, 404, 'Not found');
    const ext = path.extname(clean).toLowerCase();
    if (!MIME[ext] || (ext === '.html' && clean !== 'mobile.html')) return send(res, 404, 'Not found');
    const file = path.join(staticDir, clean);
    if (!file.startsWith(path.resolve(staticDir) + path.sep)) return send(res, 404, 'Not found');
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, 'Not found');
      send(res, 200, data, MIME[ext], { 'Cache-Control': cache });
    });
  }

  function sse(res, name, json) {
    res.write(`event: ${name}\ndata: ${json}\n\n`);
  }

  function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      return send(res, 400, 'Bad request');
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400, 'Bad request');
    }

    // The page and the data need the key
    const needsKey = pathname === '/' || pathname === '/mobile.html' || pathname.startsWith('/api/');
    if (needsKey && !keyOk(url.searchParams.get('k'))) return send(res, 403, 'Forbidden: open the address from the QR code of the app.');

    if (pathname === '/' || pathname === '/mobile.html') return serveFile(res, 'mobile.html', 'no-store');

    if (pathname === '/api/plan') {
      if (!planJson) return send(res, 204, '');
      return send(res, 200, planJson, 'application/json; charset=utf-8');
    }

    if (pathname === '/api/stream') {
      if (clients.size >= MAX_CLIENTS) return send(res, 503, 'Too many phones connected');
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'X-Content-Type-Options': 'nosniff',
      });
      res.write('retry: 2000\n\n');
      if (planJson) sse(res, 'plan', planJson);
      if (stateJson) sse(res, 'state', stateJson);
      clients.add(res);
      changed();
      req.on('close', () => {
        if (clients.delete(res)) changed();
      });
      return undefined;
    }

    if (pathname.startsWith('/api/')) return send(res, 404, 'Not found');
    return serveFile(res, pathname.replace(/^\/+/, ''), 'public, max-age=3600');
  }

  function listen(preferred, host, attempt) {
    return new Promise((resolve, reject) => {
      const s = http.createServer(handle);
      s.once('error', (err) => {
        if (err && err.code === 'EADDRINUSE' && preferred !== 0 && attempt < MAX_PORT_TRIES) {
          resolve(listen(preferred + 1, host, attempt + 1));
        } else {
          reject(err);
        }
      });
      s.listen(preferred, host, () => {
        server = s;
        const a = s.address();
        port = a && typeof a === 'object' ? a.port : preferred;
        resolve(status());
      });
    });
  }

  return {
    /** Starts listening (the first free port from `port` up) and returns the status. */
    async start(options = {}) {
      if (server) return status();
      getToken();
      const st = await listen(options.port === undefined ? DEFAULT_PORT : options.port, options.host || '0.0.0.0', 0);
      keepAlive = setInterval(() => {
        for (const c of clients) c.write(': ping\n\n');
      }, KEEPALIVE_MS);
      if (keepAlive.unref) keepAlive.unref();
      log('Mobile server listening on port ' + port);
      changed();
      return st;
    },

    async stop() {
      if (!server) return status();
      clearInterval(keepAlive);
      keepAlive = null;
      for (const c of clients) c.end();
      clients.clear();
      const s = server;
      server = null;
      await new Promise((resolve) => {
        s.close(() => resolve());
        if (s.closeAllConnections) s.closeAllConnections();
      });
      port = 0;
      changed();
      return status();
    },

    status,

    /** Makes a new key: the old address and QR code stop working, and the phones that are connected are dropped. */
    newToken() {
      token = makeToken();
      if (saveToken) saveToken(token);
      for (const c of clients) c.end();
      clients.clear();
      changed();
      return status();
    },

    /** Returns false (and does nothing) for something that is not an object or is far too big. */
    setPlan(plan) {
      const json = plan && typeof plan === 'object' ? JSON.stringify(plan) : undefined;
      if (!json || json.length > MAX_PAYLOAD) return false;
      planJson = json;
      for (const c of clients) sse(c, 'plan', planJson);
      return true;
    },

    setState(state) {
      const json = state && typeof state === 'object' ? JSON.stringify(state) : undefined;
      if (!json || json.length > MAX_PAYLOAD) return false;
      stateJson = json;
      for (const c of clients) sse(c, 'state', stateJson);
      return true;
    },
  };
}

module.exports = { createMobileServer, rankAddresses, DEFAULT_PORT, MAX_CLIENTS, MAX_PAYLOAD };
