# Kurzfilm-Studio

*Short animated explainer films, produced by a pipeline of AI subagents – with a live control room. (German UI)*

Du beschreibst in einem Satz, welche kleinen Filme du willst – zum Beispiel „Drei 20-Sekunden-Filme über Photosynthese für Schulkinder, einer im Hochformat, Rendern mit Opus“. Ein Planer wertet das aus und startet pro Film eine Pipeline aus fünf Subagenten:

1. **Recherche** – Wissen und Fakten zum Thema
2. **Visuelle Spezifikation** – Palette, Typografie, Formen, Bewegung
3. **Dramaturgie** – Mini-Dramaturgie und Storyboard
4. **Bauen & Rendern** – der Film als HTML/CSS/JS (CDN-Module wie GSAP erlaubt), Frame für Frame zu MP4 gerendert
5. **Frame-Check** – prüft den Film Bild für Bild und schickt ihn bei Mängeln zur Nachbesserung zurück

Die Live-Oberfläche zeigt jeden Schritt, jeden Tool-Aufruf der Agenten und beim Rendern die Frames in Echtzeit. Du kannst Pipelines pausieren und stoppen, Agenten Anweisungen schicken, Modell, Effort und Umfang pro Schritt ändern und Schritte neu starten. Fertige Filme spielst du direkt im Player ab.

Es gibt zwei Varianten. Beide nutzen dieselbe Oberfläche und denselben Renderer.

| | Claude-Code-Plugin | Eigenständige App |
|---|---|---|
| KI läuft über | deine Claude-Code-Sitzung (Claude-Abo oder API-Schlüssel) | Claude Agent SDK mit **API-Schlüssel** |
| Start | `/kurzfilm-studio:kurzfilm …` in Claude Code | `npm start`, Eingabe in der Oberfläche |
| Live-Ansicht | pro Tool-Aufruf | Token für Token |
| Eingriffe in laufende Agenten | greifen beim nächsten Tool-Aufruf | sofort |

## Schnellstart fürs Seminar

Du brauchst nur Claude Code. Füge diese Anweisung in Claude Code ein – es prüft und installiert alles Nötige:

```text
Richte mir bitte das Kurzfilm-Studio ein (https://github.com/expositions/kurzfilm-studio-demo):
1. Prüfe, ob Node.js 22 oder neuer, ffmpeg und Google Chrome (oder Chromium/Edge) installiert sind. Fehlt etwas, sag mir was und installiere es nach meinem OK (macOS: Homebrew, Windows: winget, Linux: Paketmanager).
2. Installiere das Plugin mit: claude plugin install kurzfilm-studio --marketplace expositions/kurzfilm-studio-demo
   Klappt das bei meiner Version nicht, nimm: claude plugin marketplace add expositions/kurzfilm-studio-demo und danach claude plugin install kurzfilm-studio@kurzfilm-studio. Prüfe mit claude plugin list, dass es aktiviert ist.
3. Erlaube die Studio-Werkzeuge dauerhaft: Ergänze in meinen Claude-Code-Benutzereinstellungen (~/.claude/settings.json) unter permissions.allow den Eintrag "mcp__plugin_kurzfilm-studio_studio__*", ohne andere Einstellungen zu verändern.
4. Lege in meinem Benutzerordner den Ordner kurzfilme-seminar an.
5. Sag mir zum Schluss kurz, wie ich Claude Code in diesem Ordner neu starte und mit welchem Befehl ich den ersten Film erzeuge.
```

Danach Claude Code im Ordner `kurzfilme-seminar` neu starten, mit **Shift+Tab** auf „Edits akzeptieren“ schalten und zum Beispiel eingeben:

```
/kurzfilm-studio:kurzfilm Ein 15-Sekunden-Film über Vulkane für Schulkinder. Schneller Test.
```

Die Live-Oberfläche öffnet sich im Browser. „Schneller Test“ hält die Kosten klein; ohne diesen Zusatz arbeiten die Agenten gründlicher (und teurer).

## Voraussetzungen

