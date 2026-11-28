// plugin-studio.mjs: Scheduler und Zustand im Plugin-Modus (ohne Claude Code, ohne KI).
import { test, describe, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PluginStudio, normalizeConfig } from '../plugin/server/plugin-studio.mjs';
import { tmpDir, rmDir, sleep } from './helpers.mjs';

const STEP_TOOL = (n) => `mcp__plugin_kurzfilm-studio_studio__step_${n}`;
const studios = [];
const dirs = [];

function newStudio() {
  const dir = tmpDir();
  dirs.push(dir);
  const s = new PluginStudio(path.join(dir, 'kurzfilme'));
  studios.push(s);
  return s;
}
const films = (n) => Array.from({ length: n }, (_, i) => ({ title: `Film ${i + 1}`, brief: `Briefing ${i + 1}` }));
const pipelineOf = (s, taskId) => s.pipelines.get(s.tasks.get(taskId).pipelineId);
/** Meldet einen Schritt fertig; beim Rendern wird vorher ein (leeres) film.mp4 angelegt. */
function finishStep(s, task, status = 'done', issues = []) {
  const p = pipelineOf(s, task.task_id);
  if (task.subagent_type === 'kurzfilm-render') {
    fs.writeFileSync(path.join(s.filmRoot, p.id, 'film.mp4'), '');
    s.setFilm(task.task_id, { duration: 1, width: 160, height: 90, fps: 24 });
  }
  return s.done(task.task_id, { status, summary: `${task.step} ${status}`, issues });
}
/** Hook-Ereignis eines Subagenten. */
const hookEv = (name, agentId, tool, input = {}, extra = {}) => ({ hook_event_name: name, agent_id: agentId, tool_name: tool, tool_input: input, ...extra });

afterEach(() => {
  for (const s of studios.splice(0)) s.saveNow();
});
after(async () => {
  await sleep(50); // offene appendFile-Aufrufe der Protokolle abschließen
  for (const d of dirs) rmDir(d);
});

describe('normalizeConfig', () => {
  test('Grenzen und Standardwerte', () => {
    const c = normalizeConfig({ durationSec: 500, fps: 60, aspect: '4:3', reworkLoops: 9, steps: { render: { enabled: false, maxTurns: 1000 }, research: { model: 'gpt', effort: 'ultra' } } });
    assert.equal(c.durationSec, 90);
    assert.equal(c.fps, 30);
    assert.equal(c.aspect, '16:9');
    assert.deepEqual([c.width, c.height], [1280, 720]);
    assert.equal(c.reworkLoops, 3);
    assert.equal(c.steps.render.enabled, true, 'render ist immer aktiv');
    assert.equal(c.steps.render.maxTurns, 80);
    assert.equal(c.steps.research.model, 'sonnet');
    assert.equal(c.steps.research.effort, 'medium');
    assert.equal(c.steps.research.webSearch, true);
    assert.equal(c.steps.visual.webSearch, false);
    const q = normalizeConfig({ aspect: '9:16', durationSec: 1, fps: '24' });
    assert.deepEqual([q.width, q.height, q.durationSec, q.fps], [720, 1280, 5, 24]);
  });

  test('aspect mit Namen aus dem Object-Prototyp → 16:9 statt Absturz', {
  }, () => {
    for (const aspect of ['__proto__', 'constructor', 'toString']) {
      const c = normalizeConfig({ aspect });
      assert.deepEqual([c.aspect, c.width, c.height], ['16:9', 1280, 720], aspect);
    }
  });
});

