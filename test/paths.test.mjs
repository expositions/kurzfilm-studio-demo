// paths.mjs (Pfadprüfungen) und portfile.mjs (Port-Datei für die Hook-Relay).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isInside, realish, isInsideReal, SAFE_ID, toolPaths, outsidePath } from '../plugin/server/paths.mjs';
import { portFile, writePortFile, readPortFile } from '../plugin/server/portfile.mjs';
import { tmpDir, rmDir } from './helpers.mjs';

let dir;
const origHome = process.env.HOME;
before(() => {
  dir = tmpDir();
  process.env.HOME = path.join(dir, 'home'); // os.homedir() liest HOME bei jedem Aufruf
});
after(() => {
  process.env.HOME = origHome;
  rmDir(dir);
});

describe('paths: isInside / realish / isInsideReal', () => {
  test('erkennt Pfade innerhalb und außerhalb', () => {
    assert.equal(isInside('/a/b', '/a/b'), true);
    assert.equal(isInside('/a/b', '/a/b/c/d.txt'), true);
    assert.equal(isInside('/a/b', '/a/bc'), false);
    assert.equal(isInside('/a/b', '/a'), false);
    assert.equal(isInside('/a/b', '/a/b/../c'), false);
  });

  test('realish löst Symlinks auf, auch wenn der Rest noch nicht existiert', () => {
    const real = path.join(dir, 'real');
    fs.mkdirSync(real);
    fs.symlinkSync(real, path.join(dir, 'link'));
    assert.equal(realish(path.join(dir, 'link', 'neu', 'datei.txt')), path.join(real, 'neu', 'datei.txt'));
  });

  test('isInsideReal blockiert Symlinks, die aus dem Ordner zeigen', () => {
    const root = path.join(dir, 'film');
    const outside = path.join(dir, 'geheim');
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, 'ausgang'));
    assert.equal(isInsideReal(root, path.join(root, 'a.txt')), true);
    assert.equal(isInsideReal(root, path.join(root, 'ausgang', 'x.txt')), false);
  });

  test('SAFE_ID lässt nur einfache Namen zu', () => {
    for (const ok of ['2026-11-28-abcd1234', 'research', 'A_b-1']) assert.ok(SAFE_ID.test(ok), ok);
    for (const bad of ['', '..', '../x', 'a/b', '-x', '_x', '__proto__', 'a b', 'x'.repeat(81)]) assert.ok(!SAFE_ID.test(bad), bad);
  });
});

describe('paths: toolPaths / outsidePath', () => {
  test('sammelt file_path, notebook_path und path relativ zum cwd', () => {
    assert.deepEqual(toolPaths({ file_path: 'a.txt', notebook_path: '/n.ipynb', path: '../p' }, '/w'), ['/w/a.txt', '/n.ipynb', '/p']);
    assert.deepEqual(toolPaths(null, '/w'), []);
    assert.deepEqual(toolPaths({ file_path: 42 }, '/w'), []);
  });

  test('Glob: absolute oder "../"-Muster werden geprüft, einfache Muster nicht', () => {
    assert.deepEqual(toolPaths({ pattern: '**/*.md' }, '/w', 'Glob'), []);
    assert.deepEqual(toolPaths({ pattern: '/etc/*.conf' }, '/w', 'Glob'), ['/etc']);
    assert.deepEqual(toolPaths({ pattern: '../../x/**' }, '/w/a/b', 'Glob'), ['/w/x']);
  });

  test('outsidePath meldet den ersten Pfad außerhalb, sonst null', () => {
    const root = path.join(dir, 'op');
    fs.mkdirSync(root);
    assert.equal(outsidePath(root, 'Read', { file_path: path.join(root, 'a.md') }), null);
    assert.equal(outsidePath(root, 'Read', { file_path: 'b.md' }), null);
    assert.equal(outsidePath(root, 'Read', { file_path: '/etc/passwd' }), '/etc/passwd');
    assert.equal(outsidePath(root, 'Glob', { pattern: '../**/*' }), dir);
  });
});

describe('portfile', () => {
  test('portFile liegt im (Temp-)Home und hängt vom Projektordner ab', () => {
    const a = portFile('/projekt/a');
    assert.ok(a.startsWith(path.join(dir, 'home', '.kurzfilm-studio', 'ports')));
    assert.match(path.basename(a), /^[0-9a-f]{12}\.json$/);
    assert.notEqual(a, portFile('/projekt/b'));
    assert.equal(a, portFile('/projekt/x/../a'));
  });

  test('writePortFile schreibt atomar mit Rechten 0600, readPortFile liest zurück', () => {
    const f = portFile(path.join(dir, 'proj'));
    writePortFile(f, { port: 4321, pid: process.pid, token: 'abc' });
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(f).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700);
    }
    assert.deepEqual(readPortFile(f), { port: 4321, pid: process.pid, token: 'abc' });
    assert.deepEqual(fs.readdirSync(path.dirname(f)).filter((n) => n.endsWith('.tmp')), []);
  });

  test('readPortFile: null bei fehlender Datei, kaputtem JSON, ungültigem Port oder totem Prozess', () => {
    const f = path.join(dir, 'pf.json');
    assert.equal(readPortFile(f), null);
    fs.writeFileSync(f, '{kaputt');
    assert.equal(readPortFile(f), null);
    for (const port of [0, -1, 70000, '4320', 1.5]) {
      fs.writeFileSync(f, JSON.stringify({ port }));
      assert.equal(readPortFile(f), null, `port ${port}`);
    }
    fs.writeFileSync(f, JSON.stringify({ port: 4320, pid: 2 ** 22 + 12345 }));
    assert.equal(readPortFile(f), null, 'Prozess existiert nicht');
    fs.writeFileSync(f, JSON.stringify({ port: 4320 }));
    assert.deepEqual(readPortFile(f), { port: 4320 });
  });
});
