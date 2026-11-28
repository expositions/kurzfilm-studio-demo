// mcp.mjs als echter Prozess über stdio (JSON-RPC) plus Hook-Relay (plugin/hooks/relay.mjs) Ende-zu-Ende.
// HOME, Projekt- und Film-Ordner liegen in einem Temp-Ordner; kein Browser, UI-Port zufällig.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, tmpDir, rmDir, postJson, request } from './helpers.mjs';

const MCP = path.join(ROOT, 'plugin', 'server', 'mcp.mjs');
const RELAY = path.join(ROOT, 'plugin', 'hooks', 'relay.mjs');
const TOOL_NAMES = ['studio_start', 'studio_next', 'step_begin', 'step_done', 'render_film', 'analyze_film', 'inspect_frames', 'studio_status'];

let dir, home, project, env, proc, portFilePath;
let stderr = '';
const responses = [];
const waiters = [];
let nextId = 1;

function baseEnv() {
  const e = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: project, KURZFILM_NO_BROWSER: '1', KURZFILM_PORT: '0' };
  delete e.KURZFILM_DIR;
  delete e.ANTHROPIC_API_KEY;
  return e;
}

function onMessage(msg) {
  const i = waiters.findIndex((w) => w.match(msg));
  if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
  else responses.push(msg);
}
function waitFor(match, ms = 10000) {
  const i = responses.findIndex(match);
  if (i >= 0) return Promise.resolve(responses.splice(i, 1)[0]);
  return new Promise((resolve, reject) => {
    const w = { match, resolve };
    waiters.push(w);
    setTimeout(() => { const k = waiters.indexOf(w); if (k >= 0) { waiters.splice(k, 1); reject(new Error(`keine Antwort vom MCP-Server. stderr:\n${stderr.slice(-2000)}`)); } }, ms).unref();
  });
}
function rpc(method, params) {
  const id = nextId++;
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return waitFor((m) => m.id === id);
}
const call = (name, args) => rpc('tools/call', { name, arguments: args });
const textOf = (r) => r.result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

/** Hook-Relay wie Claude Code starten: Ereignis auf stdin, Ausgabe von stdout. */
function runRelay(event, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [RELAY], { env: { ...baseEnv(), ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out, err }));
    p.stdin.end(typeof event === 'string' ? event : JSON.stringify(event));
  });
}

before(async () => {
  dir = tmpDir();
  home = path.join(dir, 'home');
  project = path.join(dir, 'projekt');
  fs.mkdirSync(home);
  fs.mkdirSync(project);
  env = baseEnv();
  proc = spawn(process.execPath, [MCP], { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => { stderr += d; });
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) onMessage(JSON.parse(line)); // stdout darf nur JSON-RPC enthalten
    }
  });
});

after(async () => {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    proc.kill('SIGKILL');
    await new Promise((r) => proc.once('close', r));
  }
  rmDir(dir);
});