describe('PluginStudio.start', () => {
  test('legt eine Pipeline pro Film mit Ordner an', () => {
    const s = newStudio();
    const ids = s.start({ request: 'Bitte zwei Filme', summary: 'Zwei Filme', films: films(2), config: { durationSec: 10 } });
    assert.equal(ids.length, 2);
    for (const id of ids) {
      const p = s.pipelines.get(id);
      assert.equal(p.status, 'queued');
      assert.equal(p.steps.length, 5);
      assert.ok(p.steps.every((st) => st.status === 'pending'));
      assert.equal(p.config.durationSec, 10);
      assert.ok(fs.statSync(path.join(s.filmRoot, id)).isDirectory());
    }
    assert.equal(s.planner.status, 'done');
    assert.equal(s.maxParallel, 2);
  });

  test('deaktivierte Schritte werden als skipped angelegt, höchstens 8 Filme', () => {
    const s = newStudio();
    const ids = s.start({ summary: '', films: films(12), config: { steps: { research: { enabled: false } } } });
    assert.equal(ids.length, 8);
    const p = s.pipelines.get(ids[0]);
    assert.equal(p.steps.find((x) => x.key === 'research').status, 'skipped');
    assert.equal(p.total, 8);
  });

  test('ungültige Eingaben werden abgelehnt', () => {
    const s = newStudio();
    assert.throws(() => s.start({ films: [] }), /films darf nicht leer sein/);
    assert.throws(() => s.start({ films: 'Film' }), /films darf nicht leer sein/);
    assert.throws(() => s.start({}), /films darf nicht leer sein/);
    assert.equal(s.pipelines.size, 0);
  });

  test('überlange Texte werden gekürzt', () => {
    const s = newStudio();
    const [id] = s.start({ summary: 'x'.repeat(5000), films: [{ title: 't'.repeat(500), brief: 'b'.repeat(9000) }], config: null });
    const p = s.pipelines.get(id);
    assert.equal(p.title.length, 200);
    assert.equal(p.brief.length, 4000);
    assert.equal(s.planner.summary.length, 2000);
  });
});

describe('PluginStudio.nextTasks', () => {
  test('vergibt höchstens maxParallel Aufgaben, älteste Filme zuerst', () => {
    const s = newStudio();
    s.start({ summary: '', films: films(3), config: {}, maxParallel: 2 });
    const tasks = s.nextTasks();
    assert.equal(tasks.length, 2);
    assert.deepEqual(tasks.map((t) => t.film), ['Film 1', 'Film 2']);
    for (const t of tasks) {
      assert.equal(t.subagent_type, 'kurzfilm-research');
      assert.equal(t.model, 'sonnet');
      assert.match(t.prompt, new RegExp(t.task_id.replace(/[:-]/g, '.')));
    }
    assert.equal(s.nextTasks().length, 0, 'keine weiteren Aufgaben, solange zwei laufen');
    finishStep(s, tasks[0]);
    const more = s.nextTasks();
    assert.equal(more.length, 1);
    assert.equal(more[0].film, 'Film 1', 'freier Platz geht an den ältesten wartenden Film');
    assert.equal(more[0].subagent_type, 'kurzfilm-visual');
  });

  test('setMaxParallel erhöht die Zahl gleichzeitiger Aufgaben', () => {
    const s = newStudio();
    s.start({ summary: '', films: films(3), config: {}, maxParallel: 1 });
    assert.equal(s.nextTasks().length, 1);
    s.setMaxParallel(3);
    assert.equal(s.nextTasks().length, 2);
    s.setMaxParallel(99);
    assert.equal(s.maxParallel, 8);
  });

  test('übersprungene Schritte werden ausgelassen', () => {
    const s = newStudio();
    s.start({ summary: '', films: films(1), config: { steps: { research: { enabled: false }, visual: { enabled: false } } } });
    const [t] = s.nextTasks();
    assert.equal(t.subagent_type, 'kurzfilm-dramaturgy');
  });

  test('waitNext liefert tasks, waiting oder idle', async () => {
    const s = newStudio();
    assert.deepEqual(await s.waitNext(0), { status: 'idle' });
    s.start({ summary: '', films: films(1), config: {} });
    const r = await s.waitNext(0);
    assert.equal(r.status, 'tasks');
    assert.deepEqual(await s.waitNext(10), { status: 'waiting' });
    // done() weckt einen wartenden Aufruf sofort
    const waiting = s.waitNext(5000);
    finishStep(s, r.tasks[0]);
    const t0 = Date.now();
    const next = await waiting;
    assert.equal(next.status, 'tasks');
    assert.ok(Date.now() - t0 < 1000);
  });
});

