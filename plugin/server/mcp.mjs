#!/usr/bin/env node
// Kurzfilm-Studio MCP server (stdio, JSON-RPC 2.0, no npm dependencies).
// Started by Claude Code from the plugin. Also hosts the live UI on localhost.
// stdout carries JSON-RPC only – every log line goes to stderr.
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createHub, portFromEnv } from './hub.mjs';
import { PluginStudio } from './plugin-studio.mjs';
import { renderFilm, analyzeFilm, extractFrames, checkTools, closeBrowser } from './render.mjs';
import { portFile, writePortFile } from './portfile.mjs';

const log = (...a) => process.stderr.write(a.join(' ') + '\n');
console.log = console.info = console.debug = (...a) => log(...a);
process.on('unhandledRejection', (e) => log('Unbehandelter Fehler:', e?.stack || e));
process.on('uncaughtException', (e) => log('Unbehandelte Ausnahme:', e?.stack || e));

const envOk = (v) => v && !v.includes('${');
const PROJECT = path.resolve(envOk(process.env.CLAUDE_PROJECT_DIR) ? process.env.CLAUDE_PROJECT_DIR : process.cwd());
const FILM_ROOT = path.resolve(PROJECT, envOk(process.env.KURZFILM_DIR) ? process.env.KURZFILM_DIR : 'kurzfilme');
// Random per start; only the hook relay learns it (via the 0600 port file).
const HOOK_TOKEN = randomBytes(24).toString('hex');

const studio = new PluginStudio(FILM_ROOT);
const warnings = await checkTools();
const hub = createHub({
  port: portFromEnv(process.env.KURZFILM_PORT, 4320),
  postToken: HOOK_TOKEN,
  filmRoot: FILM_ROOT,
  snapshot: () => ({ ...studio.snapshot(), mode: 'plugin', warnings }),
  // No token here: the UI is a plain local page (see the security notes in hub.mjs).
  onCommand: async (m) => {
    if (m.id !== undefined && typeof m.id !== 'string') throw new Error('Ungültige Pipeline-ID');
    if (m.step !== undefined && typeof m.step !== 'string') throw new Error('Ungültiger Schritt');
    if (m.patch !== undefined && (m.patch === null || typeof m.patch !== 'object' || Array.isArray(m.patch))) throw new Error('Ungültige Einstellung');
    switch (m.cmd) {
      case 'pause': return studio.pause(m.id);
      case 'resume': return studio.resume(m.id);
      case 'stop': return studio.stop(m.id);
      case 'stopAll': return studio.stopAll();
      case 'retry': return studio.retryStep(m.id, m.step);
      case 'skip': return studio.skipStep(m.id, m.step);
      case 'send': return studio.send(m.id, m.step, String(m.text || '').slice(0, 4000));
      case 'stepConfig': return studio.setStepConfig(m.id, m.step, m.patch || {});
      case 'pipelineConfig': return studio.setPipelineConfig(m.id, m.patch || {});
      case 'maxParallel': return studio.setMaxParallel(m.value);
      case 'remove': return studio.remove(m.id);
      case 'getLog': return { events: studio.getLog(m.id, m.step) };
      case 'plan': throw new Error('Im Plugin-Modus startest du Filme in Claude Code mit /kurzfilm-studio:kurzfilm.');
      default: throw new Error(`Unbekannter Befehl ${String(m.cmd).slice(0, 40)}`);
    }
  },
  onPost: (p, body) => (p === '/hook' ? studio.hook(body) : undefined),
});
studio.on('msg', hub.broadcast);
const UI_URL = await hub.listening.catch((e) => { log('UI-Server:', e.message); warnings.push(`Live-Oberfläche nicht verfügbar: ${e.message}`); return null; });

// Hooks find this server through a small owner-only port file keyed by project directory.
const PORT_FILE = portFile(PROJECT);
if (UI_URL) {
  try { writePortFile(PORT_FILE, { port: hub.port, pid: process.pid, project: PROJECT, token: HOOK_TOKEN }); }
  catch (e) { log('Port-Datei nicht geschrieben:', e.message); warnings.push('Port-Datei nicht geschrieben – Live-Anzeige und Steuerung der Subagenten fehlen.'); }
}
const cleanup = () => { try { if (JSON.parse(fs.readFileSync(PORT_FILE, 'utf8')).pid === process.pid) fs.unlinkSync(PORT_FILE); } catch {} };
process.on('exit', cleanup);

