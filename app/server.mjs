// Standalone app: runs the pipelines itself on the Claude Agent SDK.
// Requires ANTHROPIC_API_KEY (see README) – the Claude Code plugin is the way
// to use a Claude subscription instead.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [NODE_MAJOR] = process.versions.node.split('.').map(Number);
if (NODE_MAJOR < 22) {
  console.error(`Kurzfilm-Studio braucht Node 22 oder neuer (gefunden: ${process.versions.node}).`);
  process.exit(1);
}

// Never let one failed request or agent take the whole studio down.
process.on('unhandledRejection', (e) => console.error('Unbehandelter Fehler:', e?.stack || e));
process.on('uncaughtException', (e) => console.error('Unbehandelte Ausnahme:', e?.stack || e));

const { Studio } = await import('./lib/studio.mjs');
const { createHub, portFromEnv } = await import('../plugin/server/hub.mjs');
const { closeBrowser, checkTools } = await import('../plugin/server/render.mjs');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORK = path.resolve(process.env.KURZFILM_DIR || path.join(ROOT, 'work'));
const PORT = portFromEnv(process.env.PORT, 4317);

const warnings = await checkTools();
if (!process.env.ANTHROPIC_API_KEY) {
  warnings.unshift('ANTHROPIC_API_KEY ist nicht gesetzt. Die App braucht einen API-Schlüssel (console.anthropic.com). Mit einem Claude-Abo nutze stattdessen das Claude-Code-Plugin.');
}
const studio = new Studio(WORK);

const hub = createHub({
  port: PORT,
  filmRoot: WORK,
  snapshot: () => ({ ...studio.snapshot(), mode: 'app', warnings }),
  // No token: the UI is a plain local page (see the security notes in hub.mjs).
  onCommand: async (m) => {
    if (m.id !== undefined && typeof m.id !== 'string') throw new Error('Ungültige Pipeline-ID');
    if (m.step !== undefined && typeof m.step !== 'string') throw new Error('Ungültiger Schritt');
    if (m.patch !== undefined && (m.patch === null || typeof m.patch !== 'object' || Array.isArray(m.patch))) throw new Error('Ungültige Einstellung');
    switch (m.cmd) {
      case 'plan': {
        if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY fehlt – siehe README.');
        const text = String(m.text || '').trim().slice(0, 8000);
        if (!text) throw new Error('Bitte beschreibe, welche Filme entstehen sollen.');
        studio.plan(text);
        return;
      }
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
      case 'getLog':
        return { events: m.id === 'planner' ? studio.planner.log : studio.getLog(m.id, m.step) };
      default: throw new Error(`Unbekannter Befehl ${String(m.cmd).slice(0, 40)}`);
    }
  },
});
studio.on('msg', hub.broadcast);
let url;
try { url = await hub.listening; }
catch (e) {
  console.error(`Kurzfilm-Studio kann keinen Port öffnen (${e.code || e.message}). Setze PORT auf einen freien Port.`);
  process.exit(1);
}
console.log(`Kurzfilm-Studio (App) läuft auf ${url}  – im Browser öffnen.`);
console.log(`Filme und Protokolle: ${WORK}`);
console.log('Beenden mit Strg+C. Hilfe und Einstellungen: README.md im Projektordner.');
console.log('Hinweis: Aufträge, Zwischenergebnisse und Tool-Ausgaben der Agenten gehen zur Verarbeitung an die Anthropic-API.');
for (const w of warnings) console.warn('⚠ ' + w);

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  studio.stopAll();
  studio.saveNow();
  hub.close();
  setTimeout(() => process.exit(0), 3500).unref();
  closeBrowser().catch(() => {}).finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
