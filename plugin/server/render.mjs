// Deterministic frame-by-frame renderer shared by the app and the plugin.
// Loads film.html in headless Chrome, calls window.renderFrame(t) per frame,
// pipes JPEG screenshots into ffmpeg. Needs only Node ≥ 22, Chrome and ffmpeg.
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { Browser } from './cdp.mjs';

let browserPromise = null;
async function getBrowser() {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    if (b && !b.closed) return b;
    browserPromise = null; // Chrome crashed or was closed – start a fresh one
  }
  browserPromise = Browser.launch().catch((e) => { browserPromise = null; throw e; });
  return browserPromise;
}
export async function closeBrowser() {
  const bp = browserPromise;
  browserPromise = null;
  if (bp) await (await bp.catch(() => null))?.close();
}

const MAX_OUT = 4e6;
/** Run a command, collect output (capped), kill it after `timeout` ms. */
function run(cmd, args, timeout = 10 * 60 * 1000) {
  return new Promise((resolve) => {
    let p;
    try { p = spawn(cmd, args, { windowsHide: true }); }
    catch (e) { return resolve({ code: -1, out: '', err: String(e.message) }); }
    let out = '', err = '';
    const t = setTimeout(() => { err += `\n${cmd}: Zeitlimit überschritten`; p.kill('SIGKILL'); }, timeout);
    p.stdout.on('data', (d) => { if (out.length < MAX_OUT) out += d; });
    p.stderr.on('data', (d) => { if (err.length < MAX_OUT) err += d; });
    p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: String(e.message) }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
  });
}

export async function checkTools() {
  const [ff, fp] = await Promise.all([run('ffmpeg', ['-version'], 10000), run('ffprobe', ['-version'], 10000)]);
  const problems = [];
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 22) problems.push(`Node ${process.versions.node} ist zu alt – Kurzfilm-Studio braucht Node 22 oder neuer.`);
  if (ff.code !== 0) problems.push('ffmpeg fehlt (z. B. brew install ffmpeg / apt install ffmpeg).');
  else if (fp.code !== 0) problems.push('ffprobe fehlt (gehört normalerweise zu ffmpeg) – der Frame-Check braucht es.');
  const { findChrome } = await import('./cdp.mjs');
  if (!findChrome()) problems.push('Chrome/Chromium/Edge fehlt (oder CHROME_PATH setzen).');
  return problems;
}

async function openFilm(htmlPath) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try { return await loadFilm(page, htmlPath); }
  catch (e) { await page.close().catch(() => {}); throw e; }
}

async function loadFilm(page, htmlPath) {
  await page.init(1280, 720);
  await page.goto(pathToFileURL(htmlPath).href);
  const meta = await page.evaluate('(window.FILM && typeof window.renderFrame === "function") ? JSON.parse(JSON.stringify(window.FILM)) : null').catch(() => null);
  if (!meta) { const errors = [...page.errors, 'window.FILM oder window.renderFrame(t) fehlt – beide global in film.html setzen (siehe Vertrag).']; await page.close(); return { errors }; }
  const width = Math.round(+meta.width || 1280), height = Math.round(+meta.height || 720);
  const problems = [];
  if (!(width > 0 && height > 0)) problems.push('FILM.width/height müssen positive Zahlen sein.');
  if (!(typeof meta.duration === 'number' && meta.duration > 0 && meta.duration <= 180)) problems.push('FILM.duration muss zwischen 0 und 180 Sekunden liegen.');
  if (![24, 25, 30, 60].includes(meta.fps)) problems.push('FILM.fps muss 24, 25, 30 oder 60 sein.');
  if (width % 2 || height % 2 || width > 1920 || height > 1920) problems.push('FILM.width/height müssen gerade sein und ≤ 1920.');
  if (problems.length) { const errors = [...page.errors, ...problems]; await page.close(); return { errors }; }
  await page.setViewport(width, height);
  page.errors.length = 0;
  await page.reload();
  await page.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true');
  return { page, meta: { ...meta, width, height }, errors: page.errors };
}

