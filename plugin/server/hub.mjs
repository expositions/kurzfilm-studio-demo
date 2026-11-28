// Local UI server shared by app and plugin: static UI, film files (HTTP range),
// Server-Sent Events for live updates, JSON POST for commands.
//
// Security model (what is and is not protected):
// - Binds to 127.0.0.1 only, so nothing outside this computer can connect.
// - Rejects foreign Host headers (DNS rebinding) and foreign Origins, rejects
//   cross-site requests flagged by the browser (Sec-Fetch-Site) except plain
//   navigations, and only accepts application/json POSTs (forces a CORS
//   preflight, which the Origin check then refuses). Responses carry
//   Cross-Origin-Resource-Policy: same-origin, so other web pages cannot embed
//   films or UI files either. Together this keeps web pages in the user's
//   browser from reading or controlling the studio.
// - Extra POST routes (the plugin's /hook) can require a random per-start token
//   (header X-Kurzfilm-Token). The token is only stored in the 0600 port file.
// - /api/cmd and /events need no token: the UI is a plain page without login.
//   Any local process running as ANY user on this computer can therefore use
//   them (pause/stop/remove films, send messages to agents and, in the app,
//   start paid planning runs). The studio is a single-user desktop tool and
//   offers no protection against other local processes or users.
// - Errors never take the process down: every request is wrapped in try/catch,
//   and only deliberate, user-facing error messages reach the client.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isInside, realish } from './paths.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.json': 'application/json; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml' };
const BASE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN' };
const MAX_BODY = 1e6;
const MAX_SSE_CLIENTS = 50;

const log = (...a) => process.stderr.write(`[kurzfilm-hub] ${a.join(' ')}\n`);

