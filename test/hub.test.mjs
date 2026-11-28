// hub.mjs: lokaler UI-Server (statische Dateien, Filme mit Range, SSE, JSON-POST, Hook-Token).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { createHub, portFromEnv } from '../plugin/server/hub.mjs';
import { tmpDir, rmDir, request, postJson } from './helpers.mjs';

const TOKEN = 'test-token-0123456789';
const FILM = Buffer.from(Array.from({ length: 100 }, (_, i) => i));

let dir, filmRoot, hub, port;
const commands = [];
const posts = [];

before(async () => {
  dir = tmpDir();
  filmRoot = path.join(dir, 'filme');
  fs.mkdirSync(path.join(filmRoot, 'abc'), { recursive: true });
  fs.writeFileSync(path.join(filmRoot, 'abc', 'film.mp4'), FILM);
  fs.writeFileSync(path.join(filmRoot, 'abc', 'film.html'), '<script>alert(1)</script>');
  fs.writeFileSync(path.join(dir, 'geheim.txt'), 'GEHEIM');
  fs.symlinkSync(path.join(dir, 'geheim.txt'), path.join(filmRoot, 'abc', 'link.txt'));
  fs.symlinkSync(dir, path.join(filmRoot, 'abc', 'linkdir'));

  hub = createHub({
    port: 0,
    filmRoot,
    postToken: TOKEN,
    snapshot: () => ({ pipelines: [], hallo: 'welt' }),
    onCommand: async (m) => {
      commands.push(m);
      if (m.cmd === 'fehler') throw new Error('Absichtlicher Fehler');
      if (m.cmd === 'system') throw Object.assign(new Error('EACCES: /geheimer/pfad'), { code: 'EACCES' });
      if (m.cmd === 'wert') return { wert: 42 };
      return undefined;
    },
    onPost: (p, body) => {
      if (p !== '/hook') return undefined;
      posts.push(body);
      return { output: { echo: body.x } };
    },
  });
  const url = await hub.listening;
  port = hub.port;
  assert.equal(url, `http://localhost:${port}`);
  assert.ok(port > 0);
});

after(() => {
  hub?.close();
  rmDir(dir);
});

describe('hub: statische Dateien und Fehlercodes', () => {
  test('GET / liefert 200 mit index.html und Sicherheits-Headern', async () => {
    const r = await request(port, { path: '/' });
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /^text\/html/);
    assert.match(r.body.toString(), /<html/i);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['cross-origin-resource-policy'], 'same-origin');
  });

  test('HEAD / liefert Header ohne Body', async () => {
    const r = await request(port, { method: 'HEAD', path: '/' });
    assert.equal(r.status, 200);
    assert.equal(r.body.length, 0);
    assert.ok(+r.headers['content-length'] > 0);
  });

  test('GET /% (kaputte Kodierung) → 400', async () => {
    const r = await request(port, { path: '/%' });
    assert.equal(r.status, 400);
  });

  test('Nullbyte im Pfad → 400', async () => {
    const r = await request(port, { path: '/index.html%00.js' });
    assert.equal(r.status, 400);
  });

  test('unbekannte Datei → 404', async () => {
    const r = await request(port, { path: '/gibtsnicht.js' });
    assert.equal(r.status, 404);
  });

  test('PUT → 405', async () => {
    const r = await request(port, { method: 'PUT', path: '/' });
    assert.equal(r.status, 405);
  });

  test('Ausbruch aus dem public-Ordner (..%2f) → 403', async () => {
    const r = await request(port, { path: '/..%2fhub.mjs' });
    assert.equal(r.status, 403);
  });
});