let browserOpened = false;
function openBrowser() {
  if (browserOpened || !UI_URL || process.env.KURZFILM_NO_BROWSER) return;
  browserOpened = true;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [UI_URL]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', UI_URL]] : ['xdg-open', [UI_URL]];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', (e) => log('Browser nicht geöffnet:', e.message));
    child.unref();
  } catch (e) { log('Browser nicht geöffnet:', e.message); }
}

// ---------- tools ----------
const stepSchema = {
  type: 'object',
  properties: {
    enabled: { type: 'boolean' },
    model: { type: 'string', enum: ['haiku', 'sonnet', 'opus', 'fable'] },
    effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
    maxTurns: { type: 'integer', minimum: 3, maximum: 80 },
    webSearch: { type: 'boolean' },
  },
};
const taskOnly = { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'] };
const text = (t) => ({ content: [{ type: 'text', text: t }] });
const jpeg = (data) => ({ type: 'image', data, mimeType: 'image/jpeg' });

const TOOLS = [
  {
    name: 'studio_start',
    description: 'Legt die Film-Pipelines an (eine pro Film) und öffnet die Live-Oberfläche. Wird vom Planer (Hauptsitzung) einmal pro Anfrage aufgerufen.',
    inputSchema: {
      type: 'object',
      properties: {
        request: { type: 'string', description: 'Die Original-Anfrage des Nutzers' },
        summary: { type: 'string', description: '1–3 Sätze: wie die Anfrage verstanden und konfiguriert wurde' },
        films: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, brief: { type: 'string' } }, required: ['title', 'brief'] }, minItems: 1, maxItems: 8 },
        maxParallel: { type: 'integer', minimum: 1, maximum: 8 },
        config: {
          type: 'object',
          properties: {
            durationSec: { type: 'integer' }, fps: { type: 'integer', enum: [24, 25, 30] },
            aspect: { type: 'string', enum: ['16:9', '9:16', '1:1'] }, language: { type: 'string' }, style: { type: 'string' },
            reworkLoops: { type: 'integer', minimum: 0, maximum: 3 },
            steps: { type: 'object', properties: { research: stepSchema, visual: stepSchema, dramaturgy: stepSchema, render: stepSchema, framecheck: stepSchema } },
          },
        },
      },
      required: ['summary', 'films', 'config'],
    },
    run: (a) => {
      const ids = studio.start(a);
      openBrowser();
      return text(`${ids.length} Pipeline(s) angelegt. Live-Oberfläche: ${UI_URL || '(nicht verfügbar)'}\nRufe jetzt studio_next auf und starte die zurückgegebenen Aufgaben als Subagenten.`);
    },
  },
  {
    name: 'studio_next',
    description: 'Liefert die nächsten Pipeline-Schritte, die jetzt als Subagent laufen sollen. Wartet bis zu wait_seconds, falls gerade nichts ansteht. status: tasks | waiting | idle.',
    inputSchema: { type: 'object', properties: { wait_seconds: { type: 'integer', minimum: 0, maximum: 120 } } },
    run: async (a) => {
      const r = await studio.waitNext(1000 * (a.wait_seconds ?? 50));
      if (r.status === 'tasks') {
        return text(JSON.stringify({ status: 'tasks', note: 'Starte jede Aufgabe als eigenen Subagenten (subagent_type, model, effort, prompt genau übernehmen), parallel und im Hintergrund. Dann studio_next erneut aufrufen.', tasks: r.tasks }, null, 1));
      }
      if (r.status === 'waiting') return text(JSON.stringify({ status: 'waiting', note: 'Subagenten arbeiten noch. Rufe studio_next erneut auf.' }));
      return text(JSON.stringify({ status: 'idle', note: 'Keine offenen Schritte. Fasse das Ergebnis für den Nutzer zusammen.', overview: studio.statusText(), ui: UI_URL }));
    },
  },
  { name: 'step_begin', description: 'Subagent meldet den Start seines Schritts. Als erstes aufrufen.', inputSchema: taskOnly, run: (a) => text(studio.begin(a.task_id)) },
  {
    name: 'step_done',
    description: 'Subagent meldet das Ende seines Schritts: done (fertig), failed (Fehler/nicht lösbar) oder rework (nur Frame-Check: Film muss nachgebessert werden). Als letztes aufrufen.',
    inputSchema: {
      type: 'object',
      properties: { task_id: { type: 'string' }, status: { type: 'string', enum: ['done', 'failed', 'rework'] }, summary: { type: 'string' }, issues: { type: 'array', items: { type: 'string' } } },
      required: ['task_id', 'status', 'summary'],
    },
    run: (a) => text(studio.done(a.task_id, a)),
  },
  {
    name: 'render_film',
    description: 'Prüft film.html im Film-Ordner, rendert alle Frames und kodiert film.mp4. Liefert Fehler oder vier Kontrollbilder zurück.',
    inputSchema: taskOnly,
    run: async (a) => {
      const dir = studio.dirOf(a.task_id);
      const res = await renderFilm({ dir, onFrame: (i, n, buf) => studio.renderProgress(a.task_id, i, n, buf) });
      if (!res.ok) return { content: [{ type: 'text', text: `Rendern fehlgeschlagen:\n${res.errors.join('\n')}` }], isError: true };
      studio.setFilm(a.task_id, res.meta);
      const d = res.meta.duration;
      const frames = await extractFrames(dir, [0.1, 0.35, 0.6, 0.9].map((f) => +(d * f).toFixed(2)));
      return { content: [{ type: 'text', text: `OK: ${res.frames} Frames (${d} s, ${res.meta.width}×${res.meta.height}, ${res.meta.fps} fps).${res.errors.length ? `\nWarnungen: ${res.errors.join('; ')}` : ''}\nKontrollbilder bei ${frames.map((f) => f.t + ' s').join(', ')}:` }, ...frames.map((f) => jpeg(f.data))] };
    },
  },
  {
    name: 'analyze_film',
    description: 'Automatische Analyse von film.mp4 (schwarze Frames, Standbilder, Metadaten) und Kontaktabzüge aller Frames als Bilder.',
    inputSchema: taskOnly,
    run: async (a) => {
      const r = await analyzeFilm(studio.dirOf(a.task_id));
      if (!r.ok) return { content: [{ type: 'text', text: r.report }], isError: true };
      return { content: [{ type: 'text', text: r.report }, ...r.images.map((i) => jpeg(i.data))] };
    },
  },
  {
    name: 'inspect_frames',
    description: 'Holt einzelne Frames von film.mp4 in voller Auflösung (max. 8 Zeitpunkte in Sekunden).',
    inputSchema: { type: 'object', properties: { task_id: { type: 'string' }, times: { type: 'array', items: { type: 'number' }, minItems: 1, maxItems: 8 } }, required: ['task_id', 'times'] },
    run: async (a) => {
      const frames = await extractFrames(studio.dirOf(a.task_id), a.times);
      return { content: frames.flatMap((f) => [{ type: 'text', text: `Frame bei ${f.t} s:` }, jpeg(f.data)]) };
    },
  },
  {
    name: 'studio_status',
    description: 'Überblick über alle Film-Pipelines und die Adresse der Live-Oberfläche.',
    inputSchema: { type: 'object', properties: {} },
    run: () => text(`Live-Oberfläche: ${UI_URL}\nFilm-Ordner: ${FILM_ROOT}\n${warnings.length ? 'Warnungen: ' + warnings.join(' ') + '\n' : ''}${studio.statusText()}`),
  },
];