describe('PluginStudio.begin/done', () => {
  test('ganzer Durchlauf ohne Mängel → Film done', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: {} });
    const seen = [];
    let tasks;
    while ((tasks = s.nextTasks()).length) {
      for (const t of tasks) {
        assert.equal(s.begin(t.task_id), 'OK – lege los.');
        seen.push(t.subagent_type);
        assert.match(finishStep(s, t), /Status gespeichert/);
      }
    }
    assert.deepEqual(seen, ['kurzfilm-research', 'kurzfilm-visual', 'kurzfilm-dramaturgy', 'kurzfilm-render', 'kurzfilm-framecheck']);
    const p = s.pipelines.get(id);
    assert.equal(p.status, 'done');
    assert.ok(p.steps.every((st) => st.status === 'done'));
    assert.ok(s.isIdle());
    assert.match(s.statusText(), /Film 1 \[done\]/);
  });

  test('failed → Pipeline failed; resume setzt den Schritt zurück', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: {} });
    const [t] = s.nextTasks();
    finishStep(s, t, 'failed', ['kaputt']);
    const p = s.pipelines.get(id);
    assert.equal(p.status, 'failed');
    assert.equal(p.steps[0].status, 'failed');
    assert.deepEqual(p.steps[0].issues, ['kaputt']);
    assert.equal(s.nextTasks().length, 0);
    s.resume(id);
    assert.equal(p.status, 'queued');
    const [again] = s.nextTasks();
    assert.equal(again.subagent_type, 'kurzfilm-research');
    assert.equal(p.steps[0].attempts, 2);
  });

  test('unbekannter Status zählt als failed', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: {} });
    const [t] = s.nextTasks();
    s.done(t.task_id, { status: 'egal', summary: '' });
    assert.equal(s.pipelines.get(id).status, 'failed');
  });

  test('render "done" ohne film.mp4 → failed', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: { steps: { research: { enabled: false }, visual: { enabled: false }, dramaturgy: { enabled: false } } } });
    const [t] = s.nextTasks();
    assert.equal(t.subagent_type, 'kurzfilm-render');
    s.done(t.task_id, { status: 'done', summary: 'fertig' });
    const p = s.pipelines.get(id);
    assert.equal(p.status, 'failed');
    assert.match(p.steps[3].summary, /film\.mp4 wurde nie gerendert/);
  });

  test('rework: Nachbesserungsschleife bis reworkLoops, danach done mit Hinweis', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: { reworkLoops: 2, steps: { research: { enabled: false }, visual: { enabled: false }, dramaturgy: { enabled: false } } } });
    const p = s.pipelines.get(id);
    const order = [];
    for (let round = 0; round < 3; round++) {
      const [render] = s.nextTasks();
      assert.equal(render.subagent_type, 'kurzfilm-render');
      if (round > 0) assert.match(render.prompt, new RegExp(`Nachbesserungsrunde ${round + 1}[\\s\\S]*Mangel ${round}`));
      finishStep(s, render);
      const [check] = s.nextTasks();
      assert.equal(check.subagent_type, 'kurzfilm-framecheck');
      finishStep(s, check, 'rework', [`Mangel ${round + 1}`]);
      order.push(p.steps[4].status);
    }
    assert.deepEqual(order, ['rework', 'rework', 'done']);
    assert.equal(p.reworkCount, 2);
    assert.match(p.steps[4].summary, /keine Nachbesserungsrunden mehr übrig/);
    assert.equal(p.status, 'done');
    assert.equal(s.nextTasks().length, 0);
  });

  test('rework mit reworkLoops 0 beendet sofort', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: { reworkLoops: 0, steps: { research: { enabled: false }, visual: { enabled: false }, dramaturgy: { enabled: false } } } });
    finishStep(s, s.nextTasks()[0]);
    finishStep(s, s.nextTasks()[0], 'rework', ['x']);
    assert.equal(s.pipelines.get(id).status, 'done');
    assert.equal(s.pipelines.get(id).reworkCount, 0);
  });

  test('unbekannte oder alte task_id wird abgelehnt', () => {
    const s = newStudio();
    s.start({ summary: '', films: films(1), config: {} });
    assert.throws(() => s.begin('gibt-es-nicht'), /Unbekannte task_id/);
    assert.throws(() => s.done('gibt-es-nicht', { status: 'done' }), /Unbekannte task_id/);
    const [t] = s.nextTasks();
    s.done(t.task_id, { status: 'done', summary: '' });
    assert.throws(() => s.done(t.task_id, { status: 'done' }), /Unbekannte task_id/);
  });

  test('pause während ein Schritt läuft → pausing, nach done → paused', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: {} });
    const [t] = s.nextTasks();
    s.pause(id);
    const p = s.pipelines.get(id);
    assert.equal(p.status, 'pausing');
    finishStep(s, t);
    assert.equal(p.status, 'paused');
    assert.equal(s.nextTasks().length, 0);
    s.resume(id);
    assert.equal(s.nextTasks()[0].subagent_type, 'kurzfilm-visual');
  });
});