describe('hub: Host, Origin, Sec-Fetch-Site', () => {
  test('fremder Host-Header (DNS-Rebinding) → 403', async () => {
    const r = await request(port, { path: '/', headers: { Host: `evil.example:${port}` } });
    assert.equal(r.status, 403);
  });

  test('erlaubte Host-Header: localhost, 127.0.0.1, [::1]', async () => {
    for (const h of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, 'localhost']) {
      const r = await request(port, { path: '/', headers: { Host: h } });
      assert.equal(r.status, 200, h);
    }
  });

  test('fremder Origin → 403, eigener Origin → erlaubt', async () => {
    const bad = await postJson(port, '/api/cmd', { cmd: 'x' }, { Origin: 'https://evil.example' });
    assert.equal(bad.status, 403);
    const badPort = await postJson(port, '/api/cmd', { cmd: 'x' }, { Origin: `http://localhost:${port + 1}` });
    assert.equal(badPort.status, 403);
    const nul = await request(port, { path: '/', headers: { Origin: 'null' } });
    assert.equal(nul.status, 403);
    const ok = await postJson(port, '/api/cmd', { cmd: 'x' }, { Origin: `http://localhost:${port}` });
    assert.equal(ok.status, 200);
  });

  test('Sec-Fetch-Site cross-site: POST → 403, GET-Navigation → erlaubt', async () => {
    const post = await postJson(port, '/api/cmd', { cmd: 'x' }, { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' });
    assert.equal(post.status, 403);
    const fetchGet = await request(port, { path: '/', headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' } });
    assert.equal(fetchGet.status, 403);
    const nav = await request(port, { path: '/', headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' } });
    assert.equal(nav.status, 200);
  });
});

describe('hub: POST /api/cmd', () => {
  test('POST ohne JSON-Content-Type → 415', async () => {
    const r = await request(port, { method: 'POST', path: '/api/cmd', headers: { 'Content-Type': 'text/plain' }, body: '{"cmd":"x"}' });
    assert.equal(r.status, 415);
    const none = await request(port, { method: 'POST', path: '/api/cmd', body: '{}' });
    assert.equal(none.status, 415);
  });

  test('zu großer Body (> 1 MB) → 413', async () => {
    // Rohes Socket: Content-Length 2 MB ankündigen, aber nur gut 1 MB senden und dann
    // auf die Antwort warten. (Sendet der Client weiter, schließt der Server die
    // Verbindung sofort und die 413 geht beim Client oft im EPIPE/ECONNRESET unter.)
    const reply = await new Promise((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1');
      let got = '';
      const t = setTimeout(() => { s.destroy(); reject(new Error('keine Antwort')); }, 5000);
      s.setEncoding('utf8');
      s.on('data', (d) => { got += d; });
      s.on('error', () => {});
      s.on('close', () => { clearTimeout(t); resolve(got); });
      s.write(`POST /api/cmd HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Type: application/json\r\nContent-Length: 2000000\r\n\r\n`);
      s.write('{"cmd":"gross","text":"' + 'a'.repeat(1e6 + 1000));
    });
    assert.match(reply, /^HTTP\/1\.1 413 /);
    assert.ok(!commands.some((c) => c.cmd === 'gross'), 'onCommand darf den Body nicht sehen');
  });

  test('gültiger Befehl → { ok: true, …Ergebnis }', async () => {
    const r = await postJson(port, '/api/cmd', { cmd: 'wert' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, wert: 42 });
    assert.equal(r.headers['cache-control'], 'no-store');
  });

  test('ungültiges JSON → 400, Array → 400', async () => {
    const bad = await postJson(port, '/api/cmd', '{kaputt');
    assert.equal(bad.status, 400);
    assert.equal(JSON.parse(bad.body).ok, false);
    const arr = await postJson(port, '/api/cmd', '[1,2]');
    assert.equal(arr.status, 400);
  });

  test('absichtlicher Fehler wird gezeigt, Systemfehler nicht (keine Pfade im Client)', async () => {
    const a = JSON.parse((await postJson(port, '/api/cmd', { cmd: 'fehler' })).body);
    assert.deepEqual(a, { ok: false, error: 'Absichtlicher Fehler' });
    const b = JSON.parse((await postJson(port, '/api/cmd', { cmd: 'system' })).body);
    assert.equal(b.ok, false);
    assert.doesNotMatch(b.error, /geheimer/);
  });
});

describe('hub: /hook mit Token', () => {
  test('ohne Token → 403, onPost wird nicht aufgerufen', async () => {
    const before = posts.length;
    const r = await postJson(port, '/hook', { x: 1 });
    assert.equal(r.status, 403);
    assert.equal(posts.length, before);
  });

  test('falsches Token (auch gleich lang) → 403', async () => {
    const r1 = await postJson(port, '/hook', { x: 1 }, { 'X-Kurzfilm-Token': 'falsch' });
    assert.equal(r1.status, 403);
    const r2 = await postJson(port, '/hook', { x: 1 }, { 'X-Kurzfilm-Token': 'x'.repeat(TOKEN.length) });
    assert.equal(r2.status, 403);
  });

  test('richtiges Token → 200 mit Ergebnis von onPost', async () => {
    const r = await postJson(port, '/hook', { x: 7 }, { 'X-Kurzfilm-Token': TOKEN });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, output: { echo: 7 } });
    assert.deepEqual(posts.at(-1), { x: 7 });
  });

  test('unbekannte POST-Route mit Token → 404', async () => {
    const r = await postJson(port, '/anderes', { x: 1 }, { 'X-Kurzfilm-Token': TOKEN });
    assert.equal(r.status, 404);
  });

  test('/api/cmd braucht kein Token', async () => {
    const r = await postJson(port, '/api/cmd', { cmd: 'x' });
    assert.equal(r.status, 200);
  });
});

describe('hub: /events (Server-Sent Events)', () => {
  test('liefert zuerst den Snapshot, danach Broadcasts', async () => {
    const msgs = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/events', agent: false });
      req.on('response', (res) => {
        try {
          assert.equal(res.statusCode, 200);
          assert.equal(res.headers['content-type'], 'text/event-stream');
        } catch (e) { req.destroy(); return reject(e); }
        let buf = '';
        const out = [];
        res.setEncoding('utf8');
        res.on('data', (d) => {
          buf += d;
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            if (block.startsWith('data: ')) out.push(JSON.parse(block.slice(6)));
            if (out.length === 1) hub.broadcast({ type: 'test', n: 1 });
            if (out.length === 2) { req.destroy(); resolve(out); }
          }
        });
      });
      req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
      req.end();
    });
    assert.deepEqual(msgs[0], { type: 'snapshot', pipelines: [], hallo: 'welt' });
    assert.deepEqual(msgs[1], { type: 'test', n: 1 });
  });
});