const rendering = new Set(); // film folders with a render in progress

/** Render <dir>/film.html → <dir>/film.mp4. onFrame(i, total, jpegBuffer) per frame. */
export async function renderFilm({ dir, onFrame, signal }) {
  const key = path.resolve(dir);
  if (rendering.has(key)) return { ok: false, errors: ['Für diesen Film läuft bereits ein Rendervorgang – warte, bis er fertig ist.'] };
  rendering.add(key);
  try { return await renderFilmInner({ dir, onFrame, signal }); }
  catch (e) { return { ok: false, errors: [`Rendern fehlgeschlagen: ${e.message}`] }; }
  finally { rendering.delete(key); }
}

async function renderFilmInner({ dir, onFrame, signal }) {
  const htmlPath = path.join(dir, 'film.html');
  if (!existsSync(htmlPath)) return { ok: false, errors: ['film.html fehlt im Film-Ordner – zuerst film.html schreiben, dann render_film aufrufen.'] };
  const { page, meta, errors } = await openFilm(htmlPath);
  if (!page) return { ok: false, errors };
  const out = path.join(dir, 'film.tmp.mp4');
  let ff = null;
  let success = false;
  try {
    for (const t of [0, meta.duration / 2, Math.max(0, meta.duration - 1 / meta.fps)]) {
      try { await page.evaluate(`window.renderFrame(${t})`); }
      catch (e) { errors.push(`renderFrame(${t.toFixed(2)}) wirft: ${e.message}`); }
    }
    if (errors.length) return { ok: false, errors: [...errors] };

    const total = Math.round(meta.duration * meta.fps);
    ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(meta.fps), '-i', '-',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { windowsHide: true });
    let ffErr = '';
    let ffExited = false;
    let spawnError = null;
    ff.stderr.on('data', (d) => { if (ffErr.length < 20000) ffErr += d; });
    ff.stdin.on('error', () => {}); // EPIPE when ffmpeg dies early – reported via exit code below
    const ffDone = new Promise((r) => {
      ff.on('error', (e) => { spawnError = e; ffExited = true; r(-1); });
      ff.on('close', (code) => { ffExited = true; r(code); });
    });
    const thumbAt = Math.floor(total * 0.4);
    let written = 0;
    for (let i = 0; i < total; i++, written++) {
      if (signal?.aborted) return { ok: false, errors: ['Rendern gestoppt.'] };
      if (ffExited) break;
      await page.evaluate(`window.renderFrame(${i / meta.fps})`);
      const buf = await page.screenshotJpeg(90);
      if (!ff.stdin.write(buf)) await Promise.race([new Promise((r) => ff.stdin.once('drain', r)), ffDone]);
      if (i === thumbAt) await fs.writeFile(path.join(dir, 'thumb.jpg'), buf);
      try { onFrame?.(i + 1, total, buf); } catch {}
    }
    ff.stdin.end();
    const code = await ffDone;
    if (spawnError) return { ok: false, errors: [`ffmpeg lässt sich nicht starten (${spawnError.message}) – ffmpeg installieren (z. B. brew install ffmpeg / apt install ffmpeg).`] };
    if (code !== 0) return { ok: false, errors: [`ffmpeg: ${ffErr.slice(0, 500) || `Exit-Code ${code}`}`] };
    if (written < total) return { ok: false, errors: [`ffmpeg hat nach ${written} von ${total} Frames aufgehört – noch einmal rendern; tritt es wieder auf, ffmpeg-Installation prüfen.`] };
    await fs.rename(out, path.join(dir, 'film.mp4'));
    success = true;
    return { ok: true, meta, frames: total, errors: [...errors] };
  } finally {
    if (ff && ff.exitCode === null && ff.signalCode === null) { try { ff.kill('SIGKILL'); } catch {} }
    if (!success) await fs.rm(out, { force: true }).catch(() => {});
    await page.close().catch(() => {});
  }
}

