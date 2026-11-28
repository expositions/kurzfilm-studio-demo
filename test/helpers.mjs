// Gemeinsame Hilfsfunktionen für die Tests (keine Testdatei).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Neuer, leerer Temp-Ordner (realpath, damit macOS /var → /private/var nicht stört). */
export function tmpDir(prefix = 'kurzfilm-test-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function rmDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * HTTP-Anfrage an 127.0.0.1:port. headers werden per setHeader gesetzt
 * (auch Host). Liefert { status, headers, body } – body als Buffer.
 */
export function request(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, agent: false });
    for (const [k, v] of Object.entries(headers)) req.setHeader(k, v);
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** POST mit JSON-Body. */
export function postJson(port, p, data, headers = {}) {
  return request(port, { method: 'POST', path: p, headers: { 'Content-Type': 'application/json', ...headers }, body: typeof data === 'string' ? data : JSON.stringify(data) });
}
