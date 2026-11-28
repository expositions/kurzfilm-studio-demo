// The five pipeline steps and what each subagent is told. Shared by app and plugin.
import { DEFAULT_ALLOWED_HOSTS } from './cdp.mjs';

export const STEP_DEFS = [
  { key: 'research', name: 'Recherche', defaults: { model: 'sonnet', effort: 'medium', maxTurns: 25 } },
  { key: 'visual', name: 'Visuelle Spezifikation', defaults: { model: 'sonnet', effort: 'medium', maxTurns: 12 } },
  { key: 'dramaturgy', name: 'Dramaturgie', defaults: { model: 'sonnet', effort: 'medium', maxTurns: 12 } },
  { key: 'render', name: 'Bauen & Rendern', defaults: { model: 'opus', effort: 'high', maxTurns: 40 } },
  { key: 'framecheck', name: 'Frame-Check', defaults: { model: 'sonnet', effort: 'medium', maxTurns: 20 } },
];

const FILM_CONTRACT = `
Technischer Vertrag für film.html (wird Frame für Frame von Headless Chrome gerendert und zu MP4 kodiert):
- Eine einzige HTML-Datei mit HTML/CSS/JS. Module per CDN sind erlaubt, immer mit fester Versionsnummer (z. B. <script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"> oder ES-Module von esm.sh/jsdelivr, auch three.js, d3, Google Fonts). Beim Rendern sind nur diese Hosts erreichbar, alles andere wird blockiert: ${DEFAULT_ALLOWED_HOSTS.join(', ')}. Keine Bilder von fremden Quellen.
- Mit GSAP: Timeline pausiert anlegen ({paused:true}) und in renderFrame per tl.seek(t) setzen – so bleibt es deterministisch.
- Setze global: window.FILM = { duration: <Sekunden>, fps: <24|25|30>, width: <px>, height: <px> };
- Definiere window.renderFrame = function (t) { ... } — zeichnet den exakten Zustand zum Zeitpunkt t (Sekunden). Darf ein Promise zurückgeben.
- renderFrame MUSS deterministisch und zustandslos sein: gleiches t ⇒ gleiches Bild, auch bei Sprüngen und Rückwärts-Aufrufen. Kein requestAnimationFrame, keine CSS-Animationen/Transitions, kein setTimeout, kein Date.now, kein unseeded Math.random, keine laufende Library-Animation (alles über t steuern) (nutze eine geseedete PRNG-Funktion).
- body { margin:0; overflow:hidden } und die Bühne füllt exakt width×height. Am besten ein <canvas> oder absolut positionierte DOM/SVG-Elemente, die renderFrame setzt.
- Easing-Funktionen selbst implementieren (easeInOutCubic usw.), Szenen über Zeitfenster steuern, saubere Überblendungen.
- Text muss vollständig im Bild bleiben und gut lesbar sein (Kontrast, Größe, Zeilenlänge).`;

const COMMON_BASE = `Du bist ein spezialisierter Subagent in einer Produktionspipeline für kurze animierte Erklärfilme.
Arbeite zielstrebig, ohne Rückfragen – niemand antwortet dir außer gelegentlich der Regisseur über eingeschobene Nachrichten; solche Anweisungen haben Vorrang.`;
const STATUS_RULES = `status "done" (Schritt erledigt), "failed" (nicht lösbar, mit Gründen in issues) oder – nur beim Frame-Check – "rework" (Film muss nachgebessert werden, konkrete Mängel in issues). summary: 1–3 Sätze, was du gemacht hast.`;

function common(o) {
  if (o.mode !== 'plugin') {
    return `${COMMON_BASE}\nDu arbeitest ausschließlich im aktuellen Arbeitsordner.\nWenn du fertig bist, gib deine Statusmeldung im strukturierten Format zurück: ${STATUS_RULES}`;
  }
  return `${COMMON_BASE}
Dein Film-Ordner ist: ${o.dir}
Alle unten genannten Dateien liegen in diesem Ordner – lies und schreibe nur dort (immer mit absolutem Pfad).
Deine task_id ist: ${o.taskId}
Rufe als ERSTES das Tool step_begin mit dieser task_id auf. Rufe als LETZTES step_done mit task_id, ${STATUS_RULES}
Wenn ein Tool-Aufruf mit dem Hinweis „gestoppt“ abgelehnt wird, rufe sofort step_done mit status "failed" und summary "gestoppt" auf und beende dich.`;
}

function brief(p) {
  const c = p.config;
  return `Film: „${p.title}“
Briefing: ${p.brief}
Format: ${c.width}×${c.height} px, ${c.fps} fps, Ziel-Länge ${c.durationSec} s, Sprache der Texte im Film: ${c.language}.
${c.style ? `Stilwünsche: ${c.style}` : ''}`.trim();
}

