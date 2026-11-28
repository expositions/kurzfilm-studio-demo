// Minimal Chrome DevTools Protocol client – no npm dependencies (Node ≥ 22).
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function which(cmd) {
  try { return execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' }).split(/\r?\n/)[0].trim() || null; }
  catch { return null; }
}

export function findChrome() {
  const env = process.env.CHROME_PATH;
  if (env && existsSync(env)) return env;
  const candidates = {
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ],
    win32: [
      `${process.env['PROGRAMFILES']}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env['PROGRAMFILES(X86)']}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
    ],
  }[process.platform] || [];
  for (const c of candidates) if (c && existsSync(c)) return c;
  for (const c of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']) {
    const p = which(c);
    if (p) return p;
  }
  return null;
}

export class Browser {
  static async launch() {
    const exe = findChrome();
    if (!exe) throw new Error('Kein Chrome/Chromium/Edge gefunden. Installiere einen davon oder setze CHROME_PATH.');
    const userDir = mkdtempSync(path.join(os.tmpdir(), 'kurzfilm-chrome-'));
    const proc = spawn(exe, [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${userDir}`,
      '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--force-color-profile=srgb',
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const t = setTimeout(() => reject(new Error('Chrome startet nicht (Timeout).')), 20000);
      proc.stderr.on('data', (d) => {
        buf += d;
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
        if (m) { clearTimeout(t); resolve(m[1]); }
      });
      proc.on('exit', (code) => { clearTimeout(t); reject(new Error(`Chrome beendet (${code}): ${buf.slice(-300)}`)); });
    });
    const b = new Browser(proc, userDir);
    await b.connect(wsUrl);
    return b;
  }

  constructor(proc, userDir) {
    this.proc = proc; this.userDir = userDir;
    this.id = 0; this.pending = new Map(); this.listeners = new Set();
  }

  connect(url) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (e) => reject(new Error('CDP-Verbindung fehlgeschlagen'));
      this.ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { res, rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
        } else if (msg.method) {
          for (const l of this.listeners) l(msg);
        }
      };
      this.ws.onclose = () => { for (const { rej } of this.pending.values()) rej(new Error('Browser geschlossen')); this.pending.clear(); };
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }

  async newPage() {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    return new Page(this, targetId, sessionId);
  }

  async close() {
    try { this.ws?.close(); } catch {}
    this.proc.kill();
    setTimeout(() => { try { rmSync(this.userDir, { recursive: true, force: true }); } catch {} }, 500);
  }
}

export class Page {
  constructor(browser, targetId, sessionId) {
    this.b = browser; this.targetId = targetId; this.sessionId = sessionId;
    this.errors = []; this.inflight = new Set(); this.lastNet = Date.now();
    this.waiters = [];
    this.off = (msg) => {
      if (msg.sessionId !== this.sessionId) return;
      const p = msg.params;
      switch (msg.method) {
        case 'Runtime.exceptionThrown': this.errors.push(`pageerror: ${p.exceptionDetails?.exception?.description || p.exceptionDetails?.text}`); break;
        case 'Runtime.consoleAPICalled': if (p.type === 'error') this.errors.push(`console.error: ${p.args.map((a) => a.value ?? a.description ?? '').join(' ')}`); break;
        case 'Network.requestWillBeSent': this.inflight.add(p.requestId); this.lastNet = Date.now(); break;
        case 'Network.loadingFinished': this.inflight.delete(p.requestId); this.lastNet = Date.now(); break;
        case 'Network.loadingFailed': this.inflight.delete(p.requestId); this.lastNet = Date.now(); if (!p.canceled) this.errors.push(`Laden fehlgeschlagen: ${p.errorText}`); break;
        case 'Page.loadEventFired': this.waiters.splice(0).forEach((r) => r()); break;
      }
    };
    browser.listeners.add(this.off);
  }
  send(method, params) { return this.b.send(method, params, this.sessionId); }

  async init(width, height) {
    await Promise.all([this.send('Page.enable'), this.send('Runtime.enable'), this.send('Network.enable')]);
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
    await Promise.race([loaded, new Promise((r) => setTimeout(r, timeout))]);
    while (Date.now() - t0 < timeout) {
      if (this.inflight.size === 0 && Date.now() - this.lastNet > 500) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  async reload(timeout) { const { frameTree } = await this.send('Page.getFrameTree'); return this.goto(frameTree.frame.url, timeout); }

  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }

  async screenshotJpeg(quality = 90) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'jpeg', quality, optimizeForSpeed: true });
    return Buffer.from(data, 'base64');
  }

  async close() {
    this.b.listeners.delete(this.off);
    await this.b.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
  }
}
