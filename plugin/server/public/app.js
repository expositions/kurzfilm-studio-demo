const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// One term per concept (see "Hilfe und Begriffe" in index.html): Pausieren, Fortsetzen, Stoppen, Löschen.
const STATE_DE = { queued: 'wartet', running: 'läuft', pausing: 'pausiert nach diesem Schritt', paused: 'pausiert', stopped: 'gestoppt', failed: 'Fehler', done: 'fertig' };
const STEP_DE = { pending: 'offen', running: 'läuft', done: 'fertig', failed: 'Fehler', rework: 'Nachbesserung', stopped: 'gestoppt', skipped: 'übersprungen' };
const RESULT_DE = { done: 'Fertig', failed: 'Fehler', rework: 'Nachbesserung nötig', stopped: 'Gestoppt' };
const FILES = { research: ['research.md'], visual: ['visual-spec.md'], dramaturgy: ['dramaturgy.md', 'storyboard.json'], render: ['film.html', 'film.mp4'], framecheck: ['framecheck.md'] };
const LIMIT = { plan: 8000, send: 4000 }; // same limits the server applies
const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.userAgentData?.platform || navigator.platform || '');
const KEYS = IS_MAC ? '⌘ + Enter' : 'Strg + Enter';
const NEW_TAB = '<span class="sr-only"> (öffnet in neuem Tab)</span>';

const S = { pipelines: new Map(), order: [], planner: null, plannerStream: '', selFilm: null, insp: null, tails: new Map(), expanded: new Set(), collapsed: new Set(), live: new Map() };

// ---------- announcements for screen readers, toasts ----------
function announce(text, assertive = false) {
  const el = assertive ? $('#srAlert') : $('#srStatus');
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 60); // re-set so identical messages are read again
}
let toastT;
function toast(text, { error = false } = {}) {
  const el = $('#toast');
  $('#toastText').textContent = text;
  el.classList.toggle('err', error);
  $('#toastClose').hidden = !error;
  el.hidden = false;
  el.dataset.ms = error ? 15000 : 4500;
  announce(text, error);
  armToast();
}
function armToast() { clearTimeout(toastT); toastT = setTimeout(hideToast, +$('#toast').dataset.ms || 4500); }
function hideToast(force) {
  const el = $('#toast');
  if (!force && (el.matches(':hover') || el.contains(document.activeElement))) return armToast();
  el.hidden = true;
}
$('#toast').addEventListener('mouseenter', () => clearTimeout(toastT));
$('#toast').addEventListener('mouseleave', armToast);
$('#toastClose').onclick = () => hideToast(true);

// Keep stack traces out of the UI – they belong in the server output.
const stripStack = (t) => String(t ?? '').split('\n').filter((l) => !/^\s+at\s/.test(l)).join('\n').trim();
const offlineHelp = () => (S.mode === 'plugin'
  ? 'Keine Verbindung zum Studio-Server. Er läuft in deiner Claude-Code-Sitzung: Ist sie noch offen? Starte dort sonst /kurzfilm-studio:kurzfilm neu und lade diese Seite neu.'
  : 'Keine Verbindung zum Studio-Server. Läuft er noch? Starte ihn im Terminal im Projektordner mit „npm start“ und lade diese Seite neu.');
const serverDetails = () => (S.mode === 'plugin' ? 'Details stehen in Claude Code.' : 'Details stehen im Terminal, in dem der Server läuft.');