describe('PluginStudio.hook', () => {
  function running(s, cfg = {}) {
    const [id] = s.start({ summary: '', films: films(1), config: cfg });
    const [t] = s.nextTasks();
    // erster Hook des Subagenten (step_begin) verknüpft agent_id mit der Aufgabe
    s.hook(hookEv('PreToolUse', 'agent-1', STEP_TOOL('begin'), { task_id: t.task_id }));
    return { id, t, p: s.pipelines.get(id), dir: path.join(s.filmRoot, id) };
  }

  test('ungültige oder fremde Ereignisse → {}', () => {
    const s = newStudio();
    assert.deepEqual(s.hook(null), {});
    assert.deepEqual(s.hook('x'), {});
    assert.deepEqual(s.hook(hookEv('PreToolUse', 'unbekannt', 'Read', { file_path: '/etc/passwd' })), {});
    const { t } = running(s);
    // Hauptsitzung (ohne agent_id) mit task_id ist kein Schritt-Agent
    assert.deepEqual(s.hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { task_id: t.task_id, file_path: '/etc/passwd' } }), {});
  });

  test('Tool-Aufrufe im Film-Ordner sind erlaubt und werden protokolliert', () => {
    const s = newStudio();
    const { id, dir, p } = running(s);
    const r = s.hook(hookEv('PreToolUse', 'agent-1', 'Write', { file_path: path.join(dir, 'research.md') }));
    assert.deepEqual(r, {});
    assert.equal(p.steps[0].activity, 'Write research.md');
    assert.ok(s.getLog(id, 'research').some((e) => e.kind === 'tool' && e.name === 'Write'));
  });

  test('Dateizugriff außerhalb des Film-Ordners → deny', () => {
    const s = newStudio();
    const { dir } = running(s);
    for (const [tool, input] of [['Read', { file_path: '/etc/passwd' }], ['Write', { file_path: '../anderer/x.md' }], ['Glob', { pattern: '../../**/*' }]]) {
      const r = s.hook(hookEv('PreToolUse', 'agent-1', tool, input, { cwd: dir }));
      assert.equal(r.output?.hookSpecificOutput?.permissionDecision, 'deny', tool);
      assert.match(r.output.hookSpecificOutput.permissionDecisionReason, /Film-Ordner/);
    }
  });

  test('Zug-Limit: nach maxTurns Tool-Aufrufen → deny (Meldungen zählen nicht)', () => {
    const s = newStudio();
    running(s, { steps: { research: { maxTurns: 3 } } });
    for (let i = 0; i < 3; i++) assert.deepEqual(s.hook(hookEv('PreToolUse', 'agent-1', 'WebSearch', { query: `q${i}` })), {});
    const r = s.hook(hookEv('PreToolUse', 'agent-1', 'WebSearch', { query: 'zu viel' }));
    assert.match(r.output.hookSpecificOutput.permissionDecisionReason, /Zug-Limit \(3/);
    assert.deepEqual(s.hook(hookEv('PreToolUse', 'agent-1', STEP_TOOL('done'), {})), {});
  });

  test('stop() → nächster PreToolUse liefert deny, step_done bleibt erlaubt', () => {
    const s = newStudio();
    const { id, t, p } = running(s);
    s.stop(id);
    assert.equal(p.status, 'stopped');
    assert.match(s.begin(t.task_id), /gestoppt/);
    const r = s.hook(hookEv('PreToolUse', 'agent-1', 'WebSearch', { query: 'x' }));
    assert.equal(r.output.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(r.output.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(r.output.hookSpecificOutput.permissionDecisionReason, /gestoppt/);
    assert.deepEqual(s.hook(hookEv('PreToolUse', 'agent-1', STEP_TOOL('done'), { task_id: t.task_id })), {});
    assert.equal(s.done(t.task_id, { status: 'failed', summary: 'gestoppt' }), 'Gestoppt registriert.');
    assert.equal(p.steps[0].status, 'stopped');
    assert.equal(p.task, null);
    assert.equal(s.nextTasks().length, 0);
  });

  test('Nachricht an den Agenten → PostToolUse liefert additionalContext (einmal)', () => {
    const s = newStudio();
    const { id } = running(s);
    s.send(id, 'research', 'Bitte kürzer!');
    const r = s.hook(hookEv('PostToolUse', 'agent-1', 'WebSearch', { query: 'x' }, { tool_response: 'Treffer' }));
    const out = r.output.hookSpecificOutput;
    assert.equal(out.hookEventName, 'PostToolUse');
    assert.match(out.additionalContext, /Nachricht vom Regisseur[\s\S]*Bitte kürzer!/);
    assert.deepEqual(s.hook(hookEv('PostToolUse', 'agent-1', 'WebSearch', { query: 'y' }, { tool_response: 'x' })), {}, 'nur einmal zugestellt');
  });

  test('Nachricht an einen nicht laufenden Schritt → Fehler', () => {
    const s = newStudio();
    const { id } = running(s);
    assert.throws(() => s.send(id, 'render', 'x'), /läuft gerade nicht/);
    assert.throws(() => s.send(id, '__proto__', 'x'), /Unbekannter Schritt/);
  });

  test('SubagentStop ohne step_done → Schritt failed', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const s = newStudio();
    const { p, t: task } = running(s);
    assert.deepEqual(s.hook({ hook_event_name: 'SubagentStop', agent_id: 'agent-1', last_assistant_message: 'Ich bin fertig.' }), {});
    assert.equal(p.status, 'running', 'kurze Gnadenfrist für ein spätes step_done');
    t.mock.timers.tick(1600);
    assert.equal(p.status, 'failed');
    assert.equal(p.steps[0].status, 'failed');
    assert.match(p.steps[0].summary, /ohne step_done/);
    assert.ok(!s.tasks.has(task.task_id));
    t.mock.timers.reset();
  });

  test('SubagentStop nach step_done ändert nichts', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const s = newStudio();
    const { p, t: task } = running(s);
    s.done(task.task_id, { status: 'done', summary: 'ok' });
    s.hook({ hook_event_name: 'SubagentStop', agent_id: 'agent-1' });
    t.mock.timers.tick(1600);
    assert.equal(p.steps[0].status, 'done');
    assert.equal(p.status, 'running');
    t.mock.timers.reset();
  });
});

