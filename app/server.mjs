// Standalone app: runs the pipelines itself on the Claude Agent SDK.
// Requires ANTHROPIC_API_KEY (see README) – the Claude Code plugin is the way
// to use a Claude subscription instead.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Studio } from './lib/studio.mjs';
import { createHub } from '../plugin/server/hub.mjs';
import { closeBrowser, checkTools } from '../plugin/server/render.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORK = process.env.KURZFILM_DIR || path.join(ROOT, 'work');
const PORT = +process.env.PORT || 4317;

const warnings = await checkTools();
if (!process.env.ANTHROPIC_API_KEY) {
  warnings.unshift('ANTHROPIC_API_KEY ist nicht gesetzt. Die App braucht einen API-Schlüssel (console.anthropic.com). Mit einem Claude-Abo nutze stattdessen das Claude-Code-Plugin.');
}
const studio = new Studio(WORK);

const hub = createHub({
  port: PORT,
  filmRoot: WORK,
  snapshot: () => ({ ...studio.snapshot(), mode: 'app', warnings }),
  onCommand: async (m) => {
    switch (m.cmd) {
      case 'plan':
        if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY fehlt – siehe README.');
        studio.plan(String(m.text || '').slice(0, 8000));
        return;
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
      default: throw new Error(`Unbekannter Befehl ${m.cmd}`);
    }
  },
});
studio.on('msg', hub.broadcast);
const url = await hub.listening;
console.log(`Kurzfilm-Studio (App) läuft auf ${url}`);
for (const w of warnings) console.warn('⚠ ' + w);

function shutdown() { studio.stopAll(); closeBrowser().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 1500); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
