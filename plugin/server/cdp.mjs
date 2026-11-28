// Minimal Chrome DevTools Protocol client – no npm dependencies (Node ≥ 22).
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROFILE_PREFIX = 'kurzfilm-chrome-';
const log = (...a) => process.stderr.write(`[kurzfilm-cdp] ${a.join(' ')}\n`);

function which(cmd) {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/)[0].trim() || null;
  } catch { return null; }
}

export function findChrome() {
  const env = process.env.CHROME_PATH;
  if (env && existsSync(env)) return env;
  const win = (envName, rest) => (process.env[envName] ? path.win32.join(process.env[envName], rest) : null);
  const candidates = {
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    ],
    win32: [
      win('PROGRAMFILES', 'Google\\Chrome\\Application\\chrome.exe'),
      win('PROGRAMFILES(X86)', 'Google\\Chrome\\Application\\chrome.exe'),
      win('LOCALAPPDATA', 'Google\\Chrome\\Application\\chrome.exe'),
      win('PROGRAMFILES', 'Chromium\\Application\\chrome.exe'),
      win('LOCALAPPDATA', 'Chromium\\Application\\chrome.exe'),
      win('PROGRAMFILES(X86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
      win('PROGRAMFILES', 'Microsoft\\Edge\\Application\\msedge.exe'),
      win('PROGRAMFILES', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
      win('LOCALAPPDATA', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
    ],
  }[process.platform] || [];
  for (const c of candidates) if (c && existsSync(c)) return c;
  for (const c of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser']) {
    const p = which(c);
    if (p) return p;
  }
  return null;
}

// ---------- temporary profiles: owned by a pid, removed on exit, swept when orphaned ----------
const live = new Set(); // running Browser instances of this process
process.on('exit', () => { for (const b of live) b.killSync(); });

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function sweepOrphanProfiles() {
  const tmp = os.tmpdir();
  let names = [];
  try { names = readdirSync(tmp).filter((n) => n.startsWith(PROFILE_PREFIX)); } catch { return; }
  for (const n of names) {
    const dir = path.join(tmp, n);
    try {
      let pid = NaN;
      try { pid = +readFileSync(path.join(dir, 'kurzfilm-owner.pid'), 'utf8'); } catch {}
      const orphan = Number.isInteger(pid) && pid > 0 ? !pidAlive(pid) : Date.now() - statSync(dir).mtimeMs > 24 * 3600e3;
      if (orphan) rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

// ---------- network allowlist for agent-generated pages ----------
// Film pages are written by an AI agent (possibly influenced by web research),
// so they may only load from well-known CDNs. KURZFILM_NET_ALLOW: comma list
// of extra hosts, or "*" to allow everything.
export const DEFAULT_ALLOWED_HOSTS = ['cdn.jsdelivr.net', 'esm.sh', 'unpkg.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
function allowedHosts() {
  const extra = String(process.env.KURZFILM_NET_ALLOW || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (extra.includes('*')) return null;
  return new Set([...DEFAULT_ALLOWED_HOSTS, ...extra]);
}
function urlAllowed(url, hosts) {
  if (!hosts) return true;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (['file:', 'data:', 'blob:', 'about:'].includes(u.protocol)) return true;
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  return hosts.has(u.hostname.toLowerCase());
}

export class Browser {
  static async launch() {
    const exe = findChrome();
    if (!exe) throw new Error('Kein Chrome/Chromium/Edge gefunden. Installiere einen davon oder setze CHROME_PATH.');
    sweepOrphanProfiles();
    const userDir = mkdtempSync(path.join(os.tmpdir(), PROFILE_PREFIX));
    try { writeFileSync(path.join(userDir, 'kurzfilm-owner.pid'), String(process.pid)); } catch {}
    const proc = spawn(exe, [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${userDir}`,
      '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--force-color-profile=srgb',
      // no traffic to browser vendor services from the render profile
      '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
      '--disable-default-apps', '--no-pings', '--metrics-recording-only',
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    const b = new Browser(proc, userDir);
    live.add(b);
    try {
      const wsUrl = await new Promise((resolve, reject) => {
        let buf = '';
        const t = setTimeout(() => reject(new Error('Chrome startet nicht (Zeitlimit 20 s). Chrome einmal von Hand starten oder CHROME_PATH auf einen anderen Browser setzen.')), 20000);
        proc.on('error', (e) => { clearTimeout(t); reject(new Error(`Chrome lässt sich nicht starten (${e.message}). CHROME_PATH prüfen oder Chrome/Chromium/Edge neu installieren.`)); });
        proc.stderr.on('data', (d) => {
          if (buf.length < 20000) buf += d;
          const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
          if (m) { clearTimeout(t); resolve(m[1]); }
        });
        proc.on('exit', (code) => { clearTimeout(t); reject(new Error(`Chrome hat sich beim Start beendet (Code ${code}). CHROME_PATH prüfen. Letzte Ausgabe: ${buf.slice(-300)}`)); });
      });
      await b.connect(wsUrl);
    } catch (e) {
      b.killSync();
      throw e;
    }
    return b;
  }

  constructor(proc, userDir) {
    this.proc = proc; this.userDir = userDir;
    this.id = 0; this.pending = new Map(); this.listeners = new Set();
    this.closed = false;
    proc.stderr?.on('data', () => {}); // keep draining so Chrome never blocks on a full pipe
    proc.on('exit', () => { this.closed = true; this.failPending('Chrome wurde beendet – noch einmal rendern, Chrome startet dann neu.'); this.removeProfile(); live.delete(this); });
  }

  failPending(reason) {
    for (const { rej, timer } of this.pending.values()) { clearTimeout(timer); rej(new Error(reason)); }
    this.pending.clear();
  }

  removeProfile() {
    try { rmSync(this.userDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch {}
  }

  /** Synchronous last-resort cleanup (process exit, failed launch). */
  killSync() {
    this.closed = true;
    try { this.ws?.close(); } catch {}
    try { if (this.proc.exitCode === null) this.proc.kill('SIGKILL'); } catch {}
    this.removeProfile();
    live.delete(this);
  }

  connect(url) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error('Verbindung zu Chrome fehlgeschlagen – noch einmal rendern; hilft das nicht, das Studio neu starten.'));
      this.ws.onmessage = (e) => {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.id && this.pending.has(msg.id)) {
          const { res, rej, timer } = this.pending.get(msg.id);
          clearTimeout(timer);
          this.pending.delete(msg.id);
          msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
        } else if (msg.method) {
          for (const l of this.listeners) { try { l(msg); } catch (err) { log('Listener-Fehler', err.message); } }
        }
      };
      this.ws.onclose = () => { this.closed = true; this.failPending('Chrome wurde beendet – noch einmal rendern, Chrome startet dann neu.'); };
    });
  }

  send(method, params = {}, sessionId, timeout = 60000) {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Chrome wurde beendet – noch einmal rendern, Chrome startet dann neu.'));
    const id = ++this.id;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`Chrome antwortet nicht (${method}, Zeitlimit) – noch einmal rendern; Chrome wird dann neu gestartet.`)); }, timeout);
      this.pending.set(id, { res, rej, timer });
      try { this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); rej(e); }
    });
  }

  async newPage() {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    return new Page(this, targetId, sessionId);
  }

  /** Close Chrome and remove its temporary profile (waits up to 3 s). */
  async close() {
    try { this.ws?.close(); } catch {}
    if (this.proc.exitCode === null && this.proc.signalCode === null) {
      const exited = new Promise((r) => this.proc.once('exit', r));
      try { this.proc.kill(); } catch {}
      const t = setTimeout(() => { try { this.proc.kill('SIGKILL'); } catch {} }, 2000);
      await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
      clearTimeout(t);
    }
    this.closed = true;
    this.removeProfile();
    live.delete(this);
  }
}

export class Page {
  constructor(browser, targetId, sessionId) {
    this.b = browser; this.targetId = targetId; this.sessionId = sessionId;
    this.errors = []; this.inflight = new Set(); this.lastNet = Date.now();
    this.waiters = [];
    this.hosts = allowedHosts();
    this.off = (msg) => {
      if (msg.sessionId !== this.sessionId) return;
      const p = msg.params || {};
      switch (msg.method) {
        case 'Runtime.exceptionThrown': this.addError(`pageerror: ${p.exceptionDetails?.exception?.description || p.exceptionDetails?.text}`); break;
        case 'Runtime.consoleAPICalled': if (p.type === 'error') this.addError(`console.error: ${(p.args || []).map((a) => a.value ?? a.description ?? '').join(' ')}`); break;
        case 'Network.requestWillBeSent': this.inflight.add(p.requestId); this.lastNet = Date.now(); break;
        case 'Network.loadingFinished': this.inflight.delete(p.requestId); this.lastNet = Date.now(); break;
        case 'Network.loadingFailed': this.inflight.delete(p.requestId); this.lastNet = Date.now(); if (!p.canceled && p.blockedReason !== 'inspector' && p.errorText !== 'net::ERR_BLOCKED_BY_CLIENT') this.addError(`Laden fehlgeschlagen: ${p.errorText}`); break;
        case 'Fetch.requestPaused': this.onRequest(p); break;
        case 'Page.loadEventFired': this.waiters.splice(0).forEach((r) => r()); break;
      }
    };
    browser.listeners.add(this.off);
  }
  addError(e) { if (this.errors.length < 200) this.errors.push(String(e).slice(0, 2000)); }
  send(method, params, timeout) { return this.b.send(method, params, this.sessionId, timeout); }

  onRequest(p) {
    const url = p.request?.url || '';
    if (urlAllowed(url, this.hosts)) {
      this.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
    } else {
      this.addError(`Laden blockiert: ${url.slice(0, 200)} – nur diese Hosts sind erlaubt: ${[...this.hosts].join(', ')}. Bibliothek von dort laden oder in film.html einbetten.`);
      this.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    }
  }

  async init(width, height) {
    const domains = [this.send('Page.enable'), this.send('Runtime.enable'), this.send('Network.enable')];
    if (this.hosts) domains.push(this.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }));
    await Promise.all(domains);
    await this.setViewport(width, height);
  }
  setViewport(width, height) {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }

  /** Navigate and wait for load + network idle (≥ 500 ms without requests). */
  async goto(url, timeout = 30000) {
    const loaded = new Promise((r) => this.waiters.push(r));
    await this.send('Page.navigate', { url });
    const t0 = Date.now();
    let timer;
    await Promise.race([loaded, new Promise((r) => { timer = setTimeout(r, timeout); })]);
    clearTimeout(timer);
    while (Date.now() - t0 < timeout) {
      if (this.b.closed) throw new Error('Chrome wurde beendet – noch einmal rendern, Chrome startet dann neu.');
      if (this.inflight.size === 0 && Date.now() - this.lastNet > 500) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  async reload(timeout) { const { frameTree } = await this.send('Page.getFrameTree'); return this.goto(frameTree.frame.url, timeout); }

  /** Evaluate in the page; rejects after `timeout` ms (e.g. a renderFrame promise that never settles). */
  async evaluate(expression, timeout = 30000) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout }, timeout + 5000);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }

  async screenshotJpeg(quality = 90) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'jpeg', quality, optimizeForSpeed: true });
    return Buffer.from(data, 'base64');
  }

  async close() {
    this.b.listeners.delete(this.off);
    await this.b.send('Target.closeTarget', { targetId: this.targetId }, undefined, 5000).catch(() => {});
  }
}