describe('MCP-Server über stdio', () => {
  test('initialize liefert Server-Info und übernimmt die Protokollversion', async () => {
    const r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(r.jsonrpc, '2.0');
    assert.equal(r.result.protocolVersion, '2025-06-18');
    assert.equal(r.result.serverInfo.name, 'kurzfilm-studio');
    assert.ok(r.result.capabilities.tools);
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  });

  test('Benachrichtigungen ohne id bekommen keine Antwort', async () => {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/irgendwas' }) + '\n');
    const r = await rpc('ping');
    assert.deepEqual(r.result, {});
    assert.equal(responses.length, 0, 'keine zusätzliche Antwort');
  });

  test('tools/list liefert alle 8 Tools mit Schema', async () => {
    const r = await rpc('tools/list');
    assert.deepEqual(r.result.tools.map((t) => t.name).sort(), [...TOOL_NAMES].sort());
    for (const t of r.result.tools) {
      assert.equal(t.inputSchema.type, 'object', t.name);
      assert.ok(t.description, t.name);
    }
  });

  test('unbekannte Methode → -32601', async () => {
    const r = await rpc('gibts/nicht');
    assert.equal(r.error.code, -32601);
  });

  test('unbekanntes Tool → JSON-RPC-Fehler -32602', async () => {
    const r = await call('loesche_alles', {});
    assert.equal(r.error.code, -32602);
    assert.match(r.error.message, /Unbekanntes Tool/);
  });

  test('ungültige Argumente → isError mit verständlicher Meldung', async () => {
    const cases = [
      ['studio_start', { summary: 's', films: [], config: {} }, /films braucht mindestens 1/],
      ['studio_start', { summary: 's', films: [{ title: 't' }], config: {} }, /films\[0\]\.brief fehlt/],
      ['studio_start', { summary: 's', films: [{ title: 't', brief: 'b' }], config: { aspect: '__proto__' } }, /aspect muss einer von/],
      ['studio_start', { summary: 's', films: [{ title: 't', brief: 'b' }], config: { fps: 24.5 } }, /fps muss einer von/],
      ['studio_start', { summary: 's', films: [{ title: 't', brief: 'b' }], config: {}, maxParallel: 99 }, /maxParallel muss ≤ 8/],
      ['step_done', { task_id: 'x', status: 'super', summary: '' }, /status muss einer von done, failed, rework/],
      ['step_begin', {}, /task_id fehlt/],
      ['step_begin', { task_id: 5 }, /task_id muss Text sein/],
      ['inspect_frames', { task_id: 'x', times: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, /höchstens 8/],
      ['studio_next', { wait_seconds: -1 }, /wait_seconds muss ≥ 0/],
    ];
    for (const [name, args, re] of cases) {
      const r = await call(name, args);
      assert.equal(r.result?.isError, true, `${name} ${JSON.stringify(args)}`);
      assert.match(textOf(r), /^Ungültige Argumente: /);
      assert.match(textOf(r), re);
    }
    const notObj = await rpc('tools/call', { name: 'studio_status', arguments: [1] });
    assert.equal(notObj.result.isError, true);
  });

  test('Fehler im Tool (unbekannte task_id) → isError, Server läuft weiter', async () => {
    const r = await call('step_begin', { task_id: 'gibt-es-nicht' });
    assert.equal(r.result.isError, true);
    assert.match(textOf(r), /Unbekannte task_id/);
  });

  test('ungültiges JSON → -32700, Nicht-Objekt → -32600', async () => {
    proc.stdin.write('{das ist kein json\n');
    const parse = await waitFor((m) => m.error?.code === -32700);
    assert.equal(parse.id, null);
    proc.stdin.write('[1,2,3]\n');
    const invalid = await waitFor((m) => m.error?.code === -32600);
    assert.equal(invalid.id, null);
    assert.deepEqual((await rpc('ping')).result, {}, 'Server antwortet weiter');
  });

  test('Port-Datei liegt im Temp-Home mit Rechten 0600 und Token', async () => {
    const dirPorts = path.join(home, '.kurzfilm-studio', 'ports');
    const files = fs.readdirSync(dirPorts);
    assert.equal(files.length, 1);
    portFilePath = path.join(dirPorts, files[0]);
    if (process.platform !== 'win32') assert.equal(fs.statSync(portFilePath).mode & 0o777, 0o600);
    const info = JSON.parse(fs.readFileSync(portFilePath, 'utf8'));
    assert.equal(info.pid, proc.pid);
    assert.equal(info.project, project);
    assert.match(info.token, /^[0-9a-f]{48}$/);
    assert.ok(info.port > 0);
    const ui = await request(info.port, { path: '/' });
    assert.equal(ui.status, 200);
  });
});

describe('Plugin-Ablauf: studio_start → studio_next → Hook-Relay', () => {
  let info, pipelineId, taskId;

  before(() => { info = JSON.parse(fs.readFileSync(portFilePath, 'utf8')); });

  test('studio_start legt die Pipeline im Projekt an, studio_next vergibt die erste Aufgabe', async () => {
    const start = await call('studio_start', { request: 'Test', summary: 'Ein Testfilm', films: [{ title: 'Testfilm', brief: 'Kurz.' }], config: { durationSec: 5 } });
    assert.ok(!start.result.isError, textOf(start));
    assert.match(textOf(start), /1 Pipeline\(s\) angelegt/);
    const next = await call('studio_next', { wait_seconds: 0 });
    const data = JSON.parse(textOf(next));
    assert.equal(data.status, 'tasks');
    assert.equal(data.tasks.length, 1);
    taskId = data.tasks[0].task_id;
    pipelineId = taskId.split(':')[0];
    assert.equal(data.tasks[0].subagent_type, 'kurzfilm-research');
    assert.ok(fs.statSync(path.join(project, 'kurzfilme', pipelineId)).isDirectory(), 'Film-Ordner unter CLAUDE_PROJECT_DIR/kurzfilme');
    const status = await call('studio_status', {});
    assert.match(textOf(status), /Testfilm \[running\]/);
  });

  test('/hook ohne oder mit falschem Token → 403, mit Token → 200', async () => {
    const ev = { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} };
    assert.equal((await postJson(info.port, '/hook', ev)).status, 403);
    assert.equal((await postJson(info.port, '/hook', ev, { 'X-Kurzfilm-Token': 'a'.repeat(48) })).status, 403);
    const ok = await postJson(info.port, '/hook', ev, { 'X-Kurzfilm-Token': info.token });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.body), { ok: true });
  });

  test('Relay leitet Hooks mit Token weiter; nach Stopp liefert PreToolUse deny', async () => {
    const begin = { hook_event_name: 'PreToolUse', agent_id: 'agent-x', tool_name: 'mcp__plugin_kurzfilm-studio_studio__step_begin', tool_input: { task_id: taskId } };
    const r1 = await runRelay(begin);
    assert.equal(r1.code, 0);
    assert.equal(r1.out, '', 'erlaubter Aufruf → keine Ausgabe');

    const stop = await postJson(info.port, '/api/cmd', { cmd: 'stop', id: pipelineId });
    assert.deepEqual(JSON.parse(stop.body), { ok: true });

    const r2 = await runRelay({ hook_event_name: 'PreToolUse', agent_id: 'agent-x', tool_name: 'WebSearch', tool_input: { query: 'Bienen' } });
    assert.equal(r2.code, 0);
    const out = JSON.parse(r2.out);
    assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /gestoppt/);

    const done = await call('step_done', { task_id: taskId, status: 'failed', summary: 'gestoppt' });
    assert.match(textOf(done), /Gestoppt registriert/);
  });

  test('Relay ohne laufendes Studio (anderes Projekt) und mit kaputter Eingabe: still, Exit 0', async () => {
    const other = await runRelay({ hook_event_name: 'PreToolUse', tool_name: 'Read' }, { CLAUDE_PROJECT_DIR: path.join(dir, 'anderes') });
    assert.deepEqual([other.code, other.out], [0, '']);
    const broken = await runRelay('{kaputt');
    assert.deepEqual([broken.code, broken.out], [0, '']);
  });

  test('/api/cmd weist ungültige Befehle ab', async () => {
    const bad = JSON.parse((await postJson(info.port, '/api/cmd', { cmd: 'stepConfig', id: pipelineId, step: '__proto__', patch: {} })).body);
    assert.deepEqual(bad, { ok: false, error: 'Unbekannter Schritt – die Ansicht neu laden.' });
    const badId = JSON.parse((await postJson(info.port, '/api/cmd', { cmd: 'pause', id: { x: 1 } })).body);
    assert.equal(badId.ok, false);
    const plan = JSON.parse((await postJson(info.port, '/api/cmd', { cmd: 'plan', text: 'x' })).body);
    assert.match(plan.error, /Plugin-Modus/);
    const unknown = JSON.parse((await postJson(info.port, '/api/cmd', { cmd: 'rm -rf' })).body);
    assert.match(unknown.error, /Unbekannter Befehl/);
  });
});

describe('Beenden', () => {
  test('stdin schließen → Exit 0, Port-Datei entfernt, state.json gespeichert', async () => {
    const closed = new Promise((r) => proc.once('close', (code, signal) => r({ code, signal })));
    proc.stdin.end();
    const { code } = await closed;
    assert.equal(code, 0, stderr.slice(-1000));
    assert.ok(!fs.existsSync(portFilePath), 'Port-Datei entfernt');
    const state = JSON.parse(fs.readFileSync(path.join(project, 'kurzfilme', 'state.json'), 'utf8'));
    assert.equal(state.pipelines.length, 1);
    assert.equal(state.pipelines[0].status, 'stopped');
  });
});