- Node.js ≥ 22
- [ffmpeg](https://ffmpeg.org/) (`brew install ffmpeg`, `apt install ffmpeg`, `winget install ffmpeg`)
- Google Chrome, Chromium, Edge oder Brave (oder `CHROME_PATH` setzen)

## Variante 1: Claude-Code-Plugin (empfohlen)

In Claude Code:

```
/plugin install kurzfilm-studio --marketplace expositions/kurzfilm-studio-demo
```

(Ältere Claude-Code-Versionen: erst `/plugin marketplace add expositions/kurzfilm-studio-demo`, dann `/plugin install kurzfilm-studio@kurzfilm-studio`.)

Danach, in einem beliebigen Projektordner:

```
/kurzfilm-studio:kurzfilm Zwei 15-Sekunden-Filme über Vulkane, einer davon im Hochformat
```

Claude Code plant, öffnet die Live-Oberfläche im Browser (Standard: http://localhost:4320) und startet die Subagenten parallel. Die Filme landen in `kurzfilme/<id>/film.mp4` im Projektordner, daneben alle Zwischenergebnisse (`research.md`, `visual-spec.md`, `storyboard.json`, `film.html`, `framecheck.md`) und die Agenten-Protokolle.

Hinweise:

- Die Subagenten schreiben Dateien in `kurzfilme/`. Damit Claude Code nicht bei jeder Datei nachfragt, arbeite im Modus „Edits akzeptieren“ oder erlaube die Studio-Tools (`mcp__plugin_kurzfilm-studio_studio__*`) in deinen Berechtigungen.
- Steuerung aus der Oberfläche läuft über Hooks: Ein Stopp blockiert den nächsten Tool-Aufruf des Agenten, eine Nachricht wird ihm nach seinem nächsten Tool-Aufruf zugestellt. Modell- und Effort-Änderungen gelten ab dem nächsten Start des Schritts.
- Nach Abschluss holt `/kurzfilm-studio:kurzfilm weiter` Schritte ab, die du in der Oberfläche neu gestartet hast.
- Die Hooks laufen bei jedem Tool-Aufruf mit, tun aber nichts, solange keine Film-Pipeline aktiv ist.

## Variante 2: Eigenständige App

```bash
git clone https://github.com/expositions/kurzfilm-studio-demo.git
cd kurzfilm-studio-demo
npm install
export ANTHROPIC_API_KEY=sk-ant-...   # von console.anthropic.com
npm start
```

Dann http://localhost:4317 öffnen. Die App braucht einen **eigenen API-Schlüssel**; die Anmeldung mit einem Claude-Abo ist laut Anthropics Bedingungen für Programme Dritter nicht vorgesehen. Mit Abo nutzt du Variante 1. Filme liegen in `work/`.

Umgebungsvariablen: `PORT` (Standard 4317), `KURZFILM_DIR` (Ablageort), `CHROME_PATH`.

## Kosten

Jeder Film verbraucht echte Tokens: bei Variante 1 aus deinem Claude-Kontingent, bei Variante 2 über deinen API-Schlüssel (die App zeigt die Kosten pro Schritt an). Ein 6-Sekunden-Test mit kleinen Modellen kostete in der Entwicklung rund 0,30 $; Opus für das Rendern und mehrere Nachbesserungsrunden kosten deutlich mehr. Sag im Freitext „schneller Test“ oder „günstig“, dann wählt der Planer kleine Modelle.

## Wie ein Film entsteht

Der Render-Agent schreibt `film.html` nach einem festen Vertrag:

```js
window.FILM = { duration: 12, fps: 30, width: 1280, height: 720 };
window.renderFrame = (t) => { /* zeichnet exakt den Zustand zum Zeitpunkt t */ };
```

Der Renderer lädt die Seite in Headless Chrome (direkt über das DevTools-Protokoll, ohne Puppeteer), ruft `renderFrame` für jedes Frame auf und kodiert die Bilder mit ffmpeg zu H.264. Weil `renderFrame` deterministisch ist, sind auch GSAP-Timelines (`tl.seek(t)`), Canvas, SVG und three.js möglich.

## Projektaufbau

```
.claude-plugin/marketplace.json   Marketplace-Eintrag für Claude Code
plugin/                           das Claude-Code-Plugin (ohne npm-Abhängigkeiten)
  .claude-plugin/plugin.json
  skills/kurzfilm/SKILL.md        Planer + Disponent (Hauptsitzung)
  agents/*.md                     die fünf Schritt-Subagenten
  hooks/                          Live-Ansicht und Steuerung über Hooks
  server/mcp.mjs                  MCP-Server: Disposition, Render-Tools, Live-Oberfläche
  server/render.mjs, cdp.mjs      Renderer (Chrome DevTools Protocol + ffmpeg)
  server/hub.mjs, public/         Live-Oberfläche (Server-Sent Events)
  server/prompts.mjs              Aufträge der fünf Schritte (von beiden Varianten genutzt)
app/                              eigenständige App (Claude Agent SDK)
```

## Sicherheit

Die Oberfläche lauscht nur auf `127.0.0.1`, lehnt fremde Host- und Origin-Header ab (Schutz vor DNS-Rebinding und Zugriffen anderer Webseiten) und nimmt Befehle nur als JSON an. Von Agenten erzeugtes HTML wird in der Oberfläche als Text angezeigt und nie unter der Studio-Adresse ausgeführt. In der App dürfen die Agenten nur im Ordner ihres Films schreiben und haben keine Shell.

Der Renderer führt das vom Agenten geschriebene `film.html` samt CDN-Skripten in einem isolierten Headless-Chrome-Profil aus.

## Lizenz

MIT – siehe [LICENSE](LICENSE). Das Claude Agent SDK (nur Variante 2) ist eine separate Abhängigkeit unter Anthropics eigenen Bedingungen und nicht Teil dieses Repositorys.

„Claude“ und „Claude Code“ sind Marken von Anthropic. Dieses Projekt ist ein unabhängiges Community-Projekt.
