// prompts.mjs: Aufträge an die fünf Schritt-Subagenten (App- und Plugin-Modus).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { STEP_DEFS, stepPrompt } from '../plugin/server/prompts.mjs';
import { normalizeConfig } from '../plugin/server/plugin-studio.mjs';

const KEYS = ['research', 'visual', 'dramaturgy', 'render', 'framecheck'];
const pipeline = (cfg = {}) => ({ title: 'Wie Bienen tanzen', brief: 'Für Kinder, 8–10 Jahre.', config: normalizeConfig({ durationSec: 20, fps: 25, aspect: '9:16', style: 'Pastell', ...cfg }) });
const PLUGIN = { mode: 'plugin', taskId: 'pid-1:render:abc123', dir: '/tmp/kurzfilme/pid-1' };

describe('STEP_DEFS', () => {
  test('fünf Schritte in fester Reihenfolge mit gültigen Standardwerten', () => {
    assert.deepEqual(STEP_DEFS.map((d) => d.key), KEYS);
    for (const d of STEP_DEFS) {
      assert.ok(d.name);
      assert.ok(['haiku', 'sonnet', 'opus', 'fable'].includes(d.defaults.model));
      assert.ok(d.defaults.maxTurns >= 3 && d.defaults.maxTurns <= 80);
    }
  });
});

describe('stepPrompt', () => {
  for (const key of KEYS) {
    test(`${key}: App-Modus – Briefing drin, kein task_id, kein Film-Ordner`, () => {
      const r = stepPrompt(key, pipeline());
      assert.equal(typeof r.system, 'string');
      assert.equal(typeof r.prompt, 'string');
      assert.ok(Array.isArray(r.tools) && r.tools.includes('Read'));
      assert.match(r.prompt, /Wie Bienen tanzen/);
      assert.match(r.prompt, /720×1280 px, 25 fps, Ziel-Länge 20 s/);
      assert.match(r.prompt, /Stilwünsche: Pastell/);
      assert.match(r.system, /aktuellen Arbeitsordner/);
      assert.doesNotMatch(r.system + r.prompt, /task_id/);
      assert.doesNotMatch(r.system, /Film-Ordner ist/);
    });

    test(`${key}: Plugin-Modus – enthält task_id und Film-Ordner`, () => {
      const r = stepPrompt(key, pipeline(), PLUGIN);
      assert.ok(r.system.includes(`Deine task_id ist: ${PLUGIN.taskId}`));
      assert.ok(r.system.includes(`Dein Film-Ordner ist: ${PLUGIN.dir}`));
      assert.match(r.system, /step_begin/);
      assert.match(r.system, /step_done/);
    });
  }

  test('render/framecheck nennen ihre Tools mit task_id (Plugin) bzw. ohne (App)', () => {
    assert.ok(stepPrompt('render', pipeline(), PLUGIN).prompt.includes(`render_film mit task_id "${PLUGIN.taskId}"`));
    const fc = stepPrompt('framecheck', pipeline(), PLUGIN).prompt;
    assert.ok(fc.includes(`analyze_film mit task_id "${PLUGIN.taskId}"`));
    assert.ok(fc.includes(`inspect_frames mit task_id "${PLUGIN.taskId}"`));
    assert.match(stepPrompt('render', pipeline()).prompt, /render_film auf/);
  });

  test('render enthält den Film-Vertrag und die erlaubten CDN-Hosts', () => {
    const r = stepPrompt('render', pipeline());
    assert.match(r.system, /window\.FILM/);
    assert.match(r.system, /window\.renderFrame/);
    assert.match(r.system, /cdn\.jsdelivr\.net/);
  });

  test('render: Nachbesserungsrunde listet die Mängel', () => {
    const first = stepPrompt('render', pipeline(), { attempt: 1, issues: ['egal'] }).prompt;
    assert.doesNotMatch(first, /Nachbesserungsrunde/);
    const r = stepPrompt('render', pipeline(), { attempt: 2, issues: ['Text bei 3 s abgeschnitten', 'Ruckler bei 7 s'] }).prompt;
    assert.match(r, /Nachbesserungsrunde 2/);
    assert.match(r, /- Text bei 3 s abgeschnitten\n- Ruckler bei 7 s/);
  });

  test('research: Websuche nur, wenn aktiviert', () => {
    const on = stepPrompt('research', pipeline());
    assert.ok(on.tools.includes('WebSearch'));
    assert.match(on.prompt, /WebSearch\/WebFetch/);
    const off = stepPrompt('research', pipeline({ steps: { research: { webSearch: false } } }));
    assert.ok(!off.tools.includes('WebSearch'));
    assert.match(off.prompt, /ohne Websuche/);
  });

  test('ohne Stilwunsch keine leere Stil-Zeile', () => {
    const r = stepPrompt('visual', pipeline({ style: '' }));
    assert.doesNotMatch(r.prompt, /Stilwünsche/);
  });
});
