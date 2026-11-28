// app/lib/studio.mjs: Steuerbefehle der App, ohne dass ein Agent gestartet wird.
// Es wird nichts aufgerufen, das schedule()/runAgent auslöst (plan, resume, retry, setMaxParallel).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, rmDir, sleep } from './helpers.mjs';

let dir, Studio, normalizePlan, studio;
const origEnv = { HOME: process.env.HOME, KEY: process.env.ANTHROPIC_API_KEY };

before(async () => {
  dir = tmpDir();
  // Absicherung: selbst wenn versehentlich ein Agent startet, gibt es weder Schlüssel noch Login.
  process.env.HOME = path.join(dir, 'home');
  delete process.env.ANTHROPIC_API_KEY;
  ({ Studio } = await import('../app/lib/studio.mjs'));
  ({ normalizePlan } = await import('../app/lib/planner.mjs'));
  studio = new Studio(path.join(dir, 'work'));
});
after(async () => {
  studio?.saveNow();
  await sleep(50);
  process.env.HOME = origEnv.HOME;
  if (origEnv.KEY !== undefined) process.env.ANTHROPIC_API_KEY = origEnv.KEY;
  rmDir(dir);
});

function newPipeline() {
  const plan = normalizePlan({ films: [{ title: 'Test', brief: '' }] });
  const p = studio.createPipeline({ title: 'Test', brief: '', batch: 'b', index: 1, total: 1, config: structuredClone(plan.config) });
  p.status = 'stopped'; // nie automatisch einplanen
  return p;
}

describe('Studio.setStepConfig', () => {
  test('gültige Änderungen werden übernommen, maxTurns begrenzt', async () => {
    const p = newPipeline();
    await studio.setStepConfig(p.id, 'research', { model: 'haiku', effort: 'xhigh', maxTurns: 1000, webSearch: true });
    assert.deepEqual(p.config.steps.research, { enabled: true, model: 'haiku', effort: 'xhigh', maxTurns: 80, webSearch: true });
    await studio.setStepConfig(p.id, 'visual', { maxTurns: 0, webSearch: true });
    assert.equal(p.config.steps.visual.maxTurns, 3);
    assert.equal(p.config.steps.visual.webSearch, false, 'webSearch nur bei research');
    assert.equal(studio.active.size, 0, 'kein Agent gestartet');
  });

  test('unbekannte Schritte und __proto__ werden abgewiesen', async () => {
    const p = newPipeline();
    for (const step of ['gibtsnicht', '__proto__', 'constructor', 'toString', undefined]) {
      await assert.rejects(studio.setStepConfig(p.id, step, { maxTurns: 5 }), /Unbekannter Schritt/, String(step));
    }
    assert.equal(Object.prototype.maxTurns, undefined, 'kein Prototype-Pollution');
  });

  test('unbekannter Film und ungültiger Patch werden abgewiesen', async () => {
    const p = newPipeline();
    await assert.rejects(studio.setStepConfig('gibtsnicht', 'research', {}), /Film nicht gefunden/);
    await assert.rejects(studio.setStepConfig('__proto__', 'research', {}), /Film nicht gefunden/);
    await assert.rejects(studio.setStepConfig(p.id, 'research', null), /Ungültige Einstellung/);
  });

  test('ungültige Modelle und Effort-Werte werden abgewiesen', async () => {
    const p = newPipeline();
    const before = structuredClone(p.config.steps.render);
    for (const model of ['gpt-4', '', 'claude-opus-5-5', 42]) {
      await assert.rejects(studio.setStepConfig(p.id, 'render', { model }), /Unbekanntes Modell/, String(model));
    }
    for (const effort of ['ultra', '', null]) {
      await assert.rejects(studio.setStepConfig(p.id, 'render', { effort }), /Unbekannter Effort/, String(effort));
    }
    assert.deepEqual(p.config.steps.render, before);
  });

  test('Modellnamen aus dem Object-Prototyp (__proto__, constructor, toString) werden abgewiesen', {
  }, async () => {
    const p = newPipeline();
    for (const model of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      await assert.rejects(studio.setStepConfig(p.id, 'render', { model }), /Unbekanntes Modell/, model);
    }
    assert.equal(p.config.steps.render.model, 'opus');
  });
});

describe('Studio: weitere Steuerbefehle ohne Agentenstart', () => {
  test('setPipelineConfig begrenzt reworkLoops', () => {
    const p = newPipeline();
    studio.setPipelineConfig(p.id, { reworkLoops: 99 });
    assert.equal(p.config.reworkLoops, 3);
    studio.setPipelineConfig(p.id, { reworkLoops: 'abc' });
    assert.equal(p.config.reworkLoops, 3, 'Ungültiges behält den alten Wert');
  });

  test('skipStep: Rendern nicht überspringbar, unbekannte Schritte abgewiesen', () => {
    const p = newPipeline();
    studio.skipStep(p.id, 'framecheck');
    assert.equal(p.steps[4].status, 'skipped');
    assert.throws(() => studio.skipStep(p.id, 'render'), /Rendern kann nicht übersprungen/);
    assert.throws(() => studio.skipStep(p.id, '__proto__'), /Unbekannter Schritt/);
  });

  test('send an einen nicht laufenden Schritt → Fehler', () => {
    const p = newPipeline();
    assert.throws(() => studio.send(p.id, 'research', 'hallo'), /läuft gerade nicht/);
  });

  test('getLog nur für bekannte Filme und Schritte', () => {
    const p = newPipeline();
    assert.deepEqual(studio.getLog('../../etc', 'research'), []);
    assert.deepEqual(studio.getLog(p.id, '../../x'), []);
  });

  test('remove löscht Pipeline und Ordner', async () => {
    const p = newPipeline();
    const d = path.join(studio.workDir, p.id);
    assert.ok(fs.existsSync(d));
    await studio.remove(p.id);
    assert.ok(!fs.existsSync(d));
    assert.ok(!studio.pipelines.has(p.id));
  });

  test('state.json: laufende Pipelines werden beim Laden gestoppt, alte /work/-URLs umgeschrieben', () => {
    const wd = path.join(dir, 'work2');
    fs.mkdirSync(wd);
    const plan = normalizePlan({});
    fs.writeFileSync(path.join(wd, 'state.json'), JSON.stringify({ pipelines: [
      { id: '2026-01-01-abcdef12', status: 'running', config: plan.config, steps: [{ key: 'research', status: 'running' }], film: { url: '/work/2026-01-01-abcdef12/film.mp4' } },
      { id: '../boese', status: 'queued', config: plan.config, steps: [] },
    ] }));
    const s = new Studio(wd);
    assert.equal(s.pipelines.size, 1);
    const p = s.pipelines.get('2026-01-01-abcdef12');
    assert.equal(p.status, 'stopped');
    assert.equal(p.steps[0].status, 'stopped');
    assert.equal(p.film.url, '/films/2026-01-01-abcdef12/film.mp4');
  });
});
