const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const STATE_DE = { queued: 'wartet', running: 'läuft', pausing: 'pausiert nach Schritt', paused: 'pausiert', stopped: 'gestoppt', failed: 'Fehler', done: 'fertig' };
const STEP_DE = { pending: 'offen', running: 'läuft', done: 'fertig', failed: 'Fehler', rework: 'Nachbesserung', stopped: 'abgebrochen', skipped: 'übersprungen' };
const FILES = { research: ['research.md'], visual: ['visual-spec.md'], dramaturgy: ['dramaturgy.md', 'storyboard.json'], render: ['film.html', 'film.mp4'], framecheck: ['framecheck.md'] };

const S = { pipelines: new Map(), order: [], planner: null, plannerStream: '', selFilm: null, insp: null, tails: new Map(), expanded: new Set(), collapsed: new Set(), live: new Map() };
// ---------- live connection: Server-Sent Events in, JSON POST out ----------
function connect() {
  const es = new EventSource('/events');
  es.onopen = () => { $('#conn').textContent = 'live verbunden'; $('#conn').className = 'conn ok'; };
  es.onerror = () => { $('#conn').textContent = 'getrennt – verbinde neu …'; $('#conn').className = 'conn'; };
  es.onmessage = (e) => handle(JSON.parse(e.data));
}
async function cmd(c, data = {}) {
  try {
    const r = await fetch('/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cmd: c, ...data }) });
    const j = await r.json();
    if (!j.ok) toast(j.error || 'Fehler');
    return j;
  } catch { toast('Keine Verbindung zum Studio-Server.'); return { ok: false }; }
}

function applyMode() {
  const plugin = S.mode === 'plugin';
  document.body.classList.toggle('mode-plugin', plugin);
  $('#go').textContent = plugin ? 'Befehl kopieren' : 'Filme generieren';
  $('.hint').textContent = plugin
    ? 'Im Plugin-Modus startet Claude Code die Filme: Befehl kopieren und in Claude Code einfügen.'
    : '⌘ ↵ zum Starten · Modelle, Aufwand und Anzahl liest der Planer aus dem Text';
  $('#warnings').innerHTML = (S.warnings || []).map((w) => `<p>${esc(w)}</p>`).join('');
}

function handle(m) {
  switch (m.type) {
    case 'snapshot':
      S.pipelines = new Map(m.pipelines.map((p) => [p.id, p]));
      S.order = m.pipelines.map((p) => p.id);
      S.planner = m.planner;
      S.mode = m.mode;
      S.warnings = m.warnings;
      $('#par').value = m.maxParallel;
      applyMode();
      renderAll();
      if (S.insp) loadLog();
      break;
    case 'pipeline': {
      const p = m.pipeline;
      const prev = S.pipelines.get(p.id);
      if (!prev) S.order.unshift(p.id);
      S.pipelines.set(p.id, p);
      if (!p.render) S.live.delete(p.id);
      renderPipeline(p);
      if ((p.film?.version !== prev?.film?.version)) { renderFilms(); if (!S.selFilm || S.selFilm === p.id) selectFilm(p.id, false); }
      if (S.insp?.id === p.id) renderInspHead();
      break;
    }
    case 'removed': S.pipelines.delete(m.id); S.order = S.order.filter((x) => x !== m.id); document.getElementById('pl-' + m.id)?.remove(); renderFilms(); break;
    case 'planner': S.planner = { ...S.planner, ...m.planner }; if (m.planner.status === 'running') S.plannerStream = ''; renderPlan(); $('#go').disabled = m.planner.status === 'running'; break;
    case 'meta': $('#par').value = m.maxParallel; break;
    case 'render': onRenderFrame(m); break;
    case 'log': onLog(m); break;
  }
}

// ---------- plan panel ----------
function renderPlan() {
  const pl = S.planner;
  if (!pl || pl.status === 'idle') { $('#plan').innerHTML = ''; return; }
  if (pl.status === 'running') {
    $('#plan').innerHTML = `<p class="sum"><b>Planer-Agent liest deine Eingabe …</b></p><div class="stream" id="planStream">${esc(S.plannerStream)}</div>`;
    return;
  }
  if (pl.status === 'failed') { $('#plan').innerHTML = `<p class="sum" style="color:var(--fail)">${esc(pl.summary)}</p>`; return; }
  const plan = pl.plan;
  if (!plan) { $('#plan').innerHTML = ''; return; }
  const c = plan.config;
  const rows = Object.entries(c.steps).map(([k, s]) => `<tr><td>${esc(stepName(k))}</td><td>${s.enabled ? esc(s.model) : '–'}</td><td>${s.enabled ? esc(s.effort) : ''}</td><td>${s.enabled ? s.maxTurns + ' Züge' : 'aus'}</td><td>${k === 'research' && s.enabled ? (s.webSearch ? 'mit Websuche' : 'ohne Websuche') : ''}</td></tr>`).join('');
  $('#plan').innerHTML = `<p class="sum">${esc(plan.summary)}</p>
    <ol class="films-planned">${plan.films.map((f) => `<li><b>${esc(f.title)}</b></li>`).join('')}</ol>
    <table><tr><th>Schritt</th><th>Modell</th><th>Effort</th><th>Umfang</th><th></th></tr>${rows}</table>
    <p class="sum" style="margin-top:8px;color:var(--muted)">${c.durationSec} s · ${c.aspect} · ${c.fps} fps · ${c.reworkLoops} Nachbesserungsrunde(n)<span class="cost"> · Planung ${fmtCost(pl.cost)}</span></p>`;
}
const stepName = (k) => ({ research: 'Recherche', visual: 'Visuelle Spezifikation', dramaturgy: 'Dramaturgie', render: 'Bauen & Rendern', framecheck: 'Frame-Check' }[k] || k);

// ---------- pipelines ----------
function renderAll() { renderPlan(); $('#pipelines').innerHTML = ''; [...S.order].reverse().forEach((id) => renderPipeline(S.pipelines.get(id))); renderFilms(); emptyState(); if (!S.selFilm) { const f = firstFilm(); if (f) selectFilm(f, false); } }
function emptyState() { if (!S.order.length) $('#pipelines').innerHTML = '<div class="empty">Noch keine Pipelines. Beschreibe oben, welche Filme entstehen sollen – pro Film startet eine Pipeline.</div>'; else $('#pipelines .empty')?.remove(); }
const fmtCost = (c) => (c ? `$${c.toFixed(c < 1 ? 3 : 2)}` : '$0');
const fmtDur = (ms) => { if (!ms) return ''; const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`; };

function renderPipeline(p) {
  if (!p) return;
  emptyState();
  let el = document.getElementById('pl-' + p.id);
  if (!el) { el = document.createElement('article'); el.id = 'pl-' + p.id; el.className = 'pl'; $('#pipelines').prepend(el); }
  const active = ['running', 'pausing'].includes(p.status);
  const open = S.expanded.has(p.id) || (active && !S.collapsed.has(p.id));
  el.className = `pl ${p.status}`;
  const run = p.steps.find((s) => s.status === 'running');
  const ctrl = active
    ? `${p.status === 'running' ? `<button data-a="pause">Pausieren</button>` : `<button data-a="resume">Weiter</button>`}<button data-a="stop" class="danger">Stoppen</button>`
    : ['paused', 'stopped', 'failed'].includes(p.status) ? `<button data-a="resume">Fortsetzen</button><button data-a="remove" class="ghost">Entfernen</button>`
    : p.status === 'queued' ? `<button data-a="pause">Zurückhalten</button>` : `<button data-a="remove" class="ghost">Entfernen</button>`;
  el.innerHTML = `
    <div class="pl-bar" data-a="toggle">
      <div class="pl-name"><strong>${esc(p.title)}</strong><span class="idx">Film ${p.index}/${p.total}${p.reworkCount ? ` · Nachbesserung ${p.reworkCount}/${p.config.reworkLoops}` : ''}</span></div>
      <div class="pl-meta">
        ${open ? '' : `<span class="mini">${p.steps.map((s) => `<i class="${s.status}" title="${esc(s.name)}"></i>`).join('')}</span>`}
        <span class="state ${p.status}">${STATE_DE[p.status] || p.status}</span>
        <span class="cost">${fmtCost(p.cost)}</span>
        ${ctrl}
      </div>
    </div>
    ${open ? `<div class="pl-body">
      <div class="steps">${p.steps.map((s) => {
        const c = p.config.steps[s.key];
        const dur = s.status === 'running' ? '' : fmtDur(s.durationMs);
        return `<button class="step ${s.status} ${S.insp?.id === p.id && S.insp.step === s.key ? 'sel' : ''}" data-step="${s.key}">
          <div class="n"><span>${esc(s.name)}</span>${s.attempts > 1 ? `<span>×${s.attempts}</span>` : ''}</div>
          <div class="cfg">${c.enabled ? `${c.model} · ${c.effort} · ${c.maxTurns} Züge` : 'deaktiviert'}</div>
          <div class="st">${STEP_DE[s.status] || s.status}${dur ? ' · ' + dur : ''}<span class="cost">${s.cost ? ' · ' + fmtCost(s.cost) : ''}</span></div>
        </button>`;
      }).join('')}</div>
      ${run ? `<div class="activity" id="act-${p.id}"><b>${esc(run.name)}:</b> ${esc(S.tails.get(p.id) || run.activity)}</div>` : (p.steps.find((s) => s.status === 'failed') ? `<div class="activity" style="color:var(--fail)">${esc(p.steps.find((s) => s.status === 'failed').summary)}</div>` : '')}
      ${p.render ? `<div class="renderbar"><i id="rb-${p.id}" style="width:${(100 * p.render.frame / p.render.total).toFixed(1)}%"></i></div>` : ''}
    </div>` : ''}`;
}

$('#pipelines').addEventListener('click', (e) => {
  const el = e.target.closest('.pl'); if (!el) return;
  const id = el.id.slice(3);
  const p = S.pipelines.get(id);
  const stepBtn = e.target.closest('[data-step]');
  if (stepBtn) return openInspector(id, stepBtn.dataset.step);
  const a = e.target.closest('[data-a]')?.dataset.a;
  if (a === 'toggle') {
    const active = ['running', 'pausing'].includes(p.status);
    const open = S.expanded.has(id) || (active && !S.collapsed.has(id));
    if (open) { S.expanded.delete(id); S.collapsed.add(id); } else { S.expanded.add(id); S.collapsed.delete(id); }
    if (p.film || p.render) selectFilm(id);
    return renderPipeline(p);
  }
  if (a === 'remove' && !confirm(`„${p.title}“ mit allen Dateien löschen?`)) return;
  if (a) cmd(a, { id });
});

// ---------- live render frames ----------
function onRenderFrame(m) {
  const p = S.pipelines.get(m.id);
  if (p) p.render = { frame: m.frame, total: m.total };
  S.live.set(m.id, m);
  const bar = document.getElementById('rb-' + m.id);
  if (bar) bar.style.width = (100 * m.frame / m.total).toFixed(1) + '%'; else if (p) renderPipeline(p);
  if (!S.selFilm || S.selFilm === m.id || !S.pipelines.get(S.selFilm)?.film) { if (S.selFilm !== m.id) selectFilm(m.id, false); showLive(m); }
}
function showLive(m) {
  const img = $('#live');
  img.hidden = false; $('#video').hidden = true; $('#gateEmpty').hidden = true;
  img.src = 'data:image/jpeg;base64,' + m.jpeg;
  $('#liveBadge').hidden = false;
  $('#liveBadge').textContent = `Live vom Renderer · Frame ${m.frame}/${m.total}`;
  $('#nowTitle').textContent = S.pipelines.get(m.id)?.title || '';
}

// ---------- player ----------
const video = $('#video');
function filmIds() { return S.order.filter((id) => S.pipelines.get(id)?.film); }
function firstFilm() { return filmIds()[0]; }
function renderFilms() {
  const ids = filmIds();
  $('#films').innerHTML = ids.length ? ids.map((id) => {
    const p = S.pipelines.get(id);
    return `<li class="${S.selFilm === id ? 'sel' : ''}"><button data-id="${id}"><img src="${p.film.thumb}" alt=""><span><span class="t">${esc(p.title)}</span><br><span class="m">${p.film.duration} s · ${p.film.width}×${p.film.height}${p.status !== 'done' ? ' · ' + (STATE_DE[p.status] || '') : ''}</span></span></button></li>`;
  }).join('') : '<li class="empty">Hier landen deine fertigen Filme. Klick zum Abspielen.</li>';
}
$('#films').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) selectFilm(b.dataset.id, true); });

function selectFilm(id, autoplay) {
  const p = S.pipelines.get(id);
  S.selFilm = id;
  renderFilms();
  $('#nowTitle').textContent = p?.title || '–';
  const live = S.live.get(id);
  if (live && p?.render) return showLive(live);
  $('#live').hidden = true; $('#liveBadge').hidden = true;
  if (!p?.film) { video.hidden = true; $('#gateEmpty').hidden = false; return; }
  $('#gateEmpty').hidden = true; video.hidden = false;
  if (!video.src.endsWith(p.film.url)) video.src = p.film.url;
  if (autoplay) video.play().catch(() => {});
}
function step(dir) { const ids = filmIds(); if (!ids.length) return; const i = ids.indexOf(S.selFilm); selectFilm(ids[(i + dir + ids.length) % ids.length], true); }
$('#prev').onclick = () => step(-1);
$('#next').onclick = () => step(1);
$('#play').onclick = () => { if (video.hidden) return; video.paused ? video.play() : video.pause(); };
$('#stop').onclick = () => { video.pause(); video.currentTime = 0; };
video.onplay = video.onpause = () => { $('#playIcon').innerHTML = video.paused ? '<path d="M7 4v16l13-8z"/>' : '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>'; $('#play').title = video.paused ? 'Abspielen' : 'Pause'; };
video.ontimeupdate = () => {
  const t = video.currentTime, fps = S.pipelines.get(S.selFilm)?.film?.fps || 30;
  $('#tc').textContent = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}:${String(Math.floor((t % 1) * fps)).padStart(2, '0')}`;
  if (video.duration) $('#seek').value = (1000 * t / video.duration) | 0;
};
$('#seek').oninput = (e) => { if (video.duration) video.currentTime = video.duration * e.target.value / 1000; };

// ---------- planning ----------
async function go() {
  const text = $('#prompt').value.trim();
  if (!text) return $('#prompt').focus();
  if (S.mode === 'plugin') {
    const command = `/kurzfilm-studio:kurzfilm ${text}`;
    try { await navigator.clipboard.writeText(command); toast('Kopiert – jetzt in Claude Code einfügen.'); }
    catch { prompt('In Claude Code einfügen:', command); }
    return;
  }
  $('#go').disabled = true;
  const r = await cmd('plan', { text });
  if (!r.ok) $('#go').disabled = false;
}
$('#go').onclick = go;
$('#prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go(); });
$('#par').onchange = (e) => cmd('maxParallel', { value: +e.target.value });
$('#stopAll').onclick = () => cmd('stopAll');

// ---------- inspector ----------
function openInspector(id, step) {
  S.insp = { id, step, liveEl: null };
  $('#inspector').hidden = false;
  S.order.forEach((x) => renderPipeline(S.pipelines.get(x)));
  renderInspHead();
  $('#log').innerHTML = '<div class="ev status">lade Verlauf …</div>';
  loadLog();
}
async function loadLog() {
  const { id, step } = S.insp;
  const r = await cmd('getLog', { id, step });
  if (!r.ok || S.insp?.id !== id || S.insp.step !== step) return;
  $('#log').innerHTML = ''; S.insp.liveEl = null;
  (r.events || []).forEach(addEv);
  scrollLog(true);
}
$('#inspClose').onclick = () => { const id = S.insp?.id; S.insp = null; $('#inspector').hidden = true; if (id) renderPipeline(S.pipelines.get(id)); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.insp) $('#inspClose').click(); });