describe('hub: Filme unter /films (Range, Sandbox, Pfad-Traversal)', () => {
  test('ganze Datei → 200 mit Accept-Ranges', async () => {
    const r = await request(port, { path: '/films/abc/film.mp4' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'video/mp4');
    assert.equal(r.headers['accept-ranges'], 'bytes');
    assert.deepEqual(r.body, FILM);
  });

  test('Range bytes=10-19 → 206 mit Content-Range', async () => {
    const r = await request(port, { path: '/films/abc/film.mp4', headers: { Range: 'bytes=10-19' } });
    assert.equal(r.status, 206);
    assert.equal(r.headers['content-range'], 'bytes 10-19/100');
    assert.deepEqual(r.body, FILM.subarray(10, 20));
  });

  test('Range bytes=90- und Suffix bytes=-5 → 206', async () => {
    const open = await request(port, { path: '/films/abc/film.mp4', headers: { Range: 'bytes=90-' } });
    assert.equal(open.status, 206);
    assert.deepEqual(open.body, FILM.subarray(90));
    const suffix = await request(port, { path: '/films/abc/film.mp4', headers: { Range: 'bytes=-5' } });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers['content-range'], 'bytes 95-99/100');
    assert.deepEqual(suffix.body, FILM.subarray(95));
  });

  test('Range über das Dateiende hinaus → 416 mit bytes */Größe', async () => {
    const r = await request(port, { path: '/films/abc/film.mp4', headers: { Range: 'bytes=200-300' } });
    assert.equal(r.status, 416);
    assert.equal(r.headers['content-range'], 'bytes */100');
    const zero = await request(port, { path: '/films/abc/film.mp4', headers: { Range: 'bytes=-0' } });
    assert.equal(zero.status, 416);
  });

  test('ungültige oder Mehrfach-Range wird ignoriert → 200', async () => {
    for (const range of ['bytes=0-1,5-6', 'bytes=20-10', 'items=0-5']) {
      const r = await request(port, { path: '/films/abc/film.mp4', headers: { Range: range } });
      assert.equal(r.status, 200, range);
      assert.equal(r.body.length, 100);
    }
  });

  test('vom Agenten erzeugtes HTML wird als Text ausgeliefert, nicht ausgeführt', async () => {
    const r = await request(port, { path: '/films/abc/film.html' });
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /^text\/plain/);
  });

  test('Pfad-Traversal mit kodiertem Schrägstrich → 403', async () => {
    const r = await request(port, { path: '/films/..%2f..%2fgeheim.txt' });
    assert.equal(r.status, 403);
    assert.doesNotMatch(r.body.toString(), /GEHEIM/);
  });

  test('Pfad-Traversal mit ../ und %2e%2e liefert nie die Datei', async () => {
    for (const p of ['/films/../../geheim.txt', '/films/%2e%2e/%2e%2e/geheim.txt', '/films/abc/..%5c..%5c..%5cgeheim.txt']) {
      const r = await request(port, { path: p });
      assert.notEqual(r.status, 200, p);
      assert.doesNotMatch(r.body.toString(), /GEHEIM/, p);
    }
  });

  test('Symlink im Film-Ordner, der nach draußen zeigt → 403', async () => {
    const f = await request(port, { path: '/films/abc/link.txt' });
    assert.equal(f.status, 403);
    const d = await request(port, { path: '/films/abc/linkdir/geheim.txt' });
    assert.equal(d.status, 403);
  });

  test('/films/ selbst (Wurzel) → 403', async () => {
    const r = await request(port, { path: '/films/' });
    assert.equal(r.status, 403);
  });
});

describe('hub: Port-Wahl', () => {
  test('belegter Port → nächster freier Port', async () => {
    const other = createHub({ port, filmRoot, snapshot: () => ({}), onCommand: () => {} });
    try {
      await other.listening;
      assert.notEqual(other.port, port);
      assert.ok(other.port > port && other.port <= port + 20);
    } finally { other.close(); }
  });

  test('portFromEnv: gültige Werte übernehmen, sonst Standard', () => {
    assert.equal(portFromEnv(undefined, 4320), 4320);
    assert.equal(portFromEnv('', 4320), 4320);
    assert.equal(portFromEnv('0', 4320), 0);
    assert.equal(portFromEnv('8080', 4320), 8080);
    for (const bad of ['abc', '-1', '65536', '1.5']) assert.equal(portFromEnv(bad, 4320), 4320, bad);
  });
});
