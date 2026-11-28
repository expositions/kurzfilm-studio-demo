// The planner agent reads the free-text request and configures the pipelines.
import { runAgent, EFFORTS } from './agent.mjs';
import { STEP_DEFS } from './steps.mjs';

const stepSchema = {
  type: 'object',
  properties: {
    enabled: { type: 'boolean' },
    model: { type: 'string', enum: ['haiku', 'sonnet', 'opus', 'fable'] },
    effort: { type: 'string', enum: EFFORTS },
    maxTurns: { type: 'integer' },
    webSearch: { type: 'boolean' },
  },
  required: ['enabled', 'model', 'effort', 'maxTurns', 'webSearch'],
  additionalProperties: false,
};

export const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    films: {
      type: 'array',
      items: {
        type: 'object',
        properties: { title: { type: 'string' }, brief: { type: 'string' } },
        required: ['title', 'brief'],
        additionalProperties: false,
      },
    },
    durationSec: { type: 'integer' },
    fps: { type: 'integer', enum: [24, 25, 30] },
    aspect: { type: 'string', enum: ['16:9', '9:16', '1:1'] },
    language: { type: 'string' },
    style: { type: 'string' },
    maxParallel: { type: 'integer' },
    reworkLoops: { type: 'integer' },
    steps: {
      type: 'object',
      properties: Object.fromEntries(STEP_DEFS.map((s) => [s.key, stepSchema])),
      required: STEP_DEFS.map((s) => s.key),
      additionalProperties: false,
    },
  },
  required: ['summary', 'films', 'durationSec', 'fps', 'aspect', 'language', 'style', 'maxParallel', 'reworkLoops', 'steps'],
  additionalProperties: false,
};

const SYSTEM = `Du bist der Produktionsplaner eines Studios für kurze animierte Erklärfilme (Motion Graphics, per Code gerendert).
Du liest die Freitext-Anfrage des Regisseurs und konfigurierst daraus die Produktionspipelines. Jede Pipeline erzeugt genau einen Film und hat fünf Schritte, die je ein Subagent erledigt:
research (Wissen & Fakten), visual (visuelle Spezifikation), dramaturgy (Mini-Dramaturgie & Storyboard), render (Bauen & Rendern, Code-lastig), framecheck (Frame-für-Frame-Prüfung, kann Nachbesserung auslösen).

Regeln:
- films: so viele Einträge wie gewünschte Filme (Standard 1, maximal 8). Bei mehreren Filmen zum selben Thema gib jedem einen klar unterschiedlichen Blickwinkel. title kurz und konkret; brief 2–4 Sätze mit Zielgruppe, Kernbotschaft und Besonderheiten aus der Anfrage.
- durationSec: Standard 15, erlaubt 5–90. fps Standard 30. aspect Standard 16:9 (Hochformat/Reel/Story ⇒ 9:16, quadratisch/Instagram ⇒ 1:1). language: Sprache der Texte im Film (Standard: Sprache der Anfrage).
- style: Stilwünsche aus der Anfrage, sonst leer.
- maxParallel: Standard = Anzahl Filme, höchstens 4, außer explizit anders gewünscht.
- reworkLoops (Nachbesserungsrunden nach dem Frame-Check): Standard 1; „schnell/billig/Entwurf“ ⇒ 0; „gründlich/perfekt/beste Qualität“ ⇒ 2–3.
- Modelle: haiku (schnell, günstig), sonnet (ausgewogen), opus (stark, v. a. für Code/Render), fable (das stärkste und teuerste – nur wenn ausdrücklich gewünscht oder „maximale Qualität“).
- Effort: low | medium | high | xhigh | max.
- Standard ohne Angaben: research sonnet/medium/25 Züge mit webSearch=true; visual sonnet/medium/12; dramaturgy sonnet/medium/12; render opus/high/40; framecheck sonnet/medium/20. webSearch nur bei research relevant, sonst false.
- Aufwand-Signale: „schnell/billig/Test/Entwurf“ ⇒ haiku bzw. sonnet bei render, Effort low, weniger Züge (research 10, visual/dramaturgy 6, render 25, framecheck 8), webSearch false. „gründlich/hochwertig“ ⇒ opus für render und framecheck, Effort high/xhigh, mehr Züge.
- Explizite Angaben des Regisseurs zu Modell, Effort, Zügen, Websuche oder einzelnen Schritten haben immer Vorrang (z. B. „Recherche mit Haiku“, „Frame-Check aus“ ⇒ framecheck.enabled=false). render ist immer enabled.
- maxTurns zwischen 3 und 80.
- summary: 1–3 Sätze auf Deutsch, wie du die Anfrage verstanden und konfiguriert hast (nenne bewusste Abweichungen vom Standard).`;

export function runPlanner(text, emit) {
  return runAgent({
    prompt: `Anfrage des Regisseurs:\n"""\n${text}\n"""\n\nErstelle die Konfiguration.`,
    systemPrompt: SYSTEM,
    model: 'sonnet',
    effort: 'low',
    maxTurns: 3,
    cwd: process.cwd(),
    tools: [],
    emit,
    schema: PLAN_SCHEMA,
  });
}

const clamp = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);

const ASPECTS = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1080, 1080] };
export function normalizePlan(plan) {
  const [w, h] = Object.hasOwn(ASPECTS, plan.aspect) ? ASPECTS[plan.aspect] : ASPECTS['16:9'];
  const steps = {};
  for (const def of STEP_DEFS) {
    const s = plan.steps?.[def.key] || {};
    steps[def.key] = {
      enabled: def.key === 'render' ? true : s.enabled !== false,
      model: ['haiku', 'sonnet', 'opus', 'fable'].includes(s.model) ? s.model : def.defaults.model,
      effort: EFFORTS.includes(s.effort) ? s.effort : def.defaults.effort,
      maxTurns: clamp(s.maxTurns, 3, 80, def.defaults.maxTurns),
      webSearch: def.key === 'research' ? !!s.webSearch : false,
    };
  }
  const films = (Array.isArray(plan.films) ? plan.films : []).slice(0, 8)
    .map((f) => ({ title: String(f?.title || 'Unbenannter Film').slice(0, 200), brief: String(f?.brief || '').slice(0, 4000) }));
  return {
    summary: plan.summary || '',
    films: films.length ? films : [{ title: 'Unbenannter Film', brief: '' }],
    config: {
      durationSec: clamp(plan.durationSec, 5, 90, 15),
      fps: [24, 25, 30].includes(plan.fps) ? plan.fps : 30,
      aspect: ['16:9', '9:16', '1:1'].includes(plan.aspect) ? plan.aspect : '16:9',
      width: w,
      height: h,
      language: String(plan.language || 'Deutsch').slice(0, 60),
      style: String(plan.style || '').slice(0, 1000),
      reworkLoops: clamp(plan.reworkLoops, 0, 3, 1),
      steps,
    },
    maxParallel: clamp(plan.maxParallel, 1, 8, Math.min(4, films.length || 1)),
  };
}