function plain(res, code, text = '') {
  if (res.headersSent) return res.destroy();
  res.writeHead(code, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}
function json(res, code, obj) {
  if (res.headersSent) return res.destroy();
  res.writeHead(code, { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

/** Only deliberate errors (plain Error, no system code) are shown to the user. */
function publicMessage(e) {
  if (e && (e.expose || (e.constructor === Error && !e.code))) return String(e.message).slice(0, 500);
  return 'Interner Fehler – Details stehen im Server-Log.';
}

/** Parse a single-range "bytes=" header per RFC 9110. null = ignore, 'bad' = 416. */
function parseRange(h, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(h).trim());
  if (!m || (!m[1] && !m[2])) return null; // unsupported/multi-range → full response
  let start, end;
  if (!m[1]) { // suffix range: last N bytes
    const n = +m[2];
    if (n === 0) return 'bad';
    start = Math.max(0, size - n); end = size - 1;
  } else {
    start = +m[1];
    end = m[2] ? Math.min(+m[2], size - 1) : size - 1;
    if (m[2] && +m[2] < start) return null; // invalid → ignore per RFC
  }
  if (start >= size || size === 0) return 'bad';
  return { start, end };
}

function serveFile(req, res, file, { sandbox } = {}) {
  fs.stat(file, (err, st) => {
    try {
      if (err || !st.isFile()) return plain(res, 404, 'not found');
      const ext = path.extname(file).toLowerCase();
      // Agent-generated HTML is shown as plain text, never executed under the studio origin.
      const type = sandbox && ext === '.html' ? 'text/plain; charset=utf-8' : TYPES[ext] || 'application/octet-stream';
      const headers = { ...BASE_HEADERS, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
      const range = req.headers.range ? parseRange(req.headers.range, st.size) : null;
      if (range === 'bad') { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      let opts;
      if (range) {
        res.writeHead(206, { ...headers, 'Content-Range': `bytes ${range.start}-${range.end}/${st.size}`, 'Content-Length': range.end - range.start + 1 });
        opts = { start: range.start, end: range.end };
      } else {
        res.writeHead(200, { ...headers, 'Content-Length': st.size });
      }
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(file, opts);
      stream.on('error', (e) => { log('Lesefehler', e.code || e.message); res.destroy(); });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (e) {
      log('serveFile', e.stack || e);
      plain(res, 500);
    }
  });
}

function sameToken(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/**
 * @param {object} o
 * @param {number} o.port preferred port (0 = any free port)
 * @param {string} o.filmRoot directory with one sub-folder per pipeline
 * @param {() => object} o.snapshot
 * @param {(cmd: object) => any} o.onCommand
 * @param {(path: string, body: object) => any} [o.onPost] extra POST routes (e.g. hooks)
 * @param {string} [o.postToken] if set, the extra POST routes require header X-Kurzfilm-Token
 */
export function createHub({ port = 0, filmRoot, snapshot, onCommand, onPost, postToken }) {
  const clients = new Set();
  let actualPort = port;
  const ROOT = path.resolve(filmRoot);

  const allowedHost = (h) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(h || '');
  const allowedOrigin = (o) => !o || o === `http://localhost:${actualPort}` || o === `http://127.0.0.1:${actualPort}`;
  // Browsers mark requests from other sites; only top-level navigations (opening a link) are fine.
  const allowedFetchSite = (req) => {
    const site = req.headers['sec-fetch-site'];
    if (!site || site === 'same-origin' || site === 'none') return true;
    return req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate';
  };

  async function handle(req, res) {
    if (!allowedHost(req.headers.host) || !allowedOrigin(req.headers.origin) || !allowedFetchSite(req)) return plain(res, 403, 'forbidden');
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
    catch { return plain(res, 400, 'bad request'); }
    if (p.includes('\0')) return plain(res, 400, 'bad request');

    if (req.method === 'POST') {
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return plain(res, 415);
      const isCmd = p === '/api/cmd';
      if (!isCmd && postToken && !sameToken(req.headers['x-kurzfilm-token'], postToken)) return plain(res, 403, 'forbidden');
      let body = '';
      req.setEncoding('utf8');
      for await (const c of req) {
        body += c;
        if (body.length > MAX_BODY) { res.setHeader('Connection', 'close'); plain(res, 413); return req.destroy(); }
      }
      let data;
      try { data = JSON.parse(body || '{}'); } catch { return json(res, 400, { ok: false, error: 'Ungültiges JSON' }); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return json(res, 400, { ok: false, error: 'Ungültige Anfrage' });
      try {
        const result = isCmd ? await onCommand(data) : onPost ? await onPost(p, data) : undefined;
        if (result === undefined && !isCmd) return plain(res, 404);
        return json(res, 200, { ok: true, ...(result && typeof result === 'object' ? result : {}) });
      } catch (e) {
        if (!(e && e.constructor === Error && !e.code)) log(`${p}:`, e?.stack || e);
        return json(res, 200, { ok: false, error: publicMessage(e) });
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405);

    if (p === '/events') {
      if (clients.size >= MAX_SSE_CLIENTS) return plain(res, 503, 'too many clients');
      const first = `data: ${JSON.stringify({ type: 'snapshot', ...snapshot() })}\n\n`;
      res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.socket?.setNoDelay(true);
      res.on('error', () => {});
      res.write(first);
      clients.add(res);
      const ping = setInterval(() => { if (!res.destroyed) res.write(': ping\n\n'); }, 15000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (p.startsWith('/films/')) {
      const file = path.resolve(ROOT, p.slice(7));
      // compare after resolving symlinks, so a link inside a film folder cannot point elsewhere
      if (!isInside(ROOT, file) || file === ROOT || !isInside(realish(ROOT), realish(file))) return plain(res, 403);
      return serveFile(req, res, file, { sandbox: true });
    }
    const file = path.resolve(PUBLIC, p === '/' ? 'index.html' : p.slice(1));
    if (!isInside(PUBLIC, file) || file === PUBLIC) return plain(res, 403);
    serveFile(req, res, file);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log('Anfrage fehlgeschlagen:', e?.stack || e);
      try { plain(res, 500); } catch { res.destroy(); }
    });
  });
  server.on('clientError', (err, socket) => {
    if (socket.writable && !socket.destroyed) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });

  function broadcast(msg) {
    const data = `data: ${JSON.stringify(msg)}\n\n`;
    for (const c of clients) {
      if (c.destroyed || c.writableEnded) { clients.delete(c); continue; }
      try { c.write(data); } catch { clients.delete(c); }
    }
  }

  const listening = new Promise((resolve, reject) => {
    const tryListen = (p, attempt = 0) => {
      server.once('error', (e) => {
        if (e.code === 'EADDRINUSE' && attempt < 20 && p && p < 65535) tryListen(p + 1, attempt + 1);
        else reject(e);
      });
      server.listen(p, '127.0.0.1', () => {
        server.removeAllListeners('error');
        server.on('error', (e) => log('Server-Fehler:', e?.message || e));
        actualPort = server.address().port;
        resolve(`http://localhost:${actualPort}`);
      });
    };
    tryListen(port);
  });
  listening.catch(() => {}); // callers decide; never an unhandled rejection

  function close() {
    for (const c of clients) { try { c.end(); } catch {} }
    clients.clear();
    server.close();
    server.closeAllConnections?.();
  }

  return { broadcast, listening, close, get port() { return actualPort; } };
}

/** Port from an env value: 0–65535, otherwise the default. */
export function portFromEnv(v, fallback) {
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (Number.isInteger(n) && n >= 0 && n <= 65535) return n;
  log(`Ungültiger Port "${String(v).slice(0, 20)}" – nehme ${fallback}.`);
  return fallback;
}