function renderInspHead() {
  const p = S.pipelines.get(S.insp.id); if (!p) return;
  const s = p.steps.find((x) => x.key === S.insp.step);
  const c = p.config.steps[s.key];
  const running = s.status === 'running';
  const pActive = ['running', 'pausing'].includes(p.status);
  $('#inspFilm').textContent = `${p.title} · Film ${p.index}/${p.total}`;
  $('#inspTitle').textContent = s.name;
  $('#inspStatus').innerHTML = `<span class="state ${s.status === 'running' ? 'running' : s.status === 'done' ? 'done' : s.status === 'failed' ? 'failed' : 'stopped'}">${STEP_DE[s.status]}</span>${s.attempts ? ` · Versuch ${s.attempts}` : ''}${s.cost ? ' · ' + fmtCost(s.cost) : ''}${s.tokens ? ` · ${(s.tokens.output / 1000).toFixed(1)}k Tokens erzeugt` : ''}${s.summary && !running ? `<br>${esc(s.summary)}` : ''}`;
  const sel = (name, opts, v) => `<select data-k="${name}">${opts.map((o) => `<option ${o == v ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
  if (!document.activeElement?.closest('#inspConfig')) {
    $('#inspConfig').innerHTML = `
      <label>Modell ${sel('model', ['haiku', 'sonnet', 'opus', 'fable'], c.model)}</label>
      <label>Effort ${sel('effort', ['low', 'medium', 'high', 'xhigh', 'max'], c.effort)}</label>
      <label>Züge <input type="number" data-k="maxTurns" min="3" max="80" value="${c.maxTurns}"></label>
      ${s.key === 'research' ? `<label><input type="checkbox" data-k="webSearch" ${c.webSearch ? 'checked' : ''}> Websuche</label>` : ''}
      ${s.key === 'framecheck' ? `<label>Nachbesserungen <input type="number" data-k="reworkLoops" min="0" max="3" value="${p.config.reworkLoops}"></label>` : ''}`;
  }
  $('#inspActions').innerHTML = `
    ${running ? '<button data-x="stop" class="danger">Agent abbrechen</button>' : ''}
    ${!pActive ? `<button data-x="retry">${s.attempts ? 'Ab hier neu starten' : 'Ab hier starten'}</button>` : ''}
    ${!running && s.key !== 'render' ? `<button data-x="skip" class="ghost">${c.enabled ? 'Schritt deaktivieren' : 'Schritt aktivieren'}</button>` : ''}
    ${running ? `<span style="color:var(--muted)">${S.mode === 'plugin' ? 'Abbrechen greift beim nächsten Tool-Aufruf des Agenten. Modell und Effort gelten ab dem nächsten Start dieses Schritts.' : 'Änderungen am Modell greifen sofort, Effort und Züge ab dem nächsten Lauf.'}</span>` : ''}`;
  $('#inspFiles').innerHTML = (FILES[s.key] || []).map((f) => `<a href="/films/${p.id}/${f}" target="_blank" rel="noopener">${f}</a>`).join(' ');
  $('#say').classList.toggle('off', !running);
  $('#sayText').placeholder = S.mode === 'plugin' ? 'Anweisung – erreicht den Agenten nach seinem nächsten Tool-Aufruf …' : 'Anweisung an diesen Agenten …';
}
$('#inspConfig').addEventListener('change', (e) => {
  const k = e.target.dataset.k; if (!k) return;
  const v = e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'number' ? +e.target.value : e.target.value;
  if (k === 'reworkLoops') cmd('pipelineConfig', { id: S.insp.id, patch: { reworkLoops: v } });
  else cmd('stepConfig', { id: S.insp.id, step: S.insp.step, patch: { [k]: v } });
  e.target.blur();
});
$('#inspActions').addEventListener('click', (e) => {
  const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
  cmd(x, { id: S.insp.id, step: S.insp.step });
});
$('#say').onsubmit = (e) => { e.preventDefault(); const t = $('#sayText').value.trim(); if (!t) return; cmd('send', { id: S.insp.id, step: S.insp.step, text: t }); $('#sayText').value = ''; };

// ---------- log events ----------
function onLog({ id, step, ev }) {
  if (id === 'planner') {
    if (ev.kind === 'delta') { S.plannerStream += ev.text; const el = $('#planStream'); if (el) { el.textContent = S.plannerStream; el.scrollTop = 1e9; } }
    return;
  }
  if (ev.kind === 'delta') {
    const t = ((S.tails.get(id) || '') + ev.text).replace(/\s+/g, ' ').slice(-160);
    S.tails.set(id, t);
    const act = document.getElementById('act-' + id);
    if (act) act.lastChild.textContent = ' ' + t;
  } else if (ev.kind === 'tool') S.tails.set(id, '');
  if (S.insp?.id === id && S.insp.step === step) {
    addEv(ev);
    scrollLog();
    if (ev.kind === 'tokens' || ev.kind === 'cost' || ev.kind === 'result') renderInspHead();
  }
}
function scrollLog(force) { const l = $('#log'); if (force || l.scrollHeight - l.scrollTop - l.clientHeight < 160) l.scrollTop = l.scrollHeight; }
function addEv(ev) {
  const log = $('#log');
  const I = S.insp;
  if (ev.kind === 'delta') {
    if (!I.liveEl || I.liveEl.dataset.stream !== ev.stream) {
      I.liveEl = document.createElement('div');
      I.liveEl.className = `ev live ${ev.stream === 'thinking' ? 'thinking' : 'text'}`;
      I.liveEl.dataset.stream = ev.stream;
      log.append(I.liveEl);
    }
    I.liveEl.textContent += ev.text;
    return;
  }
  if (['tokens', 'cost', 'usage'].includes(ev.kind)) return;
  if (ev.kind === 'text' || ev.kind === 'thinking') {
    // the streamed version of this block is already on screen – finalize it
    const live = [...log.querySelectorAll('.ev.live')].find((x) => x.dataset.stream === ev.kind);
    if (live) { live.classList.remove('live'); live.textContent = ev.text; I.liveEl = null; return; }
  } else if (I.liveEl) { I.liveEl.classList.remove('live'); I.liveEl = null; }
  if (ev.kind === 'tool_result') {
    const tool = log.querySelector(`[data-tool="${CSS.escape(ev.id)}"]`);
    if (tool) { const r = document.createElement('span'); r.className = `res ${ev.error ? 'err' : ''}`; r.textContent = ev.text || '(leer)'; tool.append(r); }
    return;
  }
  const el = document.createElement('div');
  el.className = `ev ${ev.kind} ${ev.status || ''}`;
  if (ev.kind === 'tool') { el.dataset.tool = ev.id; el.textContent = '▸ ' + ev.label; el.title = ev.input; }
  else if (ev.kind === 'result') el.textContent = `${{ done: 'Fertig', failed: 'Fehler', rework: 'Nachbesserung nötig', stopped: 'Abgebrochen' }[ev.status] || ev.status}: ${ev.text}${ev.issues?.length ? '\n• ' + ev.issues.join('\n• ') : ''}`;
  else if (ev.kind === 'user') el.textContent = 'Du: ' + ev.text;
  else if (ev.kind === 'prompt') { el.textContent = ev.text; el.title = 'Klicken zum Aufklappen'; el.onclick = () => el.classList.toggle('open'); }
  else el.textContent = ev.text;
  log.append(el);
}

let toastT;
function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (el.hidden = true), 3500); }

connect();
