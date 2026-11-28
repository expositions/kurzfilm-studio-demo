// Plugin mode: Claude Code does the AI work (main session = planner/dispatcher,
// plugin subagents = pipeline steps). This class is the scheduler and the
// single source of truth the live UI shows. Hooks report every tool call.
import fs from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, appendFile, writeFileSync, renameSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { STEP_DEFS, stepPrompt } from './prompts.mjs';
import { SAFE_ID, outsidePath } from './paths.mjs';

const errlog = (...a) => process.stderr.write(`[kurzfilm-studio] ${a.join(' ')}\n`);
const STEP_KEYS = new Set(STEP_DEFS.map((d) => d.key));
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'LS']);
const str = (v, n) => String(v ?? '').slice(0, n);

const AGENTS = { research: 'kurzfilm-research', visual: 'kurzfilm-visual', dramaturgy: 'kurzfilm-dramaturgy', render: 'kurzfilm-render', framecheck: 'kurzfilm-framecheck' };
const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const clamp = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, Math.round(+v))) : d);

const ASPECTS = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1080, 1080] };
export function normalizeConfig(c = {}) {
  const [w, h] = Object.hasOwn(ASPECTS, c.aspect) ? ASPECTS[c.aspect] : ASPECTS['16:9'];
  const steps = {};
  for (const d of STEP_DEFS) {
    const s = c.steps?.[d.key] || {};
    steps[d.key] = {
      enabled: d.key === 'render' ? true : s.enabled !== false,
      model: MODELS.includes(s.model) ? s.model : d.defaults.model,
      effort: EFFORTS.includes(s.effort) ? s.effort : d.defaults.effort,
      maxTurns: clamp(s.maxTurns, 3, 80, d.defaults.maxTurns),
      webSearch: d.key === 'research' ? s.webSearch !== false : false,
    };
  }
  return {
    durationSec: clamp(c.durationSec, 5, 90, 15),
    fps: [24, 25, 30].includes(+c.fps) ? +c.fps : 30,
    aspect: Object.hasOwn(ASPECTS, c.aspect) ? c.aspect : '16:9',
    width: w, height: h,
    language: c.language || 'Deutsch',
    style: c.style || '',
    reworkLoops: clamp(c.reworkLoops, 0, 3, 1),
    steps,
  };
}

const short = (v, n = 400) => { const s = typeof v === 'string' ? v : JSON.stringify(v ?? '') ?? ''; return s.length > n ? s.slice(0, n) + ' …' : s; };
function toolLabel(name, input) {
  if (!input || typeof input !== 'object') input = {};
  const n = String(name || '').replace(/^mcp__plugin_[^_]+(?:[-\w]*?)_studio__/, '').replace(/^mcp__.*?__/, '');
  if (typeof input.file_path === 'string') return `${n} ${path.basename(input.file_path)}`;
  if (input.query) return `${n} „${str(input.query, 200)}“`;
  if (input.url) return `${n} ${str(input.url, 300)}`;
  if (input.pattern) return `${n} ${str(input.pattern, 200)}`;
  if (Array.isArray(input.times)) return `${n} @ ${input.times.join(', ')} s`;
  return n;
}

export class PluginStudio extends EventEmitter {
  constructor(filmRoot) {
    super();
    this.filmRoot = filmRoot;
    this.pipelines = new Map();
    this.order = [];
    this.tasks = new Map(); // taskId -> { id, pipelineId, step, agentId?, turns, inbox: [] }
    this.agents = new Map(); // agentId -> taskId
    this.planner = { status: 'idle' };
    this.maxParallel = 4;
    this.waiters = new Set();
    this.logs = new Map();
    this.load();
  }