// ---------- live connection: Server-Sent Events in, JSON POST out ----------
let connTimer = null, connWarned = false;
function setConn(text, cls) { const c = $('#conn'); if (c.textContent !== text) c.textContent = text; c.className = `conn ${cls}`; }
function connect() {
  const es = new EventSource('/events');
  es.onopen = () => {
    clearTimeout(connTimer); connTimer = null;
    setConn('live verbunden', 'ok');
    if (connWarned) { connWarned = false; hideToast(true); announce('Verbindung zum Studio-Server wiederhergestellt.'); }
  };
  es.onerror = () => {
    setConn('getrennt – verbinde neu …', '');
    if (es.readyState === EventSource.CLOSED) { es.close(); setTimeout(connect, 5000); }
    if (!connTimer) connTimer = setTimeout(() => {
      connTimer = null;
      if (es.readyState === EventSource.OPEN) return;
      setConn('keine Verbindung zum Server', 'bad');
      if (!connWarned) { connWarned = true; toast(offlineHelp(), { error: true }); }
    }, 8000);
  };
  es.onmessage = (e) => handle(JSON.parse(e.data));
}
async function cmd(c, data = {}) {
  let r, j;
  try { r = await fetch('/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cmd: c, ...data }) }); }
  catch { toast(offlineHelp(), { error: true }); return { ok: false }; }
  try { j = await r.json(); }
  catch { toast(`Der Studio-Server hat unerwartet geantwortet (HTTP ${r.status}). Lade die Seite neu und versuche es noch einmal. ${serverDetails()}`, { error: true }); return { ok: false }; }
  if (!j.ok) toast(j.error ? stripStack(j.error) : `Das hat nicht geklappt, der Server nannte keinen Grund. ${serverDetails()}`, { error: true });
  return j;
}

function applyMode() {
  const plugin = S.mode === 'plugin';
  document.body.classList.toggle('mode-plugin', plugin);
  $('#go').textContent = plugin ? 'Befehl kopieren' : 'Filme generieren';
  $('#hint').textContent = plugin
    ? 'Im Plugin-Modus startet Claude Code die Filme: Befehl kopieren und in Claude Code einfügen.'
    : `${KEYS} startet · Modelle, Effort und Anzahl liest der Planer aus dem Text`;
  $('.notice-cost').textContent = plugin
    ? 'Die Agenten laufen in deiner Claude-Code-Sitzung und verbrauchen dein Nutzungskontingent bzw. API-Guthaben.'
    : 'Jeder Lauf kostet API-Guthaben; die Kosten stehen bei jedem Schritt.';
  const html = (S.warnings || []).map((w) => `<p>${esc(w)}</p>`).join('');
  if (S.warningsHtml !== html) { S.warningsHtml = html; $('#warnings').innerHTML = html; } // avoid re-announcing on every snapshot
}

function handle(m) {
  switch (m.type) {
    case 'snapshot':
      S.pipelines = new Map(m.pipelines.map((p) => [p.id, p]));
      S.order = m.pipelines.map((p) => p.id);
      S.planner = m.planner;
      S.mode = m.mode;
      S.warnings = m.warnings;
      if (document.activeElement !== $('#par')) $('#par').value = m.maxParallel;
      applyMode();
      setGoBusy(m.planner?.status === 'running');
      renderAll();
      if (S.insp && !S.pipelines.has(S.insp.id)) closeInspector();
      else if (S.insp) { renderInspHead(); loadLog(); }
      break;
    case 'pipeline': {
      const p = m.pipeline;
      const prev = S.pipelines.get(p.id);
      if (!prev) S.order.unshift(p.id);
      S.pipelines.set(p.id, p);
      if (!p.render) S.live.delete(p.id);
      renderPipeline(p);
      if (prev && prev.status !== p.status) announce(`Film „${p.title}“: ${STATE_DE[p.status] || p.status}`);
      if ((p.film?.version !== prev?.film?.version)) { renderFilms(); if (!S.selFilm || S.selFilm === p.id) selectFilm(p.id, false); }
      if (S.insp?.id === p.id) renderInspHead();
      break;
    }
    case 'removed': {
      if (S.insp?.id === m.id) closeInspector();
      const el = document.getElementById('pl-' + m.id);
      const hadFocus = el?.contains(document.activeElement);
      const next = el && (el.nextElementSibling || el.previousElementSibling);
      S.pipelines.delete(m.id); S.order = S.order.filter((x) => x !== m.id);
      el?.remove(); renderFilms(); emptyState();
      if (hadFocus) (next?.querySelector('.pl-toggle') || $('#pipesHead')).focus();
      announce('Pipeline gelöscht.');
      break;
    }
    case 'planner': {
      const before = S.planner?.status;
      S.planner = { ...S.planner, ...m.planner };
      if (m.planner.status === 'running') S.plannerStream = '';
      renderPlan();
      setGoBusy(m.planner.status === 'running');
      if (m.planner.status && m.planner.status !== before) {
        if (m.planner.status === 'running') announce('Der Planer-Agent liest deine Eingabe …');
        else if (m.planner.status === 'done') { const n = S.planner.plan?.films?.length || 0; announce(`Plan fertig: ${n} ${n === 1 ? 'Film' : 'Filme'}. Die Pipelines starten.`); }
        else if (m.planner.status === 'failed') announce(`Planung fehlgeschlagen: ${stripStack(S.planner.summary)}`, true);
      }
      break;
    }
    case 'meta': if (document.activeElement !== $('#par')) $('#par').value = m.maxParallel; break;
    case 'render': onRenderFrame(m); break;
    case 'log': onLog(m); break;
  }
}

// ---------- focus helpers ----------
// Re-rendering via innerHTML destroys the focused element. Remember what had focus
// (by its data attribute, scoped to its pipeline) and put focus back afterwards.
function focusMemo(root, fallbacks = []) {
  const a = document.activeElement;
  if (!a || a === document.body || !root.contains(a)) return () => {};
  const attr = ['data-a', 'data-step', 'data-x', 'data-id', 'data-k'].find((k) => a.hasAttribute(k));
  const sel = attr ? `[${attr}="${CSS.escape(a.getAttribute(attr))}"]` : (a.id ? '#' + CSS.escape(a.id) : null);
  const scopeId = a.closest('.pl')?.id;
  return () => {
    if (a.isConnected) return;
    const scope = (scopeId && document.getElementById(scopeId)) || root;
    const t = (sel && scope.querySelector(sel)) || fallbacks.map((f) => scope.querySelector(f) || (f.startsWith('#') ? document.querySelector(f) : null)).find(Boolean);
    t?.focus({ preventScroll: true });
  };
}
function setGoBusy(busy) {
  const b = $('#go');
  if (busy) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled');
}
function fieldError(field, box, msg) {
  field.setAttribute('aria-invalid', 'true');
  box.textContent = msg; box.hidden = false;
  if (document.activeElement !== field) field.focus();
  announce(msg, true);
}
function clearFieldError(field, box) { field.removeAttribute('aria-invalid'); box.hidden = true; box.textContent = ''; }

// ---------- plan panel ----------
function renderPlan() {
  const pl = S.planner;
  if (!pl || pl.status === 'idle') { $('#plan').innerHTML = ''; return; }
  if (pl.status === 'running') {
    $('#plan').innerHTML = `<h2>Plan</h2><p class="sum"><b>Der Planer-Agent liest deine Eingabe …</b></p><div class="stream" id="planStream" role="region" aria-label="Notizen des Planer-Agenten" tabindex="0">${esc(S.plannerStream)}</div>`;
    return;
  }
  if (pl.status === 'failed') {
    $('#plan').innerHTML = `<h2>Plan</h2><p class="sum" style="color:var(--fail)">${esc(stripStack(pl.summary) || 'Die Planung ist fehlgeschlagen.')}</p><p class="legend">Passe die Beschreibung an und starte erneut. ${esc(serverDetails())}</p>`;
    return;
  }
  const plan = pl.plan;
  if (!plan) { $('#plan').innerHTML = ''; return; }
  const c = plan.config;
  const rows = Object.entries(c.steps).map(([k, s]) => `<tr><th scope="row">${esc(stepName(k))}</th><td>${s.enabled ? esc(s.model) : '–'}</td><td>${s.enabled ? esc(s.effort) : ''}</td><td>${s.enabled ? esc(s.maxTurns) + ' Züge' : 'aus'}</td><td>${k === 'research' && s.enabled ? (s.webSearch ? 'mit Websuche' : 'ohne Websuche') : ''}</td></tr>`).join('');
  $('#plan').innerHTML = `<h2>Plan</h2><p class="sum">${esc(plan.summary)}</p>
    <ol class="films-planned">${plan.films.map((f) => `<li><b>${esc(f.title)}</b></li>`).join('')}</ol>
    <table><tr><th scope="col">Schritt</th><th scope="col">Modell</th><th scope="col">Effort</th><th scope="col">Umfang</th><th scope="col"><span class="sr-only">Websuche</span></th></tr>${rows}</table>
    <p class="legend">Effort: wie gründlich das Modell nachdenkt · Züge: höchstens so viele Arbeitsschritte je Agent</p>
    <p class="sum" style="margin-top:8px;color:var(--muted)">${esc(c.durationSec)} s · ${esc(c.aspect)} · ${esc(c.fps)} fps · ${esc(c.reworkLoops)} Nachbesserungsrunde(n)<span class="cost"> · Planung ${fmtCost(pl.cost)}</span></p>`;
}
const stepName = (k) => ({ research: 'Recherche', visual: 'Visuelle Spezifikation', dramaturgy: 'Dramaturgie', render: 'Bauen & Rendern', framecheck: 'Frame-Check' }[k] || k);

// ---------- pipelines ----------
function renderAll() {
  renderPlan();
  const restore = focusMemo($('#pipelines'), ['.pl-toggle']);
  $('#pipelines').innerHTML = '';
  [...S.order].reverse().forEach((id) => renderPipeline(S.pipelines.get(id)));
  restore();
  renderFilms(); emptyState();
  if (!S.selFilm || !S.pipelines.has(S.selFilm)) { const f = firstFilm(); if (f) selectFilm(f, false); }
  updateTransport();
}
function emptyState() { if (!S.order.length) $('#pipelines').innerHTML = '<div class="empty">Noch keine Pipelines. Beschreibe oben, welche Filme entstehen sollen – pro Film startet eine Pipeline.</div>'; else $('#pipelines .empty')?.remove(); }
const fmtCost = (c) => (c ? `$${c.toFixed(c < 1 ? 3 : 2)}` : '$0');
const fmtDur = (ms) => { if (!ms) return ''; const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`; };
const ctlBtn = (a, label, title, cls = '') => `<button type="button" data-a="${a}"${cls ? ` class="${cls}"` : ''} aria-label="${esc(label)}: ${esc(title)}">${esc(label)}</button>`;

function renderPipeline(p) {
  if (!p) return;
  emptyState();
  let el = document.getElementById('pl-' + p.id);
  if (!el) { el = document.createElement('article'); el.id = 'pl-' + p.id; el.className = 'pl'; $('#pipelines').prepend(el); }
  const restore = focusMemo(el, document.activeElement?.closest?.('.pl-meta') ? ['.pl-meta button', '.pl-toggle'] : ['.pl-toggle']);
  const active = ['running', 'pausing'].includes(p.status);
  const open = S.expanded.has(p.id) || (active && !S.collapsed.has(p.id));
  el.className = `pl ${p.status}`;
  el.setAttribute('aria-labelledby', 'plt-' + p.id);
  const run = p.steps.find((s) => s.status === 'running');
  const failed = p.steps.find((s) => s.status === 'failed');
  const t = p.title;
  const ctrl = active
    ? `${p.status === 'running' ? ctlBtn('pause', 'Pausieren', t) : ctlBtn('resume', 'Fortsetzen', t)}${ctlBtn('stop', 'Stoppen', t, 'danger')}`
    : ['paused', 'stopped', 'failed'].includes(p.status) ? `${ctlBtn('resume', 'Fortsetzen', t)}${ctlBtn('remove', 'Löschen', t, 'ghost')}`
    : p.status === 'queued' ? ctlBtn('pause', 'Pausieren', t) : ctlBtn('remove', 'Löschen', t, 'ghost');
  el.innerHTML = `
    <div class="pl-bar">
      <h3 class="pl-h"><button type="button" class="pl-toggle" data-a="toggle" id="plt-${p.id}" aria-expanded="${open}"${open ? ` aria-controls="plb-${p.id}"` : ''}><span class="chev" aria-hidden="true">▸</span><span class="pl-name">${esc(t)}</span><span class="idx">Film ${p.index}/${p.total}${p.reworkCount ? ` · Nachbesserung ${p.reworkCount}/${p.config.reworkLoops}` : ''}</span></button></h3>
      <div class="pl-meta">
        ${open ? '' : `<span class="mini" aria-hidden="true">${p.steps.map((s) => `<i class="${s.status}" title="${esc(s.name)}"></i>`).join('')}</span>`}
        <span class="state ${p.status}">${STATE_DE[p.status] || esc(p.status)}</span>
        <span class="cost"><span class="sr-only">Kosten </span>${fmtCost(p.cost)}</span>
        ${ctrl}
      </div>
    </div>
    ${open ? `<div class="pl-body" id="plb-${p.id}">
      <div class="steps">${p.steps.map((s) => {
        const c = p.config.steps[s.key];
        const dur = s.status === 'running' ? '' : fmtDur(s.durationMs);
        const sel = S.insp?.id === p.id && S.insp.step === s.key;
        return `<button type="button" class="step ${s.status} ${sel ? 'sel' : ''}" data-step="${s.key}" aria-haspopup="dialog"${sel ? ' aria-current="true"' : ''}>
          <span class="n"><span>${esc(s.name)}</span>${s.attempts > 1 ? `<span><span class="sr-only">Versuch </span>×${s.attempts}</span>` : ''}</span>
          <span class="cfg">${c.enabled ? `${esc(c.model)} · ${esc(c.effort)} · ${esc(c.maxTurns)} Züge` : 'deaktiviert'}</span>
          <span class="st">${STEP_DE[s.status] || esc(s.status)}${dur ? ' · ' + dur : ''}<span class="cost">${s.cost ? ' · ' + fmtCost(s.cost) : ''}</span></span>
        </button>`;
      }).join('')}</div>
      ${run ? `<div class="activity" id="act-${p.id}"><b>${esc(run.name)}:</b> ${esc(S.tails.get(p.id) || run.activity)}</div>` : (failed ? `<div class="activity" style="color:var(--fail)">${esc(stripStack(failed.summary).split('\n')[0])}</div>` : '')}
      ${p.render ? `<div class="renderbar" role="progressbar" aria-label="Render-Fortschritt ${esc(t)}" aria-valuemin="0" aria-valuemax="${p.render.total}" aria-valuenow="${p.render.frame}"><i id="rb-${p.id}" style="width:${(100 * p.render.frame / p.render.total).toFixed(1)}%"></i></div>` : ''}
    </div>` : ''}`;
  restore();
}

$('#pipelines').addEventListener('click', (e) => {
  const el = e.target.closest('.pl'); if (!el) return;
  const id = el.id.slice(3);
  const p = S.pipelines.get(id);
  if (!p) return;
  const stepBtn = e.target.closest('[data-step]');
  if (stepBtn) return openInspector(id, stepBtn.dataset.step);
  // The whole bar toggles for mouse users; keyboard users use the toggle button inside the heading.
  const a = e.target.closest('[data-a]')?.dataset.a || (e.target.closest('.pl-bar') && !e.target.closest('button') ? 'toggle' : null);
  if (a === 'toggle') {
    const active = ['running', 'pausing'].includes(p.status);
    const open = S.expanded.has(id) || (active && !S.collapsed.has(id));
    if (open) { S.expanded.delete(id); S.collapsed.add(id); } else { S.expanded.add(id); S.collapsed.delete(id); }
    if (p.film || p.render) selectFilm(id);
    return renderPipeline(p);
  }
  if (a === 'remove' && !confirm(`„${p.title}“ mit allen Dateien löschen? Das lässt sich nicht rückgängig machen.`)) return;
  if (a) cmd(a, { id });
});

// ---------- live render frames ----------
function onRenderFrame(m) {
  const p = S.pipelines.get(m.id);
  if (p) p.render = { frame: m.frame, total: m.total };
  S.live.set(m.id, m);
  const bar = document.getElementById('rb-' + m.id);
  if (bar) { bar.style.width = (100 * m.frame / m.total).toFixed(1) + '%'; bar.parentElement.setAttribute('aria-valuenow', m.frame); bar.parentElement.setAttribute('aria-valuemax', m.total); }
  else if (p) renderPipeline(p);
  if (!S.selFilm || S.selFilm === m.id || !S.pipelines.get(S.selFilm)?.film) { if (S.selFilm !== m.id) selectFilm(m.id, false); showLive(m); }
}
function showLive(m) {
  const img = $('#live');
  img.hidden = false; $('#video').hidden = true; $('#gateEmpty').hidden = true;
  if (!$('#video').paused) $('#video').pause();
  img.src = 'data:image/jpeg;base64,' + m.jpeg;
  $('#liveBadge').hidden = false;
  $('#liveBadge').textContent = `Live vom Renderer · Frame ${m.frame}/${m.total}`;
  $('#nowTitle').textContent = S.pipelines.get(m.id)?.title || '';
  $('#filmDesc').innerHTML = '';
  updateTransport();
}

// ---------- player ----------
const video = $('#video');
function filmIds() { return S.order.filter((id) => S.pipelines.get(id)?.film); }
function firstFilm() { return filmIds()[0]; }
function renderFilms() {
  const ids = filmIds();
  const restore = focusMemo($('#films'), ['button']);
  $('#films').innerHTML = ids.length ? ids.map((id) => {
    const p = S.pipelines.get(id);
    const sel = S.selFilm === id;
    return `<li class="${sel ? 'sel' : ''}"><button type="button" data-id="${esc(id)}"${sel ? ' aria-current="true"' : ''}><img src="${esc(p.film.thumb)}" alt=""><span><span class="t">${esc(p.title)}</span><br><span class="m">${esc(p.film.duration)} s · ${esc(p.film.width)}×${esc(p.film.height)}${p.status !== 'done' ? ' · ' + (STATE_DE[p.status] || '') : ''}</span></span></button></li>`;
  }).join('') : '<li class="empty">Hier erscheinen deine fertigen Filme. Zum Abspielen auswählen.</li>';
  restore();
  updateTransport();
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
  if (!p?.film) { video.hidden = true; $('#gateEmpty').hidden = false; $('#filmDesc').innerHTML = ''; updateTransport(); return; }
  $('#gateEmpty').hidden = true; video.hidden = false;
  if (!video.src.endsWith(p.film.url)) video.src = p.film.url;
  // The films have no sound track; offer the written dramaturgy as text alternative.
  video.setAttribute('aria-label', `Film „${p.title}“, ${p.film.duration} Sekunden, ohne Ton`);
  const hasText = p.steps?.some((s) => s.key === 'dramaturgy' && s.status === 'done');
  $('#filmDesc').innerHTML = hasText ? `<a href="/films/${encodeURIComponent(id)}/dramaturgy.md" target="_blank" rel="noopener">Textfassung<span class="sr-only"> zum Film „${esc(p.title)}“</span>${NEW_TAB}</a>` : '';
  updateTransport();
  if (autoplay) video.play().catch(() => {});
}
function updateTransport() {
  const noFilm = video.hidden;
  const none = !filmIds().length;
  for (const [sel, off] of [['#play', noFilm], ['#stop', noFilm], ['#seek', noFilm], ['#prev', none], ['#next', none]]) {
    if (off) $(sel).setAttribute('aria-disabled', 'true'); else $(sel).removeAttribute('aria-disabled');
  }
}
const noFilmHint = () => toast(S.live.size && !$('#live').hidden ? 'Gerade läuft die Live-Vorschau des Renderers. Abspielen geht, sobald der Film fertig ist.' : 'Noch kein fertiger Film ausgewählt. Wähle einen Film in der Liste „Fertige Filme“.');
function step(dir) { const ids = filmIds(); if (!ids.length) return noFilmHint(); const i = ids.indexOf(S.selFilm); selectFilm(ids[(i + dir + ids.length) % ids.length], true); }
$('#prev').onclick = () => step(-1);
$('#next').onclick = () => step(1);
$('#play').onclick = () => { if (video.hidden) return noFilmHint(); video.paused ? video.play().catch(() => {}) : video.pause(); };
$('#stop').onclick = () => { if (video.hidden) return noFilmHint(); video.pause(); video.currentTime = 0; };
video.onplay = video.onpause = () => {
  $('#playIcon').innerHTML = video.paused ? '<path d="M7 4v16l13-8z"/>' : '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>';
  $('#play').setAttribute('aria-label', video.paused ? 'Abspielen' : 'Pause');
};
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
video.ontimeupdate = () => {
  const t = video.currentTime, fps = S.pipelines.get(S.selFilm)?.film?.fps || 30;
  $('#tc').textContent = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}:${String(Math.floor((t % 1) * fps)).padStart(2, '0')}`;
  if (video.duration) {
    if (document.activeElement !== $('#seek')) $('#seek').value = (1000 * t / video.duration) | 0;
    $('#seek').setAttribute('aria-valuetext', `${mmss(t)} von ${mmss(video.duration)}`);
  }
};
$('#seek').oninput = (e) => { if (!video.hidden && video.duration) video.currentTime = video.duration * e.target.value / 1000; };

// ---------- planning ----------
async function go() {
  const ta = $('#prompt'), box = $('#promptError');
  const text = ta.value.trim();
  if (!text) return fieldError(ta, box, 'Bitte beschreibe zuerst, welche Filme entstehen sollen – zum Beispiel Thema, Anzahl und Länge.');
  if (text.length > LIMIT.plan) return fieldError(ta, box, `Der Text ist zu lang: ${text.length} Zeichen, erlaubt sind höchstens ${LIMIT.plan}. Bitte kürze ihn.`);
  clearFieldError(ta, box);
  if (S.mode === 'plugin') {
    const command = `/kurzfilm-studio:kurzfilm ${text}`;
    try { await navigator.clipboard.writeText(command); toast('Kopiert – jetzt in Claude Code einfügen.'); }
    catch { prompt('In Claude Code einfügen:', command); }
    return;
  }
  if ($('#go').getAttribute('aria-disabled') === 'true') return toast('Der Planer arbeitet noch an der letzten Anfrage. Bitte warte, bis der Plan fertig ist.');
  setGoBusy(true);
  const r = await cmd('plan', { text });
  if (!r.ok) setGoBusy(false);
}
$('#go').onclick = go;
$('#prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); } });
$('#prompt').addEventListener('input', () => { if ($('#prompt').hasAttribute('aria-invalid')) clearFieldError($('#prompt'), $('#promptError')); });
$('#par').onchange = (e) => {
  const v = +e.target.value;
  if (!Number.isInteger(v) || v < 1 || v > 8) { toast('Bitte eine ganze Zahl von 1 bis 8 eingeben: so viele Pipelines laufen höchstens gleichzeitig.', { error: true }); return; }
  cmd('maxParallel', { value: v });
};
$('#stopAll').onclick = () => {
  const n = [...S.pipelines.values()].filter((p) => ['running', 'pausing', 'queued', 'paused'].includes(p.status)).length;
  if (!n) return toast('Es gibt gerade keine Pipeline, die sich stoppen ließe.');
  if (!confirm(`${n} ${n === 1 ? 'Pipeline' : 'Pipelines'} stoppen? Du kannst sie danach einzeln fortsetzen.`)) return;
  cmd('stopAll');
};

// ---------- inspector (modal dialog: background is inert while open) ----------
function openInspector(id, step) {
  S.insp = { id, step, liveEl: null };
  $('#inspector').hidden = false;
  $('#app').inert = true;
  S.order.forEach((x) => renderPipeline(S.pipelines.get(x)));
  renderInspHead();
  clearFieldError($('#sayText'), $('#sayError'));
  $('#log').innerHTML = '<div class="ev status">lade Verlauf …</div>';
  loadLog();
  $('#inspTitle').focus();
}
function closeInspector() {
  if (!S.insp) return;
  const { id, step } = S.insp;
  S.insp = null;
  $('#inspector').hidden = true;
  $('#app').inert = false;
  const p = S.pipelines.get(id);
  if (p) renderPipeline(p);
  const el = document.getElementById('pl-' + id);
  (el?.querySelector(`[data-step="${CSS.escape(step)}"]`) || el?.querySelector('.pl-toggle') || $('#pipesHead')).focus();
}
async function loadLog() {
  const { id, step } = S.insp;
  const r = await cmd('getLog', { id, step });
  if (!r.ok || S.insp?.id !== id || S.insp.step !== step) return;
  $('#log').innerHTML = ''; S.insp.liveEl = null;
  (r.events || []).forEach(addEv);
  scrollLog(true);
}
$('#inspClose').onclick = closeInspector;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.insp) { e.preventDefault(); closeInspector(); } });
// A click outside the panel lands on the inert background: treat it as "close".
document.addEventListener('pointerdown', (e) => { if (S.insp && !e.target.closest?.('#inspector, #toast')) closeInspector(); });