describe('PluginStudio: Steuerung aus der Oberfläche', () => {
  test('retryStep setzt ab dem Schritt alles zurück und erzwingt die Wiederholung', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: {} });
    let tasks;
    while ((tasks = s.nextTasks()).length) for (const t of tasks) finishStep(s, t);
    const p = s.pipelines.get(id);
    assert.equal(p.status, 'done');
    s.retryStep(id, 'dramaturgy');
    assert.equal(p.status, 'queued');
    assert.deepEqual(p.steps.map((x) => x.status), ['done', 'done', 'pending', 'pending', 'pending']);
    assert.equal(s.nextTasks()[0].subagent_type, 'kurzfilm-dramaturgy');
  });

  test('retryStep: Rendern setzt die Nachbesserungsrunden zurück; laufender Subagent → Fehler', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: {} });
    const p = s.pipelines.get(id);
    s.nextTasks();
    assert.throws(() => s.retryStep(id, 'research'), /laufenden Subagenten/);
    s.done(p.task, { status: 'failed', summary: '' });
    p.reworkCount = 1;
    s.retryStep(id, 'render');
    assert.equal(p.reworkCount, 0);
    assert.equal(p.nextStep, 3);
  });

  test('skipStep schaltet Schritte um; Rendern und laufende Schritte → Fehler', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: {} });
    const p = s.pipelines.get(id);
    s.skipStep(id, 'visual');
    assert.equal(p.steps[1].status, 'skipped');
    assert.equal(p.config.steps.visual.enabled, false);
    s.skipStep(id, 'visual');
    assert.equal(p.steps[1].status, 'pending');
    assert.throws(() => s.skipStep(id, 'render'), /Rendern kann nicht übersprungen/);
    s.nextTasks();
    assert.throws(() => s.skipStep(id, 'research'), /läuft gerade/);
  });

  test('setStepConfig: nur erlaubte Modelle/Effort, maxTurns begrenzt', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: {} });
    const c = s.pipelines.get(id).config.steps.research;
    s.setStepConfig(id, 'research', { model: 'opus', effort: 'max', maxTurns: 500, webSearch: false });
    assert.deepEqual([c.model, c.effort, c.maxTurns, c.webSearch], ['opus', 'max', 80, false]);
    s.setStepConfig(id, 'research', { model: 'constructor', effort: '__proto__' });
    assert.deepEqual([c.model, c.effort], ['opus', 'max']);
    assert.throws(() => s.setStepConfig(id, '__proto__', {}), /Unbekannter Schritt/);
    assert.throws(() => s.setStepConfig(id, 'research', null), /Ungültige Einstellung/);
    assert.throws(() => s.setStepConfig('gibtsnicht', 'research', {}), /Film nicht gefunden/);
  });

  test('unbekannte Filme und Schritte werden überall abgelehnt', () => {
    const s = newStudio();
    const [id] = s.start({ summary: '', films: films(1), config: {} });
    for (const fn of [() => s.pause('x'), () => s.resume(42), () => s.stop(undefined), () => s.retryStep('x', 'research'), () => s.get('__proto__')]) {
      assert.throws(fn, /Film nicht gefunden/);
    }
    assert.throws(() => s.retryStep(id, 'toString'), /Unbekannter Schritt/);
    assert.deepEqual(s.getLog('../../etc', 'research'), []);
    assert.deepEqual(s.getLog(id, '../x'), []);
  });

  test('remove löscht den Film-Ordner, nicht aber laufende Filme', async () => {
    const s = newStudio();
    const [a, b] = s.start({ summary: '', films: films(2), config: {}, maxParallel: 1 });
    s.nextTasks();
    const running = s.pipelines.get(a).task ? a : b;
    const idle = running === a ? b : a;
    await assert.rejects(s.remove(running), /läuft noch/);
    await s.remove(idle);
    assert.ok(!s.pipelines.has(idle));
    assert.ok(!fs.existsSync(path.join(s.filmRoot, idle)));
  });
});

