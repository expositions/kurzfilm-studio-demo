// Studio state + pipeline orchestration. Every change is pushed to the UI at once.
import fs from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, appendFile } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { runAgent } from './agent.mjs';
import { STEP_DEFS, stepPrompt, stepMcp } from './steps.mjs';
import { runPlanner, normalizePlan } from './planner.mjs';

export class Studio extends EventEmitter {
  constructor(workDir) {
    super();
    this.workDir = workDir;
    mkdirSync(workDir, { recursive: true });
    this.pipelines = new Map();
    this.order = [];
    this.planner = { status: 'idle', text: '', summary: '', log: [], cost: 0 };
    this.maxParallel = 4;
    this.active = new Map(); // pipelineId -> { agent, stepKey }
    this.logs = new Map(); // `${id}/${step}` -> events
    this.load();
  }

  // ---------- persistence ----------
  load() {
    const f = path.join(this.workDir, 'state.json');
    if (!existsSync(f)) return;
    try {
      const s = JSON.parse(readFileSync(f, 'utf8'));
      for (const p of s.pipelines || []) {
        if (['running', 'queued', 'pausing'].includes(p.status)) p.status = 'stopped';
        for (const st of p.steps) if (st.status === 'running') st.status = 'stopped';
        p.render = null;
        if (p.film) for (const k of ['url', 'thumb']) p.film[k] = p.film[k].replace(/^\/work\//, '/films/');
        this.pipelines.set(p.id, p);
        this.order.push(p.id);
      }
    } catch (e) { console.error('state.json unlesbar', e.message); }
  }
  save() {
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => {
      const data = { pipelines: this.order.map((id) => this.pipelines.get(id)).filter(Boolean) };
      fs.writeFile(path.join(this.workDir, 'state.json'), JSON.stringify(data, null, 1)).catch(() => {});
    }, 300);
  }

  snapshot() {
    return {
      planner: { ...this.planner, log: this.planner.log.slice(-200) },
      pipelines: this.order.map((id) => this.pipelines.get(id)).filter(Boolean),
      maxParallel: this.maxParallel,
    };
  }

  // ---------- broadcasting ----------
  pushPipeline(p) { p.updatedAt = Date.now(); this.emit('msg', { type: 'pipeline', pipeline: p }); this.save(); }
  pushPlanner() { this.emit('msg', { type: 'planner', planner: { ...this.planner, log: undefined } }); }

