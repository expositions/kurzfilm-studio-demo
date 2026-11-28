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
function getBrowser() {
  if (!browserPromise) browserPromise = Browser.launch().catch((e) => { browserPromise = null; throw e; });
  return browserPromise;
}
export async function closeBrowser() { if (browserPromise) (await browserPromise.catch(() => null))?.close(); browserPromise = null; }

function run(cmd, args) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args);
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => resolve({ code: -1, out, err: String(e.message) }));
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

export async function checkTools() {
  const ff = await run('ffmpeg', ['-version']);
  const problems = [];
  if (ff.code !== 0) problems.push('ffmpeg fehlt (z. B. brew install ffmpeg / apt install ffmpeg).');
  const { findChrome } = await import('./cdp.mjs');
  if (!findChrome()) problems.push('Chrome/Chromium/Edge fehlt (oder CHROME_PATH setzen).');
  return problems;
}

async function openFilm(htmlPath) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  await page.init(1280, 720);
  await page.goto(pathToFileURL(htmlPath).href);
  const meta = await page.evaluate('(window.FILM && typeof window.renderFrame === "function") ? JSON.parse(JSON.stringify(window.FILM)) : null').catch(() => null);
  if (!meta) { const errors = [...page.errors, 'window.FILM oder window.renderFrame(t) fehlt.']; await page.close(); return { errors }; }
  const width = Math.round(meta.width || 1280), height = Math.round(meta.height || 720);
  const problems = [];
  if (!(meta.duration > 0 && meta.duration <= 180)) problems.push('FILM.duration muss zwischen 0 und 180 Sekunden liegen.');
  if (![24, 25, 30, 60].includes(meta.fps)) problems.push('FILM.fps muss 24, 25, 30 oder 60 sein.');
  if (width % 2 || height % 2 || width > 1920 || height > 1920) problems.push('FILM.width/height müssen gerade sein und ≤ 1920.');
  if (problems.length) { const errors = [...page.errors, ...problems]; await page.close(); return { errors }; }
  await page.setViewport(width, height);
  page.errors.length = 0;
  await page.reload();
  await page.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true');
  return { page, meta: { ...meta, width, height }, errors: page.errors };
}

/** Render <dir>/film.html → <dir>/film.mp4. onFrame(i, total, jpegBuffer) per frame. */
export async function renderFilm({ dir, onFrame, signal }) {
  const htmlPath = path.join(dir, 'film.html');
  if (!existsSync(htmlPath)) return { ok: false, errors: ['film.html existiert nicht im Film-Ordner.'] };
  const { page, meta, errors } = await openFilm(htmlPath);
  if (!page) return { ok: false, errors };
  try {
    for (const t of [0, meta.duration / 2, Math.max(0, meta.duration - 1 / meta.fps)]) {
      try { await page.evaluate(`window.renderFrame(${t})`); }
      catch (e) { errors.push(`renderFrame(${t.toFixed(2)}) wirft: ${e.message}`); }
    }
    if (errors.length) return { ok: false, errors: [...errors] };

    const total = Math.round(meta.duration * meta.fps);
    const out = path.join(dir, 'film.tmp.mp4');
    const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(meta.fps), '-i', '-',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
    let ffErr = '';
    ff.stderr.on('data', (d) => (ffErr += d));
    ff.stdin.on('error', () => {});
    const ffDone = new Promise((r) => ff.on('close', r));
    const thumbAt = Math.floor(total * 0.4);
    for (let i = 0; i < total; i++) {
      if (signal?.aborted) { ff.kill('SIGKILL'); return { ok: false, errors: ['Rendern abgebrochen'] }; }
      await page.evaluate(`window.renderFrame(${i / meta.fps})`);
      const buf = await page.screenshotJpeg(90);
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
      if (i === thumbAt) await fs.writeFile(path.join(dir, 'thumb.jpg'), buf);
      onFrame?.(i + 1, total, buf);
    }
    ff.stdin.end();
    const code = await ffDone;
    if (code !== 0) return { ok: false, errors: [`ffmpeg: ${ffErr.slice(0, 500)}`] };
    await fs.rename(out, path.join(dir, 'film.mp4'));
    return { ok: true, meta, frames: total, errors: [...errors] };
  } finally {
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
  return Promise.all(times.slice(0, 8).map((t) => new Promise((resolve) => {
    const p = spawn('ffmpeg', ['-loglevel', 'error', '-ss', String(t), '-i', film, '-frames:v', '1', '-q:v', '3', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1']);
    const chunks = [];
    p.stdout.on('data', (d) => chunks.push(d));
    p.on('error', () => resolve({ t, data: '' }));
    p.on('close', () => resolve({ t, data: Buffer.concat(chunks).toString('base64') }));
  })));
}