/** Automatic frame analysis + contact sheets for the visual check. */
export async function analyzeFilm(dir) {
  const film = path.join(dir, 'film.mp4');
  if (!existsSync(film)) return { ok: false, report: 'film.mp4 fehlt – zuerst rendern.' };
  const probe = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries',
    'stream=width,height,r_frame_rate,nb_read_frames:format=duration', '-of', 'json', film]);
  let info = {};
  try { info = JSON.parse(probe.out || '{}'); } catch {}
  const det = await run('ffmpeg', ['-hide_banner', '-i', film, '-vf', 'blackdetect=d=0.15:pix_th=0.06,freezedetect=n=0.002:d=1.2', '-an', '-f', 'null', '-']);
  const black = [...det.err.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map((m) => `${m[1]}–${m[2]} s`);
  const duration = +info.format?.duration || 0;
  const fStart = [...det.err.matchAll(/freeze_start: ([\d.]+)/g)].map((m) => +m[1]);
  const fEnd = [...det.err.matchAll(/freeze_end: ([\d.]+)/g)].map((m) => +m[1]);
  const freezes = fStart.map((s, i) => `${s.toFixed(2)}–${(fEnd[i] ?? duration).toFixed(2)} s`);

  const sheetDir = path.join(dir, 'check');
  await fs.rm(sheetDir, { recursive: true, force: true });
  await fs.mkdir(sheetDir, { recursive: true });
  const interval = duration > 30 ? 1 : 0.5;
  await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', film, '-vf', `fps=1/${interval},scale=400:-2,tile=4x4:padding=4:color=white`, path.join(sheetDir, 'sheet_%02d.jpg')]);
  const sheets = (await fs.readdir(sheetDir)).filter((f) => f.startsWith('sheet_')).sort();
  const s = info.streams?.[0] || {};
  const report = [
    `Dauer: ${duration.toFixed(2)} s · ${s.width}×${s.height} · ${s.r_frame_rate} fps · ${s.nb_read_frames} Frames`,
    `Schwarze/leere Abschnitte: ${black.length ? black.join(', ') : 'keine'}`,
    `Standbilder (> 1,2 s ohne Bewegung): ${freezes.length ? freezes.join(', ') : 'keine'}`,
    `Kontaktabzüge: ${sheets.length} Bögen, je 16 Bilder im Abstand von ${interval} s, zeilenweise von links oben (Bogen 1 beginnt bei 0 s). Dateien: ${sheets.map((f) => 'check/' + f).join(', ')}`,
  ].join('\n');
  const images = await Promise.all(sheets.slice(0, 6).map(async (f) => ({ name: f, data: (await fs.readFile(path.join(sheetDir, f))).toString('base64') })));
  return { ok: true, report, images };
}

/** Grab single frames (max 8) as base64 JPEG. */
export function extractFrames(dir, times) {
  const film = path.join(dir, 'film.mp4');
  const list = (Array.isArray(times) ? times : []).map(Number).filter((t) => Number.isFinite(t) && t >= 0).slice(0, 8);
  return Promise.all(list.map((t) => new Promise((resolve) => {
    let p;
    try { p = spawn('ffmpeg', ['-loglevel', 'error', '-ss', String(t), '-i', film, '-frames:v', '1', '-q:v', '3', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], { windowsHide: true }); }
    catch { return resolve({ t, data: '' }); }
    const chunks = [];
    const timer = setTimeout(() => p.kill('SIGKILL'), 60000);
    p.stdout.on('data', (d) => chunks.push(d));
    p.on('error', () => { clearTimeout(timer); resolve({ t, data: '' }); });
    p.on('close', () => { clearTimeout(timer); resolve({ t, data: Buffer.concat(chunks).toString('base64') }); });
  })));
}