export function stepPrompt(key, p, o = {}) {
  const { issues = [], attempt = 1, mode = 'app', taskId = '' } = o;
  const COMMON = common(o);
  const tid = mode === 'plugin' ? ` mit task_id "${taskId}"` : '';
  const b = brief(p);
  switch (key) {
    case 'research':
      return {
        system: `${COMMON}\nDeine Rolle: Rechercheur:in. Sammle alles Wissen und alle Fakten, die für diesen Kurzfilm wichtig sind.`,
        prompt: `${b}

Aufgabe: Recherchiere das Thema gründlich${p.config.steps.research.webSearch ? ' (nutze WebSearch/WebFetch für aktuelle, belegbare Fakten)' : ' (aus deinem Wissen, ohne Websuche)'}.
Schreibe research.md mit: Kernaussage in einem Satz, 6–12 zentrale Fakten (mit Zahlen, wo sinnvoll, und Quelle), Begriffe/Erklärungen, typische Missverständnisse, visuelle Metaphern, die sich für Animation eignen, und was man in ${p.config.durationSec} Sekunden realistisch erzählen kann.`,
        tools: p.config.steps.research.webSearch ? ['Read', 'Write', 'Edit', 'WebSearch', 'WebFetch'] : ['Read', 'Write', 'Edit'],
      };
    case 'visual':
      return {
        system: `${COMMON}\nDeine Rolle: Art Director:in für Motion Graphics.`,
        prompt: `${b}

Lies research.md. Schreibe visual-spec.md: die visuelle Spezifikation des Films.
Enthalten sein müssen: Gesamtidee/Look in 2 Sätzen; Farbpalette mit 4–7 Hex-Werten und Rollen; Typografie (Systemschriften oder Google Fonts per CDN) mit Größen in px für ${p.config.width}×${p.config.height}; Bildsprache und Formen (alles muss mit Canvas/SVG/DOM zeichenbar sein – keine Fotos; Umsetzung in HTML/CSS/JS, CDN-Libraries wie GSAP erlaubt); Bewegungssprache (Easing, Tempo, Übergänge); Layoutraster und sichere Ränder; No-Gos.`,
        tools: ['Read', 'Write', 'Edit'],
      };
    case 'dramaturgy':
      return {
        system: `${COMMON}\nDeine Rolle: Autor:in und Dramaturg:in für Kurzfilme.`,
        prompt: `${b}

Lies research.md und visual-spec.md. Lege eine Mini-Dramaturgie fest (Hook → Aufbau → Wendepunkt/Aha → Auflösung).
Schreibe dramaturgy.md (Bogen, Kernbotschaft, Tonalität) und storyboard.json mit genau diesem Aufbau:
{ "duration": <Sekunden, ≈${p.config.durationSec}>, "scenes": [ { "id": 1, "start": 0, "end": 4.5, "purpose": "...", "onScreenText": "...", "visuals": "...", "motion": "...", "transitionOut": "..." } ] }
Szenen lückenlos, On-Screen-Texte kurz (max. ~8 Wörter pro Zeile), jede Szene lang genug zum Lesen.`,
        tools: ['Read', 'Write', 'Edit'],
      };
    case 'render':
      return {
        system: `${COMMON}\nDeine Rolle: Motion-Designer:in und Creative Coder:in.\n${FILM_CONTRACT}`,
        prompt: `${b}

Lies research.md, visual-spec.md, dramaturgy.md und storyboard.json. Baue daraus film.html gemäß Vertrag und setze FILM.duration/fps/width/height auf ${p.config.durationSec} s bzw. die Storyboard-Länge, ${p.config.fps} fps, ${p.config.width}×${p.config.height}.
Rufe dann das Tool render_film${tid} auf. Es prüft die Datei, rendert alle Frames und liefert Fehler oder Kontrollbilder zurück. Behebe Fehler und rendere erneut, bis es sauber durchläuft und die Kontrollbilder gut aussehen.
${attempt > 1 ? `\nDies ist Nachbesserungsrunde ${attempt}. Der Frame-Check hat folgende Mängel gefunden, die du beheben musst:\n${issues.map((i) => `- ${i}`).join('\n')}\nLies auch framecheck.md, falls vorhanden. Ändere film.html gezielt und rendere neu.` : ''}`,
        tools: ['Read', 'Write', 'Edit', 'Glob'],
      };
    case 'framecheck':
      return {
        system: `${COMMON}\nDeine Rolle: strenge Qualitätskontrolle für Animationen.`,
        prompt: `${b}

Prüfe den fertigen film.mp4 Frame für Frame. Rufe analyze_film${tid} auf (automatische Analyse + Kontaktabzüge) und schau dir verdächtige Stellen mit inspect_frames${tid} in voller Auflösung an.
Prüfe: Text abgeschnitten/überlappend/zu kurz lesbar? Elemente außerhalb des Bildes? Ruckler, Sprünge, harte Schnitte wo Übergänge sein sollten? Leere oder schwarze Frames? Entspricht der Film storyboard.json und visual-spec.md? Stimmen die Fakten mit research.md überein?
Schreibe framecheck.md mit Befund (Zeitstempel!). Gib status "done", wenn der Film sauber ist, sonst "rework" mit konkreten, umsetzbaren Mängeln in issues (Zeitstempel + was zu ändern ist). Kleinigkeiten, die niemand bemerkt, sind kein Grund für "rework".`,
        tools: ['Read', 'Write', 'Edit'],
      };
  }
}