// ---------- argument validation (the JSON-Schema subset used above) ----------
function checkArgs(schema, v, at = 'arguments') {
  if (!schema) return null;
  if (schema.enum && !schema.enum.includes(v)) return `${at} muss einer von ${schema.enum.join(', ')} sein`;
  switch (schema.type) {
    case 'object': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return `${at} muss ein Objekt sein`;
      for (const k of schema.required || []) if (v[k] === undefined) return `${at}.${k} fehlt`;
      for (const [k, sub] of Object.entries(schema.properties || {})) {
        if (v[k] === undefined) continue;
        const e = checkArgs(sub, v[k], `${at}.${k}`);
        if (e) return e;
      }
      return null;
    }
    case 'array': {
      if (!Array.isArray(v)) return `${at} muss eine Liste sein`;
      if (schema.minItems !== undefined && v.length < schema.minItems) return `${at} braucht mindestens ${schema.minItems} Einträge`;
      if (schema.maxItems !== undefined && v.length > schema.maxItems) return `${at} darf höchstens ${schema.maxItems} Einträge haben`;
      for (let i = 0; i < v.length; i++) { const e = checkArgs(schema.items, v[i], `${at}[${i}]`); if (e) return e; }
      return null;
    }
    case 'string': return typeof v === 'string' ? (v.length > 100000 ? `${at} ist zu lang` : null) : `${at} muss Text sein`;
    case 'boolean': return typeof v === 'boolean' ? null : `${at} muss true oder false sein`;
    case 'integer':
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return `${at} muss eine Zahl sein`;
      if (schema.type === 'integer' && !Number.isInteger(v)) return `${at} muss eine ganze Zahl sein`;
      if (schema.minimum !== undefined && v < schema.minimum) return `${at} muss ≥ ${schema.minimum} sein`;
      if (schema.maximum !== undefined && v > schema.maximum) return `${at} muss ≤ ${schema.maximum} sein`;
      return null;
    default: return null;
  }
}

