// app/lib/planner.mjs: normalizePlan bringt die Planer-Ausgabe in sichere Grenzen (ohne KI-Aufruf).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePlan, PLAN_SCHEMA } from '../app/lib/planner.mjs';

const KEYS = ['research', 'visual', 'dramaturgy', 'render', 'framecheck'];

describe('normalizePlan', () => {
  test('leerer Plan → Standardwerte und ein unbenannter Film', () => {
    const r = normalizePlan({});
    assert.deepEqual(r.films, [{ title: 'Unbenannter Film', brief: '' }]);
    assert.equal(r.summary, '');
    assert.equal(r.maxParallel, 1);
    const c = r.config;
    assert.deepEqual([c.durationSec, c.fps, c.aspect, c.width, c.height, c.language, c.style, c.reworkLoops], [15, 30, '16:9', 1280, 720, 'Deutsch', '', 1]);
    assert.deepEqual(Object.keys(c.steps), KEYS);
    assert.deepEqual(c.steps.render, { enabled: true, model: 'opus', effort: 'high', maxTurns: 40, webSearch: false });
  });

  test('durationSec wird auf 5–90 begrenzt und gerundet', () => {
    assert.equal(normalizePlan({ durationSec: 1 }).config.durationSec, 5);
    assert.equal(normalizePlan({ durationSec: 1000 }).config.durationSec, 90);
    assert.equal(normalizePlan({ durationSec: 12.6 }).config.durationSec, 13);
    assert.equal(normalizePlan({ durationSec: NaN }).config.durationSec, 15);
    assert.equal(normalizePlan({ durationSec: '30' }).config.durationSec, 15, 'Text ist keine Zahl');
    assert.equal(normalizePlan({ durationSec: Infinity }).config.durationSec, 15);
  });

  test('fps nur 24/25/30', () => {
    for (const fps of [24, 25, 30]) assert.equal(normalizePlan({ fps }).config.fps, fps);
    for (const fps of [60, 0, '24', null]) assert.equal(normalizePlan({ fps }).config.fps, 30, String(fps));
  });

  test('aspect bestimmt die Auflösung, Unbekanntes → 16:9', () => {
    const size = (aspect) => { const c = normalizePlan({ aspect }).config; return [c.aspect, c.width, c.height]; };
    assert.deepEqual(size('9:16'), ['9:16', 720, 1280]);
    assert.deepEqual(size('1:1'), ['1:1', 1080, 1080]);
    assert.deepEqual(size('4:3'), ['16:9', 1280, 720]);
    assert.deepEqual(size(undefined), ['16:9', 1280, 720]);
  });

  test('aspect mit Namen aus dem Object-Prototyp → 16:9 statt Absturz', {
  }, () => {
    for (const aspect of ['__proto__', 'constructor', 'toString']) {
      const c = normalizePlan({ aspect }).config;
      assert.deepEqual([c.aspect, c.width, c.height], ['16:9', 1280, 720], aspect);
    }
  });

  test('maxTurns 3–80, reworkLoops 0–3, maxParallel 1–8', () => {
    const r = normalizePlan({ reworkLoops: 10, maxParallel: 50, steps: { research: { maxTurns: 1 }, render: { maxTurns: 999 } } });
    assert.equal(r.config.steps.research.maxTurns, 3);
    assert.equal(r.config.steps.render.maxTurns, 80);
    assert.equal(r.config.reworkLoops, 3);
    assert.equal(r.maxParallel, 8);
    const low = normalizePlan({ reworkLoops: -2, maxParallel: 0 });
    assert.equal(low.config.reworkLoops, 0);
    assert.equal(low.maxParallel, 1);
  });

  test('maxParallel-Standard = Anzahl Filme, höchstens 4', () => {
    const films = (n) => Array.from({ length: n }, (_, i) => ({ title: `F${i}`, brief: '' }));
    assert.equal(normalizePlan({ films: films(3) }).maxParallel, 3);
    assert.equal(normalizePlan({ films: films(6) }).maxParallel, 4);
  });

  test('Modelle und Effort nur aus der Allowlist', () => {
    const r = normalizePlan({ steps: {
      research: { model: 'gpt-5', effort: 'ultra' },
      visual: { model: 'haiku', effort: 'low' },
      dramaturgy: { model: 'constructor', effort: '__proto__' },
      framecheck: { model: 'fable', effort: 'max' },
    } });
    assert.deepEqual([r.config.steps.research.model, r.config.steps.research.effort], ['sonnet', 'medium']);
    assert.deepEqual([r.config.steps.visual.model, r.config.steps.visual.effort], ['haiku', 'low']);
    assert.deepEqual([r.config.steps.dramaturgy.model, r.config.steps.dramaturgy.effort], ['sonnet', 'medium']);
    assert.deepEqual([r.config.steps.framecheck.model, r.config.steps.framecheck.effort], ['fable', 'max']);
  });

  test('render ist immer aktiv, andere Schritte lassen sich abschalten', () => {
    const r = normalizePlan({ steps: { render: { enabled: false }, framecheck: { enabled: false }, research: { enabled: true } } });
    assert.equal(r.config.steps.render.enabled, true);
    assert.equal(r.config.steps.framecheck.enabled, false);
    assert.equal(r.config.steps.research.enabled, true);
  });

  test('webSearch nur bei research', () => {
    const r = normalizePlan({ steps: { research: { webSearch: true }, visual: { webSearch: true } } });
    assert.equal(r.config.steps.research.webSearch, true);
    assert.equal(r.config.steps.visual.webSearch, false);
    assert.equal(normalizePlan({}).config.steps.research.webSearch, false);
  });

  test('Filme: höchstens 8, Texte gekürzt, kaputte Einträge abgefangen', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ title: `F${i}`, brief: 'b' }));
    assert.equal(normalizePlan({ films: many }).films.length, 8);
    const r = normalizePlan({ films: [{ title: 'x'.repeat(500), brief: 'y'.repeat(9000) }, null, { brief: 7 }] });
    assert.equal(r.films[0].title.length, 200);
    assert.equal(r.films[0].brief.length, 4000);
    assert.deepEqual(r.films[1], { title: 'Unbenannter Film', brief: '' });
    assert.deepEqual(r.films[2], { title: 'Unbenannter Film', brief: '7' });
    assert.equal(normalizePlan({ films: 'kein Array' }).films.length, 1);
  });

  test('language und style werden gekürzt', () => {
    const c = normalizePlan({ language: 'L'.repeat(100), style: 'S'.repeat(2000) }).config;
    assert.equal(c.language.length, 60);
    assert.equal(c.style.length, 1000);
  });
});

describe('PLAN_SCHEMA', () => {
  test('verlangt alle Schritte und erlaubt keine Zusatzfelder', () => {
    assert.deepEqual(PLAN_SCHEMA.properties.steps.required, KEYS);
    assert.equal(PLAN_SCHEMA.additionalProperties, false);
    assert.deepEqual(PLAN_SCHEMA.properties.fps.enum, [24, 25, 30]);
  });
});