function renderInspHead() {
  const p = S.pipelines.get(S.insp.id); if (!p) return;
  const s = p.steps.find((x) => x.key === S.insp.step); if (!s) return;
  const c = p.config.steps[s.key];
  const running = s.status === 'running';
  const pActive = ['running', 'pausing'].includes(p.status);
  $('#inspFilm').textContent = `${p.title} · Film ${p.index}/${p.total}`;
  $('#inspTitle').textContent = s.name;
  const stCls = { running: 'running', done: 'done', failed: 'failed' }[s.status] || 'stopped';
  $('#inspStatus').innerHTML = `<span class="state ${stCls}">${STEP_DE[s.status] || esc(s.status)}</span>${s.attempts ? ` · Versuch ${s.attempts}` : ''}${s.cost ? `<span class="cost"> · ${fmtCost(s.cost)}</span>` : ''}${s.tokens ? ` · ${(s.tokens.output / 1000).toFixed(1)}k Tokens erzeugt` : ''}${s.summary && !running ? `<br>${esc(stripStack(s.summary))}` : ''}`;
  const sel = (name, opts, v) => `<select data-k="${name}">${opts.map((o) => `<option ${o == v ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
  if (!document.activeElement?.closest('#inspConfig')) {
    $('#inspConfig').innerHTML = `
      <label>Modell ${sel('model', ['haiku', 'sonnet', 'opus', 'fable'], c.model)}</label>
      <label>Effort ${sel('effort', ['low', 'medium', 'high', 'xhigh', 'max'], c.effort)}</label>
      <label>Züge <input type="number" data-k="maxTurns" min="3" max="80" value="${esc(c.maxTurns)}"></label>
      ${s.key === 'research' ? `<label><input type="checkbox" data-k="webSearch" ${c.webSearch ? 'checked' : ''}> Websuche</label>` : ''}
      ${s.key === 'framecheck' ? `<label>Nachbesserungen <input type="number" data-k="reworkLoops" min="0" max="3" value="${esc(p.config.reworkLoops)}"></label>` : ''}`;
  }
  const restore = focusMemo($('#inspActions'), ['button', '#inspTitle']);
  $('#inspActions').innerHTML = `
    ${running ? '<button type="button" data-x="stop" class="danger">Agent stoppen</button>' : ''}
    ${!pActive ? `<button type="button" data-x="retry">${s.attempts ? 'Ab hier neu starten' : 'Ab hier starten'}</button>` : ''}
    ${!running && s.key !== 'render' ? `<button type="button" data-x="skip" class="ghost">${c.enabled ? 'Schritt deaktivieren' : 'Schritt aktivieren'}</button>` : ''}
    ${running ? `<span style="color:var(--muted)">${S.mode === 'plugin' ? 'Stoppen greift beim nächsten Tool-Aufruf des Agenten. Modell und Effort gelten ab dem nächsten Start dieses Schritts.' : 'Ein geändertes Modell gilt sofort, Effort und Züge ab dem nächsten Lauf.'}</span>` : ''}`;
  restore();
  const files = FILES[s.key] || [];
  $('#inspFiles').innerHTML = files.length ? `<span style="color:var(--muted)">Dateien:</span> ${files.map((f) => `<a href="/films/${encodeURIComponent(p.id)}/${f}" target="_blank" rel="noopener">${f}${NEW_TAB}</a>`).join(' ')}` : '';
  $('#say').classList.toggle('off', !running);
  $('#sayText').readOnly = !running;
  if (running) $('#sayText').removeAttribute('aria-disabled'); else $('#sayText').setAttribute('aria-disabled', 'true');
  $('#sayText').placeholder = !running ? 'Anweisungen gehen nur an einen laufenden Agenten.'
    : S.mode === 'plugin' ? 'Anweisung – erreicht den Agenten nach seinem nächsten Tool-Aufruf …' : 'Anweisung an diesen Agenten …';
}
$('#inspConfig').addEventListener('change', (e) => {
  const k = e.target.dataset.k; if (!k) return;
  const v = e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'number' ? +e.target.value : e.target.value;
  if (e.target.type === 'number' && (!Number.isInteger(v) || v < +e.target.min || v > +e.target.max)) {
    toast(`Bitte eine ganze Zahl von ${e.target.min} bis ${e.target.max} eingeben.`, { error: true });
    return;
  }
  if (k === 'reworkLoops') cmd('pipelineConfig', { id: S.insp.id, patch: { reworkLoops: v } });
  else cmd('stepConfig', { id: S.insp.id, step: S.insp.step, patch: { [k]: v } });
});
$('#inspActions').addEventListener('click', (e) => {
  const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
  const s = S.pipelines.get(S.insp.id)?.steps.find((y) => y.key === S.insp.step);
  if (x === 'retry' && s?.attempts && !confirm('Ab hier neu starten? Dieser Schritt und alle folgenden laufen neu, ihre bisherigen Ergebnisse werden ersetzt.')) return;
  cmd(x, { id: S.insp.id, step: S.insp.step });
});
$('#say').onsubmit = (e) => {
  e.preventDefault();
  const inp = $('#sayText'), box = $('#sayError');
  const t = inp.value.trim();
  if (inp.readOnly) return fieldError(inp, box, 'Dieser Agent läuft gerade nicht. Anweisungen kannst du nur an einen laufenden Agenten schicken.');
  if (!t) return fieldError(inp, box, 'Bitte gib zuerst eine Anweisung ein.');
  if (t.length > LIMIT.send) return fieldError(inp, box, `Die Anweisung ist zu lang: ${t.length} Zeichen, erlaubt sind höchstens ${LIMIT.send}. Bitte kürze sie.`);
  clearFieldError(inp, box);
  cmd('send', { id: S.insp.id, step: S.insp.step, text: t });
  inp.value = '';
};
$('#sayText').addEventListener('input', () => { if ($('#sayText').hasAttribute('aria-invalid')) clearFieldError($('#sayText'), $('#sayError')); });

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
    if (ev.kind === 'result') announce(`${stepName(step)}: ${RESULT_DE[ev.status] || ev.status}`);
    if (ev.kind === 'tokens' || ev.kind === 'cost' || ev.kind === 'result') renderInspHead();
  }
}
function scrollLog(force) { const l = $('#log'); if (force || l.scrollHeight - l.scrollTop - l.clientHeight < 160) l.scrollTop = l.scrollHeight; }
let evSeq = 0;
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
    if (tool) {
      const r = document.createElement('span');
      r.className = `res ${ev.error ? 'err' : ''}`;
      r.tabIndex = 0; // scrollable box: reachable by keyboard
      r.textContent = (ev.error ? 'Fehler: ' : '') + (ev.text || '(leer)');
      tool.append(r);
    }
    return;
  }
  const el = document.createElement('div');
  el.className = `ev ${ev.kind} ${ev.status || ''}`;
  if (ev.kind === 'tool') {
    el.dataset.tool = ev.id;
    if (ev.input) {
      // tool input as disclosure instead of a hover-only tooltip
      const d = document.createElement('details');
      const sum = document.createElement('summary');
      sum.textContent = ev.label;
      const inp = document.createElement('span');
      inp.className = 'in'; inp.tabIndex = 0;
      inp.textContent = typeof ev.input === 'string' ? ev.input : JSON.stringify(ev.input, null, 2);
      d.append(sum, inp);
      el.append(d);
    } else el.textContent = '▸ ' + ev.label;
  }
  else if (ev.kind === 'result') {
    const issues = (ev.issues || []).map(stripStack).filter(Boolean);
    el.textContent = `${RESULT_DE[ev.status] || ev.status}: ${stripStack(ev.text)}${issues.length ? '\n• ' + issues.join('\n• ') : ''}`;
  }
  else if (ev.kind === 'user') el.textContent = 'Du: ' + ev.text;
  else if (ev.kind === 'prompt') {
    const txt = document.createElement('div');
    txt.className = 'ptext'; txt.id = 'ptext-' + (++evSeq); txt.textContent = ev.text;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ghost more';
    b.setAttribute('aria-controls', txt.id);
    const sync = () => { const o = el.classList.contains('open'); b.setAttribute('aria-expanded', String(o)); b.textContent = o ? 'Auftrag einklappen' : 'Ganzen Auftrag anzeigen'; };
    const toggle = () => { el.classList.toggle('open'); sync(); };
    b.onclick = toggle; txt.onclick = toggle;
    sync();
    el.append(txt, b);
  }
  else el.textContent = ev.text;
  log.append(el);
}

connect();
