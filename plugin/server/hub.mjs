// Local UI server shared by app and plugin: static UI, film files (HTTP range),
// Server-Sent Events for live updates, JSON POST for commands.
// Security: binds to 127.0.0.1 only, rejects foreign Host headers (DNS rebinding)
// and foreign Origins, and only accepts application/json POSTs (forces CORS preflight).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.json': 'application/json; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml' };

function serveFile(req, res, file, { sandbox } = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(file);
    // Agent-generated HTML is shown as plain text, never executed under the studio origin.
    const type = sandbox && ext === '.html' ? 'text/plain; charset=utf-8' : TYPES[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (range) {
      const start = range[1] ? +range[1] : 0;
      const end = range[2] ? Math.min(+range[2], st.size - 1) : st.size - 1;
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    fs.createReadStream(file).pipe(res);
  });
}

/**
 * @param {object} o
 * @param {number} o.port preferred port (0 = any free port)
 * @param {string} o.filmRoot directory with one sub-folder per pipeline
 * @param {() => object} o.snapshot
 * @param {(cmd: object) => any} o.onCommand
 * @param {(path: string, body: object) => any} [o.onPost] extra POST routes (e.g. hooks)
 */
export function createHub({ port = 0, filmRoot, snapshot, onCommand, onPost }) {
  const clients = new Set();
  let actualPort = port;

  const allowedHost = (h) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h || '');
  const allowedOrigin = (o) => !o || o === `http://localhost:${actualPort}` || o === `http://127.0.0.1:${actualPort}`;

  const server = http.createServer(async (req, res) => {
    if (!allowedHost(req.headers.host) || !allowedOrigin(req.headers.origin)) { res.writeHead(403); return res.end('forbidden'); }
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);

    if (req.method === 'POST') {
      if (!(req.headers['content-type'] || '').startsWith('application/json')) { res.writeHead(415); return res.end(); }
      let body = '';
      for await (const c of req) { body += c; if (body.length > 1e6) return res.destroy(); }
      let data;
      try { data = JSON.parse(body || '{}'); } catch { res.writeHead(400); return res.end(); }
      try {
        const result = p === '/api/cmd' ? await onCommand(data) : onPost ? await onPost(p, data) : undefined;
        if (result === undefined && p !== '/api/cmd') { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...(result && typeof result === 'object' ? result : {}) }));
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: e.message }));
      }
      return;
    }

    if (p === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.socket.setNoDelay(true);
      res.write(`data: ${JSON.stringify({ type: 'snapshot', ...snapshot() })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 15000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (p.startsWith('/films/')) {
      const file = path.resolve(filmRoot, p.slice(7));
      if (!file.startsWith(path.resolve(filmRoot) + path.sep)) { res.writeHead(403); return res.end(); }
      return serveFile(req, res, file, { sandbox: true });
    }
    const file = path.resolve(PUBLIC, p === '/' ? 'index.html' : p.slice(1));
    if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
    serveFile(req, res, file);
  });

  function broadcast(msg) {
    const data = `data: ${JSON.stringify(msg)}\n\n`;
    for (const c of clients) c.write(data);
  }

  const listening = new Promise((resolve, reject) => {
    const tryListen = (p, attempt = 0) => {
      server.once('error', (e) => {
        if (e.code === 'EADDRINUSE' && attempt < 20) tryListen(p ? p + 1 : 0, attempt + 1);
        else reject(e);
      });
      server.listen(p, '127.0.0.1', () => { actualPort = server.address().port; resolve(`http://localhost:${actualPort}`); });
    };
    tryListen(port);
  });

  return { broadcast, listening, close: () => server.close(), get port() { return actualPort; } };
}