describe('PluginStudio: Zustand speichern und laden', () => {
  test('laufende Pipelines werden nach Neustart zu stopped', async () => {
    const s = newStudio();
    const [id] = s.start({ summary: 'Sum', films: films(1), config: {} });
    s.nextTasks();
    s.save();
    s.saveNow();
    await sleep(50); // Protokolle werden asynchron angehängt
    const s2 = new PluginStudio(s.filmRoot);
    const p = s2.pipelines.get(id);
    assert.equal(p.status, 'stopped');
    assert.equal(p.steps[0].status, 'stopped');
    assert.equal(p.task, null);
    assert.equal(s2.planner.summary, 'Sum');
    assert.equal(s2.getLog(id, 'research').length > 0, true, 'Protokoll wird aus der Datei gelesen');
  });

  test('kaputte state.json wird gesichert, ungültige Pipelines übersprungen', () => {
    const dir = tmpDir();
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'state.json'), '{kaputt');
    const s = new PluginStudio(dir);
    assert.equal(s.pipelines.size, 0);
    assert.ok(fs.readdirSync(dir).some((n) => n.startsWith('state.json.kaputt-')));
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ pipelines: [{ id: '../evil', steps: [], config: { steps: {} } }, null] }));
    assert.equal(new PluginStudio(dir).pipelines.size, 0);
  });
});