  logEvent(id, step, ev, ephemeral = false) {
    ev.t = Date.now();
    this.emit('msg', { type: 'log', id, step, ev });
    if (ephemeral) return;
    const k = `${id}/${step}`;
    let arr = this.logs.get(k);
    if (!arr) this.logs.set(k, (arr = []));
    arr.push(ev);
    if (arr.length > 3000) arr.splice(0, 500);
    const dir = path.join(this.workDir, id, 'logs');
    mkdirSync(dir, { recursive: true });
    appendFile(path.join(dir, `${step}.jsonl`), JSON.stringify(ev) + '\n', () => {});
  }
  getLog(id, step) {
    const k = `${id}/${step}`;
    if (!this.logs.has(k)) {
      const f = path.join(this.workDir, id, 'logs', `${step}.jsonl`);
      if (existsSync(f)) this.logs.set(k, readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
    }
    return this.logs.get(k) || [];
  }

  // ---------- planning ----------
  async plan(text) {
    if (this.planner.status === 'running') return;
    this.planner = { status: 'running', text, summary: '', log: [], cost: 0, startedAt: Date.now() };
    this.pushPlanner();
    const emit = (ev, ephemeral) => {
      ev.t = Date.now();
      if (!ephemeral) this.planner.log.push(ev);
      this.emit('msg', { type: 'log', id: 'planner', step: 'plan', ev });
    };
    const res = await runPlanner(text, emit).done;
    this.planner.cost = res.cost;
    if (!res.films) {
      this.planner.status = 'failed';
      this.planner.summary = res.summary || 'Planung fehlgeschlagen';
      this.pushPlanner();
      return;
    }
    const plan = normalizePlan(res);
    this.planner.status = 'done';
    this.planner.summary = plan.summary;
    this.planner.plan = plan;
    this.maxParallel = plan.maxParallel;
    const batch = randomUUID().slice(0, 6);
    plan.films.forEach((f, i) => this.createPipeline({ ...f, batch, index: i + 1, total: plan.films.length, config: structuredClone(plan.config) }));
    this.pushPlanner();
    this.emit('msg', { type: 'meta', maxParallel: this.maxParallel });
    this.schedule();
  }

  createPipeline({ title, brief, batch, index, total, config }) {
    const id = `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
    const p = {
      id, batch, index, total, title, brief, config,
      status: 'queued', createdAt: Date.now(), updatedAt: Date.now(),
      reworkCount: 0, cost: 0, issues: [],
      steps: STEP_DEFS.map((d) => ({
        key: d.key, name: d.name,
        status: config.steps[d.key].enabled ? 'pending' : 'skipped',
        attempts: 0, summary: '', issues: [], cost: 0, tokens: null, activity: '',
      })),
      film: null, render: null, nextStep: 0,
    };
    mkdirSync(path.join(this.workDir, id), { recursive: true });
    this.pipelines.set(id, p);
    this.order.unshift(id);
    this.pushPipeline(p);
    return p;
  }

  // ---------- scheduling ----------
  schedule() {
    const running = [...this.pipelines.values()].filter((p) => p.status === 'running' || p.status === 'pausing').length;
    let free = this.maxParallel - running;
    const queued = this.order.map((id) => this.pipelines.get(id)).filter((p) => p?.status === 'queued').reverse();
    for (const p of queued) {
      if (free-- <= 0) break;
      this.runPipeline(p);
    }
  }

  async runPipeline(p) {
    p.status = 'running';
    p.startedAt ??= Date.now();
    this.pushPipeline(p);
    let i = p.nextStep || 0;
    while (i < p.steps.length) {
      if (p.status === 'pausing') { p.status = 'paused'; p.nextStep = i; this.pushPipeline(p); return this.schedule(); }
      if (p.status !== 'running') { p.nextStep = i; return this.schedule(); }
      const st = p.steps[i];
      const cfg = p.config.steps[st.key];
      if (!cfg.enabled || st.status === 'skipped') { st.status = 'skipped'; i++; continue; }
      if (st.status === 'done' && !st.forceRerun) { i++; continue; }
      st.forceRerun = false;
      let res;
      try { res = await this.runStep(p, i); }
      catch (e) { this.active.delete(p.id); res = { status: 'failed', summary: `Interner Fehler: ${e.message}`, issues: [] }; st.summary = res.summary; }
      if (res.status === 'stopped') {
        st.status = 'stopped';
        if (p.status === 'running') p.status = 'stopped';
        p.nextStep = i;
        this.pushPipeline(p);
        return this.schedule();
      }
      if (res.status === 'failed') {
        st.status = 'failed';
        p.status = 'failed';
        p.nextStep = i;
        this.pushPipeline(p);
        return this.schedule();
      }
      if (st.key === 'framecheck' && res.status === 'rework') {
        if (p.reworkCount < p.config.reworkLoops) {
          p.reworkCount++;
          p.issues = res.issues;
          st.status = 'rework';
          const r = p.steps.findIndex((s) => s.key === 'render');
          p.steps[r].status = 'pending';
          this.pushPipeline(p);
          i = r;
          continue;
        }
        st.status = 'done';
        st.summary += ' (Mängel bleiben – keine Nachbesserungsrunden mehr übrig)';
      } else {
        st.status = 'done';
      }
      this.pushPipeline(p);
      i++;
    }
    p.status = p.film ? 'done' : 'failed';
    p.finishedAt = Date.now();
    p.nextStep = p.steps.length;
    this.pushPipeline(p);
    this.schedule();
  }

  async runStep(p, i) {
    const st = p.steps[i];
    const cfg = p.config.steps[st.key];
    const dir = path.join(this.workDir, p.id);
    st.status = 'running';
    st.attempts++;
    st.startedAt = Date.now();
    st.endedAt = null;
    st.activity = 'startet …';
    st.model = cfg.model;
    st.effort = cfg.effort;
    this.pushPipeline(p);

    const renderAttempt = st.key === 'render' ? p.reworkCount + 1 : 1;
    const { system, prompt, tools } = stepPrompt(st.key, p, { issues: p.issues, attempt: renderAttempt });
    const abort = new AbortController();
    let lastProgressPush = 0;
    const mcpServers = stepMcp(st.key, {
      dir,
      signal: abort.signal,
      onProgress: (frame, total, buf) => {
        const now = Date.now();
        p.render = { frame, total };
        // throttle UI frames to ~12/s — low latency without flooding
        if (now - lastProgressPush > 80 || frame === total) {
          lastProgressPush = now;
          this.emit('msg', { type: 'render', id: p.id, frame, total, jpeg: buf.toString('base64') });
        }
      },
      onFilm: async (meta) => {
        p.film = {
          url: `/films/${p.id}/film.mp4?v=${Date.now()}`,
          thumb: `/films/${p.id}/thumb.jpg?v=${Date.now()}`,
          duration: meta.duration, width: meta.width, height: meta.height, fps: meta.fps,
          version: (p.film?.version || 0) + 1, renderedAt: Date.now(),
        };
        p.render = null;
        this.pushPipeline(p);
      },
    });

    const header = `Schritt „${st.name}“ · Versuch ${st.attempts}`;
    this.logEvent(p.id, st.key, { kind: 'section', text: header });
    this.logEvent(p.id, st.key, { kind: 'prompt', text: prompt });
    const emit = (ev, ephemeral) => {
      if (ev.kind === 'tool') { st.activity = ev.label; this.pushPipeline(p); }
      else if (ev.kind === 'text') { st.activity = ev.text.split('\n')[0].slice(0, 140); this.pushPipeline(p); }
      else if (ev.kind === 'tokens') { st.tokens = ev.usage; }
      this.logEvent(p.id, st.key, ev, ephemeral);
    };
    const agent = runAgent({
      prompt, systemPrompt: system, model: cfg.model, effort: cfg.effort, maxTurns: cfg.maxTurns,
      cwd: dir, tools, mcpServers, emit,
    });
    const origAbort = agent.abort;
    agent.abort = () => { abort.abort(); origAbort(); };
    this.active.set(p.id, { agent, stepKey: st.key });
    const res = await agent.done;
    this.active.delete(p.id);
    st.cost += res.cost || 0;
    p.cost = p.steps.reduce((a, s) => a + s.cost, 0);
    st.summary = res.summary;
    st.issues = res.issues || [];
    st.endedAt = Date.now();
    st.durationMs = (st.durationMs || 0) + (res.durationMs || 0);
    st.activity = '';
    p.render = null;
    if (st.key === 'render' && res.status === 'done' && !existsSync(path.join(dir, 'film.mp4'))) {
      res.status = 'failed';
      st.summary = 'Agent meldete fertig, aber film.mp4 wurde nie gerendert.';
    }
    this.logEvent(p.id, st.key, { kind: 'result', status: res.status, text: res.summary, issues: res.issues, cost: res.cost });
    return res;
  }

  // ---------- controls ----------
  get(id) { const p = this.pipelines.get(id); if (!p) throw new Error('Pipeline nicht gefunden'); return p; }

  pause(id) { const p = this.get(id); if (p.status === 'running') { p.status = 'pausing'; this.pushPipeline(p); } else if (p.status === 'queued') { p.status = 'paused'; this.pushPipeline(p); } }
  resume(id) {
    const p = this.get(id);
    if (p.status === 'pausing') { p.status = 'running'; this.pushPipeline(p); return; }
    if (['paused', 'stopped', 'failed'].includes(p.status)) { p.status = 'queued'; this.pushPipeline(p); this.schedule(); }
  }
  stop(id) {
    const p = this.get(id);
    if (['running', 'pausing'].includes(p.status)) { p.status = 'stopped'; this.pushPipeline(p); this.active.get(id)?.agent.abort(); }
    else if (['queued', 'paused'].includes(p.status)) { p.status = 'stopped'; this.pushPipeline(p); }
  }
  stopAll() { for (const id of this.order) { try { this.stop(id); } catch {} } }

  retryStep(id, stepKey) {
    const p = this.get(id);
    if (['running', 'pausing'].includes(p.status)) throw new Error('Pipeline läuft noch – erst stoppen oder pausieren.');
    const i = p.steps.findIndex((s) => s.key === stepKey);
    p.steps.forEach((s, j) => { if (j >= i && s.status !== 'skipped') { s.status = 'pending'; } });
    p.steps[i].status = 'pending';
    p.steps[i].forceRerun = true;
    if (stepKey === 'render') p.reworkCount = 0;
    p.nextStep = i;
    p.status = 'queued';
    this.pushPipeline(p);
    this.schedule();
  }
  skipStep(id, stepKey) {
    const p = this.get(id);
    const st = p.steps.find((s) => s.key === stepKey);
    if (stepKey === 'render') throw new Error('Rendern kann nicht übersprungen werden.');
    const act = this.active.get(id);
    if (act?.stepKey === stepKey) throw new Error('Schritt läuft – erst abbrechen.');
    p.config.steps[stepKey].enabled = !p.config.steps[stepKey].enabled;
    st.status = p.config.steps[stepKey].enabled ? 'pending' : 'skipped';
    this.pushPipeline(p);
  }
  abortStep(id) { this.stop(id); }
  send(id, stepKey, text) {
    const act = this.active.get(id);
    if (!act || act.stepKey !== stepKey) throw new Error('Dieser Agent läuft gerade nicht.');
    if (!act.agent.send(`[Nachricht vom Regisseur] ${text}`)) throw new Error('Agent nimmt keine Nachrichten mehr an.');
  }
  async setStepConfig(id, stepKey, patch) {
    const p = this.get(id);
    const cfg = p.config.steps[stepKey];
    for (const k of ['model', 'effort', 'maxTurns', 'webSearch']) if (patch[k] !== undefined) cfg[k] = patch[k];
    const act = this.active.get(id);
    if (act?.stepKey === stepKey && patch.model) await act.agent.setModel(patch.model).catch(() => {});
    this.pushPipeline(p);
  }
  setPipelineConfig(id, patch) {
    const p = this.get(id);
    if (patch.reworkLoops !== undefined) p.config.reworkLoops = Math.max(0, Math.min(3, +patch.reworkLoops));
    this.pushPipeline(p);
  }
  setMaxParallel(n) { this.maxParallel = Math.max(1, Math.min(8, +n || 1)); this.emit('msg', { type: 'meta', maxParallel: this.maxParallel }); this.schedule(); }
  async remove(id) {
    const p = this.get(id);
    if (['running', 'pausing'].includes(p.status)) throw new Error('Pipeline läuft – erst stoppen.');
    this.pipelines.delete(id);
    this.order = this.order.filter((x) => x !== id);
    await fs.rm(path.join(this.workDir, id), { recursive: true, force: true });
    this.emit('msg', { type: 'removed', id });
    this.save();
  }
}
