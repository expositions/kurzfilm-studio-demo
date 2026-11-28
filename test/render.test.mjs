// render.mjs: echtes Rendern mit Headless Chrome + ffmpeg (nur wenn beides installiert ist).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpDir, rmDir } from './helpers.mjs';
import { findChrome } from '../plugin/server/cdp.mjs';
import { renderFilm, analyzeFilm, extractFrames, closeBrowser } from '../plugin/server/render.mjs';

const hasFfmpeg = ['ffmpeg', 'ffprobe'].every((c) => spawnSync(c, ['-version'], { stdio: 'ignore' }).status === 0);
const chrome = findChrome();
const skip = !hasFfmpeg ? 'ffmpeg/ffprobe nicht installiert' : !chrome ? 'Chrome/Chromium nicht gefunden' : false;

const FILM_HTML = `<!doctype html><html><head><style>body{margin:0;overflow:hidden}</style></head><body>
<canvas id="c" width="160" height="90"></canvas>
<script>
window.FILM = { duration: 1, fps: 24, width: 160, height: 90 };
const ctx = document.getElementById('c').getContext('2d');
window.renderFrame = function (t) {
  ctx.fillStyle = '#123';
  ctx.fillRect(0, 0, 160, 90);
  ctx.fillStyle = '#fc0';
  ctx.fillRect(10 + t * 120, 30, 30, 30);
};
</script></body></html>`;

let dir;
const origTmp = process.env.TMPDIR;

describe('renderFilm', { skip }, () => {
  before(() => {
    dir = tmpDir();
    // Chrome-Profil landet im Temp-Ordner des Tests (cdp.mjs nutzt os.tmpdir())
    fs.mkdirSync(path.join(dir, 'tmp'));
    process.env.TMPDIR = path.join(dir, 'tmp');
  });
  after(async () => {
    await closeBrowser();
    if (origTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = origTmp;
    rmDir(dir);
  });

  test('winziges film.html (1 s, 24 fps, 160×90) → film.mp4 und thumb.jpg', async () => {
    const film = path.join(dir, 'ok');
    fs.mkdirSync(film);
    fs.writeFileSync(path.join(film, 'film.html'), FILM_HTML);
    const frames = [];
    const res = await renderFilm({ dir: film, onFrame: (i, n) => frames.push([i, n]) });
    assert.equal(res.ok, true, res.errors?.join('\n'));
    assert.equal(res.frames, 24);
    assert.deepEqual(res.meta, { duration: 1, fps: 24, width: 160, height: 90 });
    assert.deepEqual(frames.at(-1), [24, 24]);
    assert.ok(fs.statSync(path.join(film, 'film.mp4')).size > 0);
    const thumb = fs.readFileSync(path.join(film, 'thumb.jpg'));
    assert.deepEqual([...thumb.subarray(0, 2)], [0xff, 0xd8], 'JPEG');
    assert.ok(!fs.existsSync(path.join(film, 'film.tmp.mp4')), 'Temp-Datei aufgeräumt');
  });

  test('analyzeFilm und extractFrames lesen den gerenderten Film', async () => {
    const film = path.join(dir, 'ok');
    const a = await analyzeFilm(film);
    assert.equal(a.ok, true);
    assert.match(a.report, /160×90 · 24\/1 fps · 24 Frames/);
    assert.ok(a.images.length >= 1);
    const [f] = await extractFrames(film, [0.5, -1, 'x']);
    assert.equal(f.t, 0.5);
    assert.ok(Buffer.from(f.data, 'base64').length > 0);
  });

  test('fehlendes window.FILM → verständlicher Fehler', async () => {
    const film = path.join(dir, 'ohne-film');
    fs.mkdirSync(film);
    fs.writeFileSync(path.join(film, 'film.html'), '<!doctype html><body><script>window.renderFrame = () => {};</script></body>');
    const res = await renderFilm({ dir: film });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => /window\.FILM oder window\.renderFrame\(t\) fehlt/.test(e)), res.errors.join('\n'));
    assert.ok(!fs.existsSync(path.join(film, 'film.mp4')));
  });

  test('ungültige FILM-Werte und werfendes renderFrame werden gemeldet', async () => {
    const bad = path.join(dir, 'bad');
    fs.mkdirSync(bad);
    fs.writeFileSync(path.join(bad, 'film.html'), '<script>window.FILM={duration:500,fps:7,width:161,height:90};window.renderFrame=()=>{};</script>');
    const r1 = await renderFilm({ dir: bad });
    assert.equal(r1.ok, false);
    const msg = r1.errors.join('\n');
    assert.match(msg, /FILM\.duration/);
    assert.match(msg, /FILM\.fps/);
    assert.match(msg, /gerade sein/);

    fs.writeFileSync(path.join(bad, 'film.html'), '<script>window.FILM={duration:1,fps:24,width:160,height:90};window.renderFrame=(t)=>{ if (t > 0.3) throw new Error("kaputt bei " + t); };</script>');
    const r2 = await renderFilm({ dir: bad });
    assert.equal(r2.ok, false);
    assert.match(r2.errors.join('\n'), /renderFrame\(0\.50\) wirft: .*kaputt/);
  });

  test('fehlendes film.html → Fehler ohne Chrome-Start', async () => {
    const empty = path.join(dir, 'leer');
    fs.mkdirSync(empty);
    const res = await renderFilm({ dir: empty });
    assert.equal(res.ok, false);
    assert.match(res.errors[0], /film\.html fehlt/);
  });
});