// ---------- JSON-RPC over stdio ----------
function send(msg) {
  try { process.stdout.write(JSON.stringify(msg) + '\n'); }
  catch (e) { log('stdout nicht beschreibbar:', e.message); shutdown(); }
}
process.stdout.on('error', (e) => { log('stdout geschlossen:', e.code || e.message); shutdown(); });

async function handle(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Ungültige Anfrage' } });
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications
  try {
    let result;
    if (method === 'initialize') {
      result = {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'kurzfilm-studio', version: '0.2.0' },
        instructions: 'Kurzfilm-Studio: erzeugt kurze animierte Erklärfilme über Pipelines aus Subagenten. Start über den Skill /kurzfilm-studio:kurzfilm.',
      };
    } else if (method === 'ping') result = {};
    else if (method === 'tools/list') result = { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
    else if (method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) throw Object.assign(new Error(`Unbekanntes Tool ${String(params?.name).slice(0, 80)}`), { code: -32602 });
      const args = params.arguments ?? {};
      const invalid = checkArgs(tool.inputSchema, args);
      if (invalid) result = { content: [{ type: 'text', text: `Ungültige Argumente: ${invalid}` }], isError: true };
      else {
        try { result = await tool.run(args); }
        catch (e) {
          if (!(e && e.constructor === Error)) log(`${tool.name}:`, e?.stack || e);
          result = { content: [{ type: 'text', text: `Fehler: ${e?.message || e}` }], isError: true };
        }
      }
    } else if (method === 'resources/list') result = { resources: [] };
    else if (method === 'prompts/list') result = { prompts: [] };
    else throw Object.assign(new Error(`Methode nicht unterstützt: ${String(method).slice(0, 80)}`), { code: -32601 });
    send({ jsonrpc: '2.0', id, result });
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: Number.isInteger(e.code) ? e.code : -32603, message: e.message } });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  if (buf.length > 50e6) { log('Nachricht zu groß – verworfen'); buf = ''; return; }
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); }
    catch (e) { log('Ungültige Nachricht', e.message); send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    handle(msg).catch((e) => log('Interner Fehler:', e?.stack || e));
  }
});
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  studio.saveNow();
  cleanup();
  try { hub.close(); } catch {}
  setTimeout(() => process.exit(0), 3500).unref();
  closeBrowser().catch(() => {}).finally(() => process.exit(0));
}
process.stdin.on('end', shutdown);
process.stdin.on('error', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);
log(`Kurzfilm-Studio MCP bereit · UI ${UI_URL || '(nicht verfügbar)'} · Filme in ${FILM_ROOT}`);