  // ---------- persistence ----------
  load() {
    const f = path.join(this.filmRoot, 'state.json');
    if (!existsSync(f)) return;
    try {
      const s = JSON.parse(readFileSync(f, 'utf8'));
      for (const p of s.pipelines || []) {
        if (!p || !SAFE_ID.test(p.id) || !Array.isArray(p.steps) || !p.config?.steps) { errlog('state.json: ungültige Pipeline übersprungen'); continue; }
        if (['running', 'queued', 'pausing'].includes(p.status)) p.status = 'stopped';
        for (const st of p.steps) if (st.status === 'running') st.status = 'stopped';
        p.render = null;
        p.task = null;
        this.pipelines.set(p.id, p);
        this.order.push(p.id);
      }
      if (s.planner) this.planner = s.planner;
    } catch (e) {
      // keep the unreadable file – the next save would overwrite it
      const bak = `${f}.kaputt-${Date.now()}`;
      try { copyFileSync(f, bak); } catch {}
      errlog(`state.json unlesbar (${e.message}) – gesichert als ${path.basename(bak)}, starte mit leerem Zustand.`);
    }
  }
  stateData() { return { planner: this.planner, pipelines: this.order.map((id) => this.pipelines.get(id)).filter(Boolean) }; }
  save() {
    clearTimeout(this._t);
    this._t = setTimeout(() => { this._t = null; this.writeState().catch((e) => errlog('state.json nicht gespeichert:', e.message)); }, 300);
  }
  /** Atomic write: temp file + rename, so a crash never leaves a half-written state.json. */
  async writeState() {
    await fs.mkdir(this.filmRoot, { recursive: true });
    const f = path.join(this.filmRoot, 'state.json');
    const tmp = `${f}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.stateData(), null, 1));
    await fs.rename(tmp, f);
  }
  /** Synchronous save for shutdown (a pending debounced save would be lost). */
  saveNow() {
    if (!this._t) return;
    clearTimeout(this._t);
    this._t = null;
    try {
      mkdirSync(this.filmRoot, { recursive: true });
      const f = path.join(this.filmRoot, 'state.json');
      writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify(this.stateData(), null, 1));
      renameSync(`${f}.${process.pid}.tmp`, f);
    } catch (e) { errlog('state.json nicht gespeichert:', e.message); }
  }
  snapshot() { return { planner: this.planner, pipelines: this.order.map((id) => this.pipelines.get(id)).filter(Boolean), maxParallel: this.maxParallel }; }
  push(p) { p.updatedAt = Date.now(); this.emit('msg', { type: 'pipeline', pipeline: p }); this.save(); }
  wake() { for (const w of this.waiters) w(); this.waiters.clear(); }

  log(id, step, ev) {
    ev.t = Date.now();
    this.emit('msg', { type: 'log', id, step, ev });
    const k = `${id}/${step}`;
    let arr = this.logs.get(k);
    if (!arr) this.logs.set(k, (arr = []));
    arr.push(ev);
    if (arr.length > 3000) arr.splice(0, 500);
    try {
      const dir = path.join(this.filmRoot, id, 'logs');
      mkdirSync(dir, { recursive: true });
      appendFile(path.join(dir, `${step}.jsonl`), JSON.stringify(ev) + '\n', (e) => { if (e && !this._logErr) { this._logErr = true; errlog('Protokoll nicht geschrieben:', e.message); } });
    } catch (e) { if (!this._logErr) { this._logErr = true; errlog('Protokoll nicht geschrieben:', e.message); } }
  }
  getLog(id, step) {
    // id and step become a file path – only known pipelines and steps
    if (typeof id !== 'string' || !SAFE_ID.test(id) || !this.pipelines.has(id) || !STEP_KEYS.has(step)) return [];
    const k = `${id}/${step}`;
    if (!this.logs.has(k)) {
      const f = path.join(this.filmRoot, id, 'logs', `${step}.jsonl`);
      if (existsSync(f)) {
        const events = [];
        for (const l of readFileSync(f, 'utf8').split('\n')) {
          if (!l.trim()) continue;
          try { events.push(JSON.parse(l)); } catch { /* skip a damaged line */ }
        }
        this.logs.set(k, events.slice(-3000));
      }
    }
    return this.logs.get(k) || [];
  }

  // ---------- planning (called by the main Claude Code session) ----------
  start({ request = '', summary = '', films = [], config = {}, maxParallel }) {
    if (!Array.isArray(films) || !films.length) throw new Error('films darf nicht leer sein.');
    if (!config || typeof config !== 'object') config = {};
    request = str(request, 8000); summary = str(summary, 2000);
    films = films.slice(0, 8).map((f) => ({ title: str(f?.title, 200), brief: str(f?.brief, 4000) }));
    const cfg = normalizeConfig(config);
    cfg.language = str(cfg.language, 60); cfg.style = str(cfg.style, 1000);
    this.maxParallel = clamp(maxParallel, 1, 8, Math.min(4, films.length));
    this.planner = { status: 'done', text: request, summary, plan: { summary, films: films.slice(0, 8), config: cfg } };
    this.emit('msg', { type: 'planner', planner: this.planner });
    this.emit('msg', { type: 'meta', maxParallel: this.maxParallel });
    const batch = randomUUID().slice(0, 6);
    const ids = films.slice(0, 8).map((f, i) => {
      const id = `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
      const p = {
        id, batch, index: i + 1, total: Math.min(8, films.length), title: String(f.title || `Film ${i + 1}`), brief: String(f.brief || ''),
        config: structuredClone(cfg), status: 'queued', createdAt: Date.now(), updatedAt: Date.now(),
        reworkCount: 0, cost: 0, issues: [], film: null, render: null, nextStep: 0,
        steps: STEP_DEFS.map((d) => ({ key: d.key, name: d.name, status: cfg.steps[d.key].enabled ? 'pending' : 'skipped', attempts: 0, summary: '', issues: [], cost: 0, activity: '' })),
      };
      mkdirSync(path.join(this.filmRoot, id), { recursive: true });
      this.pipelines.set(id, p);
      this.order.unshift(id);
      this.push(p);
      return id;
    });
    this.wake();
    return ids;
  }

  // ---------- scheduler ----------
  activeCount() { return [...this.pipelines.values()].filter((p) => p.task).length; }

  /** Hand out the next steps that can run now. */
  nextTasks() {
    const out = [];
    const ready = this.order.map((id) => this.pipelines.get(id)).filter((p) => p && ['queued', 'running'].includes(p.status) && !p.task).reverse();
    for (const p of ready) {
      if (this.activeCount() >= this.maxParallel) break;
      let i = p.nextStep || 0;
      while (i < p.steps.length && (p.steps[i].status === 'skipped' || !p.config.steps[p.steps[i].key].enabled || (p.steps[i].status === 'done' && !p.steps[i].forceRerun))) {
        if (!p.config.steps[p.steps[i].key].enabled) p.steps[i].status = 'skipped';
        i++;
      }
      if (i >= p.steps.length) { this.finish(p); continue; }
      p.nextStep = i;
      const st = p.steps[i];
      st.forceRerun = false;
      const cfg = p.config.steps[st.key];
      const taskId = `${p.id}:${st.key}:${randomUUID().slice(0, 6)}`;
      const dir = path.join(this.filmRoot, p.id);
      const attempt = st.key === 'render' ? p.reworkCount + 1 : 1;
      const { system, prompt } = stepPrompt(st.key, p, { mode: 'plugin', taskId, dir, issues: p.issues, attempt });
      this.tasks.set(taskId, { id: taskId, pipelineId: p.id, step: st.key, turns: 0, inbox: [], handedOutAt: Date.now() });
      p.task = taskId;
      p.status = 'running';
      p.startedAt ??= Date.now();
      Object.assign(st, { status: 'running', attempts: st.attempts + 1, startedAt: Date.now(), endedAt: null, activity: 'Claude Code startet den Subagenten …', model: cfg.model, effort: cfg.effort });
      this.log(p.id, st.key, { kind: 'section', text: `Schritt „${st.name}“ · Versuch ${st.attempts}` });
      this.log(p.id, st.key, { kind: 'prompt', text: prompt });
      this.push(p);
      out.push({ task_id: taskId, film: p.title, step: st.name, subagent_type: AGENTS[st.key], model: cfg.model, effort: cfg.effort, max_turns: cfg.maxTurns, prompt: `${system}\n\n---\n\n${prompt}` });
    }
    return out;
  }

  isIdle() { return ![...this.pipelines.values()].some((p) => ['queued', 'running', 'pausing'].includes(p.status)); }

  async waitNext(waitMs) {
    const end = Date.now() + waitMs;
    while (true) {
      const tasks = this.nextTasks();
      if (tasks.length) return { status: 'tasks', tasks };
      if (this.isIdle()) return { status: 'idle' };
      const left = end - Date.now();
      if (left <= 0) return { status: 'waiting' };
      await new Promise((r) => { const t = setTimeout(r, left); this.waiters.add(() => { clearTimeout(t); r(); }); });
    }
  }

  task(taskId) { const t = this.tasks.get(taskId); if (!t) throw new Error(`Unbekannte task_id ${taskId}`); return t; }
  dirOf(taskId) { return path.join(this.filmRoot, this.task(taskId).pipelineId); }

  begin(taskId) {
    const t = this.task(taskId);
    const p = this.pipelines.get(t.pipelineId);
    const st = p.steps.find((s) => s.key === t.step);
    st.activity = 'Subagent arbeitet …';
    this.log(p.id, t.step, { kind: 'status', text: `Subagent gestartet (${st.model} · Effort ${st.effort})` });
    this.push(p);
    const stopped = p.status === 'stopped';
    return stopped ? 'Pipeline wurde gestoppt. Rufe sofort step_done mit status "failed" und summary "gestoppt" auf.' : 'OK – lege los.';
  }

  done(taskId, { status, summary = '', issues = [] }) {
    const t = this.task(taskId);
    if (!['done', 'failed', 'rework'].includes(status)) status = 'failed';
    summary = str(summary, 4000);
    issues = (Array.isArray(issues) ? issues : []).slice(0, 50).map((i) => str(i, 2000));
    const p = this.pipelines.get(t.pipelineId);
    const st = p.steps.find((s) => s.key === t.step);
    if (p.task !== taskId) return 'Diese Aufgabe ist nicht mehr aktiv.';
    this.tasks.delete(taskId);
    if (t.agentId) this.agents.delete(t.agentId);
    p.task = null;
    p.render = null;
    st.summary = summary; st.issues = issues; st.endedAt = Date.now();
    st.durationMs = (st.durationMs || 0) + (Date.now() - (st.startedAt || Date.now()));
    st.activity = '';
    const i = p.steps.indexOf(st);
    if (status === 'done' && st.key === 'render' && !existsSync(path.join(this.filmRoot, p.id, 'film.mp4'))) { status = 'failed'; st.summary = 'Fertig gemeldet, aber film.mp4 wurde nie gerendert.'; }
    this.log(p.id, st.key, { kind: 'result', status, text: st.summary, issues });

    if (p.status === 'stopped') { st.status = 'stopped'; }
    else if (status === 'failed') { st.status = 'failed'; p.status = 'failed'; }
    else if (st.key === 'framecheck' && status === 'rework' && p.reworkCount < p.config.reworkLoops) {
      p.reworkCount++;
      p.issues = issues;
      st.status = 'rework';
      const r = p.steps.findIndex((s) => s.key === 'render');
      p.steps[r].status = 'pending';
      p.nextStep = r;
    } else {
      st.status = 'done';
      if (status === 'rework') st.summary += ' (Mängel bleiben – keine Nachbesserungsrunden mehr übrig)';
      p.nextStep = i + 1;
      if (p.status === 'pausing') p.status = 'paused';
      if (p.nextStep >= p.steps.length) this.finish(p);
    }
    this.push(p);
    this.wake();
    return st.status === 'stopped' ? 'Gestoppt registriert.' : 'Danke, Status gespeichert. Beende dich jetzt.';
  }

  finish(p) {
    p.status = p.film ? 'done' : 'failed';
    p.finishedAt = Date.now();
    p.nextStep = p.steps.length;
    this.push(p);
  }

  setFilm(taskId, meta) {
    const p = this.pipelines.get(this.task(taskId).pipelineId);
    p.film = { url: `/films/${p.id}/film.mp4?v=${Date.now()}`, thumb: `/films/${p.id}/thumb.jpg?v=${Date.now()}`, duration: meta.duration, width: meta.width, height: meta.height, fps: meta.fps, version: (p.film?.version || 0) + 1, renderedAt: Date.now() };
    p.render = null;
    this.push(p);
  }
  renderProgress(taskId, frame, total, buf) {
    const p = this.pipelines.get(this.task(taskId).pipelineId);
    p.render = { frame, total };
    const now = Date.now();
    if (now - (p._lastFrame || 0) > 80 || frame === total) {
      p._lastFrame = now;
      this.emit('msg', { type: 'render', id: p.id, frame, total, jpeg: buf.toString('base64') });
    }
  }

  // ---------- hooks (every tool call in the Claude Code session) ----------
  resolveTask(ev) {
    const agentId = ev.agent_id;
    const input = ev.tool_input || {};
    if (input.task_id && this.tasks.has(input.task_id)) {
      const t = this.tasks.get(input.task_id);
      if (agentId && !t.agentId) { t.agentId = agentId; this.agents.set(agentId, t.id); }
      if (!agentId) return null; // main session touching a task – not a step agent
      return t;
    }
    if (agentId && this.agents.has(agentId)) return this.tasks.get(this.agents.get(agentId)) || null;
    return null;
  }

  hook(ev) {
    if (!ev || typeof ev !== 'object') return {};
    const name = ev.hook_event_name;
    if (name === 'SubagentStop') {
      const tid = this.agents.get(ev.agent_id);
      const t = tid && this.tasks.get(tid);
      if (!t) return {};
      if (ev.last_assistant_message) this.log(t.pipelineId, t.step, { kind: 'text', text: short(ev.last_assistant_message, 4000) });
      // agent ended without reporting – treat as failure so the pipeline does not hang
      setTimeout(() => { if (this.tasks.has(t.id)) this.done(t.id, { status: 'failed', summary: 'Subagent beendet ohne step_done-Meldung.' }); }, 1500);
      return {};
    }
    const t = this.resolveTask(ev);
    if (!t) return {};
    const p = this.pipelines.get(t.pipelineId);
    const st = p.steps.find((s) => s.key === t.step);
    const tool = ev.tool_name || '';
    const isReport = /__step_(begin|done)$/.test(tool);

    if (name === 'PreToolUse') {
      if (!isReport) {
        t.turns++;
        st.activity = toolLabel(tool, ev.tool_input);
        this.log(p.id, t.step, { kind: 'tool', id: ev.tool_use_id, name: tool, label: st.activity, input: short(ev.tool_input, 600) });
        this.push(p);
      }
      if (p.status === 'stopped' && !isReport) {
        return deny('Vom Regisseur gestoppt. Rufe sofort step_done mit status "failed" und summary "gestoppt" auf und beende dich.');
      }
      // Step agents may only touch files inside their film folder (symlinks resolved).
      if (FILE_TOOLS.has(tool)) {
        const dir = path.join(this.filmRoot, p.id);
        const bad = outsidePath(dir, tool, ev.tool_input, typeof ev.cwd === 'string' && ev.cwd ? ev.cwd : dir);
        if (bad) {
          this.log(p.id, t.step, { kind: 'denied', text: `Zugriff außerhalb des Film-Ordners blockiert: ${short(bad, 200)}` });
          return deny(`Nur Dateien im Film-Ordner ${dir} sind erlaubt (immer mit absolutem Pfad).`);
        }
      }
      const limit = p.config.steps[t.step].maxTurns;
      if (!isReport && t.turns > limit) {
        return deny(`Zug-Limit (${limit} Tool-Aufrufe) erreicht. Schließe jetzt ab und melde dich mit step_done.`);
      }
      return {};
    }
    if (name === 'PostToolUse') {
      if (!isReport) {
        const resp = ev.tool_response ?? ev.tool_result ?? '';
        const text = readableResult(resp);
        this.log(p.id, t.step, { kind: 'tool_result', id: ev.tool_use_id, error: !!resp?.is_error, text: short(text, 700) });
      }
      if (t.inbox.length) {
        const msgs = t.inbox.splice(0);
        return { output: { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msgs.map((m) => `[Nachricht vom Regisseur – hat Vorrang] ${m}`).join('\n') } } };
      }
    }
    return {};
  }

  // ---------- UI controls ----------
  get(id) { const p = typeof id === 'string' && this.pipelines.get(id); if (!p) throw new Error('Film nicht gefunden – die Ansicht neu laden.'); return p; }
  stepKey(k) { if (!STEP_KEYS.has(k)) throw new Error('Unbekannter Schritt – die Ansicht neu laden.'); return k; }
  pause(id) { const p = this.get(id); if (p.status === 'running') p.status = p.task ? 'pausing' : 'paused'; else if (p.status === 'queued') p.status = 'paused'; this.push(p); }
  resume(id) {
    const p = this.get(id);
    if (p.status === 'pausing') p.status = 'running';
    else if (['paused', 'stopped', 'failed'].includes(p.status)) {
      if (p.task) throw new Error('Der vorige Subagent läuft noch – kurz warten, dann erneut fortsetzen.');
      const st = p.steps[p.nextStep];
      if (st && ['failed', 'stopped'].includes(st.status)) st.status = 'pending';
      p.status = 'queued';
    }
    this.push(p);
    this.wake();
  }
  stop(id) {
    const p = this.get(id);
    if (['running', 'pausing', 'queued', 'paused'].includes(p.status)) {
      p.status = 'stopped';
      const st = p.task && p.steps.find((s) => s.key === this.tasks.get(p.task)?.step);
      if (st) { st.activity = 'wird gestoppt (beim nächsten Tool-Aufruf) …'; this.log(p.id, st.key, { kind: 'status', text: 'Stopp angefordert – greift beim nächsten Tool-Aufruf des Subagenten.' }); }
      this.push(p);
      this.wake();
    }
  }
  stopAll() { for (const id of this.order) { try { this.stop(id); } catch {} } }
  retryStep(id, stepKey) {
    const p = this.get(id);
    this.stepKey(stepKey);
    if (p.task) throw new Error('Der Film hat noch einen laufenden Subagenten – erst stoppen.');
    const i = p.steps.findIndex((s) => s.key === stepKey);
    p.steps.forEach((s, j) => { if (j >= i && s.status !== 'skipped') s.status = 'pending'; });
    p.steps[i].forceRerun = true;
    if (stepKey === 'render') p.reworkCount = 0;
    p.nextStep = i;
    p.status = 'queued';
    this.push(p);
    this.wake();
  }
  skipStep(id, stepKey) {
    const p = this.get(id);
    this.stepKey(stepKey);
    if (stepKey === 'render') throw new Error('Rendern kann nicht übersprungen werden – es erzeugt den Film.');
    if (p.task && this.tasks.get(p.task)?.step === stepKey) throw new Error('Der Schritt läuft gerade – erst stoppen.');
    const c = p.config.steps[stepKey];
    c.enabled = !c.enabled;
    p.steps.find((s) => s.key === stepKey).status = c.enabled ? 'pending' : 'skipped';
    this.push(p);
  }
  send(id, stepKey, text) {
    const p = this.get(id);
    this.stepKey(stepKey);
    const t = p.task && this.tasks.get(p.task);
    if (!t || t.step !== stepKey) throw new Error('Dieser Schritt läuft gerade nicht – Nachrichten gehen nur an laufende Schritte.');
    t.inbox.push(text);
    this.log(id, stepKey, { kind: 'user', text: `${text}  (wird nach dem nächsten Tool-Aufruf zugestellt)` });
  }
  setStepConfig(id, stepKey, patch) {
    const p = this.get(id);
    const c = p.config.steps[this.stepKey(stepKey)];
    if (!patch || typeof patch !== 'object') throw new Error('Ungültige Einstellung');
    if (patch.model && MODELS.includes(patch.model)) c.model = patch.model;
    if (patch.effort && EFFORTS.includes(patch.effort)) c.effort = patch.effort;
    if (patch.maxTurns) c.maxTurns = clamp(patch.maxTurns, 3, 80, c.maxTurns);
    if (patch.webSearch !== undefined && stepKey === 'research') c.webSearch = !!patch.webSearch;
    this.push(p);
  }
  setPipelineConfig(id, patch) { const p = this.get(id); if (patch && patch.reworkLoops !== undefined) p.config.reworkLoops = clamp(patch.reworkLoops, 0, 3, 1); this.push(p); }
  setMaxParallel(n) { this.maxParallel = clamp(n, 1, 8, 4); this.emit('msg', { type: 'meta', maxParallel: this.maxParallel }); this.wake(); }
  async remove(id) {
    const p = this.get(id);
    if (p.task) throw new Error('Der Film läuft noch – erst stoppen, dann löschen.');
    this.pipelines.delete(id);
    this.order = this.order.filter((x) => x !== id);
    await fs.rm(path.join(this.filmRoot, id), { recursive: true, force: true });
    this.emit('msg', { type: 'removed', id });
    this.save();
  }

  statusText() {
    const ps = this.order.map((id) => this.pipelines.get(id)).filter(Boolean);
    if (!ps.length) return 'Noch keine Filme.';
    return ps.map((p) => `• ${p.title} [${p.status}] ${p.steps.map((s) => `${s.name}: ${s.status}`).join(', ')}${p.film ? ` → ${path.join(this.filmRoot, p.id, 'film.mp4')}` : ''}`).join('\n');
  }
}

function readableResult(r) {
  if (typeof r === 'string') return r;
  if (Array.isArray(r)) return r.map((c) => (c?.type === 'text' ? c.text : `[${c?.type}]`)).join('\n');
  if (Array.isArray(r?.content)) return r.content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
  if (r?.file?.content !== undefined) return `${path.basename(r.file.filePath || '')} gelesen (${r.file.numLines ?? r.file.content.split('\n').length} Zeilen)`;
  if (r?.type === 'create' || r?.type === 'update') return `${path.basename(r.filePath || '')} ${r.type === 'create' ? 'angelegt' : 'aktualisiert'}`;
  if (r?.filePath && r?.structuredPatch) return `${path.basename(r.filePath)} bearbeitet`;
  if (Array.isArray(r?.filenames)) return `${r.filenames.length} Dateien gefunden`;
  if (r?.results && r?.query) return `Suche „${r.query}“: ${r.results.length} Treffer`;
  return JSON.stringify(r);
}

function deny(reason) {
  return { output: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } } };
}
