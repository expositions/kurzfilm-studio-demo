# Kurzfilm-Studio

*Short animated explainer films, produced by a pipeline of AI subagents – with a live control room. (German UI)*

> **Vorabversion (0.x).** Schnittstellen, Dateiformate und Befehle können sich noch ändern. Getestet unter macOS; Linux und Windows sind ungetestet.

Du beschreibst in einem Satz, welche kleinen Filme du willst – zum Beispiel „Drei 20-Sekunden-Filme über Photosynthese für Schulkinder, einer im Hochformat, Rendern mit Opus“. Ein Planer wertet das aus und startet pro Film eine Pipeline aus fünf Subagenten:

1. **Recherche** – Wissen und Fakten zum Thema (optional mit Websuche)
2. **Visuelle Spezifikation** – Palette, Typografie, Formen, Bewegung
3. **Dramaturgie** – Mini-Dramaturgie und Storyboard
4. **Bauen & Rendern** – der Film als HTML/CSS/JS (CDN-Module wie GSAP erlaubt), Frame für Frame zu MP4 gerendert
5. **Frame-Check** – prüft den Film Bild für Bild und schickt ihn bei Mängeln zur Nachbesserung zurück

Die Live-Oberfläche zeigt jeden Schritt, die Tool-Aufrufe der Agenten und beim Rendern die Frames. Du kannst Pipelines pausieren und stoppen, Agenten Anweisungen schicken, Modell, Effort und Umfang pro Schritt ändern und Schritte neu starten. Fertige Filme spielst du im Player ab.

Es gibt zwei Varianten. Beide nutzen dieselbe Oberfläche und denselben Renderer.

| | Claude-Code-Plugin | Eigenständige App |
|---|---|---|
| KI läuft über | deine Claude-Code-Sitzung (Claude-Abo oder API-Schlüssel) | Claude Agent SDK mit **API-Schlüssel** |
| Start | `/kurzfilm-studio:kurzfilm …` in Claude Code | `npm start`, Eingabe in der Oberfläche |
| Live-Ansicht | pro Tool-Aufruf | fortlaufend, während der Agent schreibt |
| Stopp | greift beim nächsten Tool-Aufruf des Agenten | bricht den laufenden Agenten sofort ab |
| Nachricht an einen Agenten | wird nach seinem nächsten Tool-Aufruf zugestellt | wird in den laufenden Agenten eingespeist |
| Modell/Effort ändern | gilt ab dem nächsten Start des Schritts | Modell sofort, Effort ab dem nächsten Start |
| Pause | nach dem laufenden Schritt | nach dem laufenden Schritt |

## Schnellstart fürs Seminar

Du brauchst nur Claude Code. Füge diese Anweisung in Claude Code ein – es prüft, was fehlt, und installiert es erst nach deinem OK:

```text
Richte mir bitte das Kurzfilm-Studio ein (https://github.com/expositions/kurzfilm-studio-demo):
1. Prüfe, ob Node.js 22 oder neuer, ffmpeg und Google Chrome (oder Chromium/Edge) installiert sind. Fehlt etwas, sag mir was und installiere es nach meinem OK (macOS: Homebrew, Windows: winget, Linux: Paketmanager).
2. Installiere das Plugin mit: claude plugin install kurzfilm-studio --marketplace expositions/kurzfilm-studio-demo
   Klappt das bei meiner Version nicht, nimm: claude plugin marketplace add expositions/kurzfilm-studio-demo und danach claude plugin install kurzfilm-studio@kurzfilm-studio. Prüfe mit claude plugin list, dass es aktiviert ist.
3. Frag mich, ob du die Studio-Werkzeuge dauerhaft erlauben sollst. Nur wenn ich zustimme: Ergänze in meinen Claude-Code-Benutzereinstellungen (~/.claude/settings.json) unter permissions.allow den Eintrag "mcp__plugin_kurzfilm-studio_studio__*", ohne andere Einstellungen zu verändern.
4. Lege in meinem Benutzerordner den Ordner kurzfilme-seminar an.
5. Sag mir zum Schluss kurz, wie ich Claude Code in diesem Ordner neu starte und mit welchem Befehl ich den ersten Film erzeuge.
```

Was diese Anweisung an deinem Rechner ändert:

- Sie installiert eventuell Node.js, ffmpeg oder Chrome (nur nach deinem OK) und das Plugin samt seinen **Hooks**. Die Hooks laufen danach bei jedem Tool-Aufruf in jeder Claude-Code-Sitzung kurz mit (siehe [Variante 1](#variante-1-claude-code-plugin-empfohlen)).
- Schritt 3 ist freiwillig. Der Eintrag erlaubt alle Werkzeuge des Studio-Servers (Studio starten, Schritte melden, Rendern, Frames analysieren) dauerhaft und in allen Projekten ohne Rückfrage. Ohne ihn fragt Claude Code bei diesen Werkzeugen nach. Rückgängig machen: den Eintrag in `~/.claude/settings.json` wieder löschen.
- Wie du alles wieder entfernst, steht unter [Deinstallation](#deinstallation).

Danach Claude Code im Ordner `kurzfilme-seminar` neu starten, mit **Shift+Tab** auf „Edits akzeptieren“ schalten (dann legen die Agenten Dateien ohne Rückfrage an) und zum Beispiel eingeben:

```
/kurzfilm-studio:kurzfilm Ein 15-Sekunden-Film über Vulkane für Schulkinder. Schneller Test.
```

Was dann passiert:

- Claude Code meldet die Adresse der Live-Oberfläche (meist `http://localhost:4320`) und öffnet sie im Browser.
- Nach einigen Minuten liegt der Film unter `kurzfilme-seminar/kurzfilme/<id>/film.mp4`; Claude Code nennt dir den Pfad am Ende.
- „Schneller Test“ lässt den Planer in der Regel kleine Modelle wählen, ohne Websuche und ohne Nachbesserungsrunde. Ohne diesen Zusatz arbeiten die Agenten gründlicher (und teurer).

Bitte keine personenbezogenen Daten (Namen, Fotos, Adressen) in Filmwünsche schreiben – siehe [DATENSCHUTZ.md](DATENSCHUTZ.md).

## Voraussetzungen

| Was | Version | Hinweis |
|---|---|---|
| Node.js | ≥ 22 | `node --version`; ältere Versionen bricht die App mit einer Meldung ab |
| ffmpeg und ffprobe | aktuelle Version mit H.264 (libx264); ffprobe gehört zum ffmpeg-Paket | macOS `brew install ffmpeg`, Debian/Ubuntu `sudo apt install ffmpeg`, Windows `winget install Gyan.FFmpeg` (ungetestet) |
| Chrome, Chromium, Edge oder Brave | aktuelle Version | wird automatisch gesucht, sonst `CHROME_PATH` setzen |
| Claude Code (nur Variante 1) | getestet mit 2.1.332 | ältere Versionen kennen eventuell `--marketplace` nicht, siehe Ausweichweg unten |
| API-Schlüssel (nur Variante 2) | – | von [console.anthropic.com](https://console.anthropic.com/) |

## Variante 1: Claude-Code-Plugin (empfohlen)

Im Terminal:

```bash
claude plugin install kurzfilm-studio --marketplace expositions/kurzfilm-studio-demo
```

Ausweichweg, auch innerhalb von Claude Code:

```
/plugin marketplace add expositions/kurzfilm-studio-demo
/plugin install kurzfilm-studio@kurzfilm-studio
```

Danach Claude Code neu starten und in einem beliebigen Projektordner eingeben:

```
/kurzfilm-studio:kurzfilm Zwei 15-Sekunden-Filme über Vulkane, einer davon im Hochformat
```

Claude Code plant, öffnet die Live-Oberfläche im Browser (Standard: http://localhost:4320) und startet die Subagenten parallel. Die Filme landen in `kurzfilme/<id>/film.mp4` im Projektordner, daneben alle Zwischenergebnisse (`research.md`, `visual-spec.md`, `storyboard.json`, `film.html`, `framecheck.md`) und die Agenten-Protokolle (`logs/*.jsonl`).

Hinweise:

- Die Subagenten schreiben Dateien in `kurzfilme/`. Damit Claude Code nicht bei jeder Datei nachfragt, arbeite im Modus „Edits akzeptieren“. Dieser Modus gilt für die ganze Sitzung, nicht nur für das Studio.
- Steuerung aus der Oberfläche läuft über Hooks und wirkt deshalb erst beim nächsten Tool-Aufruf des Agenten: Ein Stopp blockiert diesen Aufruf, eine Nachricht wird danach zugestellt. Denkt ein Agent gerade lange nach, ohne Werkzeuge aufzurufen, passiert bis dahin nichts. Modell- und Effort-Änderungen gelten ab dem nächsten Start des Schritts.
- Nach Abschluss holt `/kurzfilm-studio:kurzfilm weiter` Schritte ab, die du in der Oberfläche neu gestartet hast.
- Die Hooks laufen bei jedem Tool-Aufruf in jeder Sitzung mit. Sie melden das Ereignis nur an den lokalen Studio-Server und brechen still ab, wenn keiner läuft; ohne aktive Film-Pipeline ändern sie nichts.

## Variante 2: Eigenständige App

```bash
git clone https://github.com/expositions/kurzfilm-studio-demo.git
cd kurzfilm-studio-demo
npm install
export ANTHROPIC_API_KEY=sk-ant-...   # von console.anthropic.com
npm start
```

Die Konsole zeigt `Kurzfilm-Studio (App) läuft auf http://localhost:4317`. Diese Adresse im Browser öffnen und den Filmwunsch eingeben. Filme liegen in `work/<id>/film.mp4`.

Die App braucht einen **eigenen API-Schlüssel**. Die Anmeldung mit einem Claude-Abo ist laut Anthropics Bedingungen für Programme Dritter nicht vorgesehen; mit Abo nutzt du Variante 1. Den Schlüssel nicht in Dateien im Repository speichern (`.env` ist in `.gitignore` eingetragen).

Umgebungsvariablen: siehe [REFERENZ.md](REFERENZ.md#umgebungsvariablen).

## Kosten

Jeder Film verbraucht echte Tokens: bei Variante 1 aus deinem Claude-Kontingent, bei Variante 2 über deinen API-Schlüssel (die App zeigt die Kosten pro Schritt an).

Erfahrungswert aus der Entwicklung (November 2026, API-Preise zu diesem Zeitpunkt): ein 6-Sekunden-Test mit kleinen Modellen („schneller Test“) kostete etwa 0,30 US-$. Das ist eine einzelne Beobachtung, keine systematische Messung. Das ist keine Zusage: Thema, Länge, Modellwahl, Nachbesserungsrunden und Preisänderungen verschieben die Kosten stark. Opus für das Rendern und mehrere Nachbesserungsrunden kosten deutlich mehr. Setze bei Variante 2 am besten ein Ausgabenlimit in der Anthropic Console.

## Wie ein Film entsteht

Der Render-Agent schreibt `film.html` nach einem festen Vertrag:

```js
window.FILM = { duration: 12, fps: 30, width: 1280, height: 720 };
window.renderFrame = (t) => { /* zeichnet exakt den Zustand zum Zeitpunkt t */ };
```

Der Renderer lädt die Seite in Headless Chrome (direkt über das DevTools-Protokoll, ohne Puppeteer), ruft `renderFrame` für jedes Frame auf und kodiert die Bilder mit ffmpeg zu H.264. Weil `renderFrame` deterministisch ist, sind auch GSAP-Timelines (`tl.seek(t)`), Canvas, SVG und three.js möglich. Grenzen und Einzelheiten: [REFERENZ.md](REFERENZ.md#film-vertrag).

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

## Fehlerbehebung

| Problem | Lösung |
|---|---|
| „ffmpeg fehlt“ / „ffprobe fehlt“ | ffmpeg installieren (siehe [Voraussetzungen](#voraussetzungen)) und prüfen, dass `ffmpeg -version` im Terminal funktioniert. Claude Code bzw. die App danach neu starten, damit der neue `PATH` gilt. |
| „Kein Chrome/Chromium/Edge gefunden“ | Einen der Browser installieren oder `CHROME_PATH` auf die ausführbare Datei setzen, z. B. `export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`. |
| Port 4317 bzw. 4320 belegt | Der Server nimmt automatisch den nächsten freien Port (bis zu 20 Versuche) und nennt die tatsächliche Adresse. Fester Port: `PORT` (App) bzw. `KURZFILM_PORT` (Plugin), ganze Zahl 0–65535. |
| Browser öffnet sich nicht (Plugin) | Die Adresse aus der Antwort von Claude Code von Hand öffnen. |
| Claude Code fragt bei jeder Datei bzw. jedem Studio-Werkzeug nach | Modus „Edits akzeptieren“ (Shift+Tab) wählen; Studio-Werkzeuge bei der Rückfrage erlauben oder wie im Schnellstart, Schritt 3, dauerhaft freigeben. |
| `--marketplace` unbekannt | Claude Code aktualisieren oder den Ausweichweg mit `marketplace add` nutzen. |
| `ANTHROPIC_API_KEY fehlt` (App) | Schlüssel im selben Terminal exportieren, in dem du `npm start` aufrufst. |
| Film bleibt schwarz oder Rendern schlägt fehl | Fehlermeldung in der Oberfläche (Schritt „Bauen & Rendern“) lesen. Häufig ist ein CDN-Skript nicht erreichbar (Netzwerk, Firewall) oder liegt auf einem Host, den der Renderer blockiert (siehe [REFERENZ.md](REFERENZ.md#film-vertrag)). Schritt in der Oberfläche neu starten. |

## Deinstallation

Plugin:

```bash
claude plugin uninstall kurzfilm-studio
claude plugin marketplace remove kurzfilm-studio   # optional
```

(In Claude Code: `/plugin uninstall kurzfilm-studio`.) Falls du die Studio-Werkzeuge dauerhaft erlaubt hast, den Eintrag `mcp__plugin_kurzfilm-studio_studio__*` aus `~/.claude/settings.json` löschen.

Lokale Daten löschen: die Ordner `kurzfilme/` in deinen Projektordnern, bei der App den geklonten Ordner (mit `work/`), außerdem `~/.kurzfilm-studio/`. Einzelheiten: [DATENSCHUTZ.md](DATENSCHUTZ.md#löschen).

## Barrierefreiheit

Die Live-Oberfläche orientiert sich an WCAG 2.2 Stufe AA (Tastaturbedienung, Kontraste, Beschriftungen); eine vollständige Prüfung steht aus. Die erzeugten Filme haben weder Untertitel noch Audiodeskription und keinen Ton. Die Filme zeigen ihre Kernaussagen als Texteinblendungen; als Textalternative dienen `storyboard.json` (Szenen mit ihrem Bildschirmtext, Feld `onScreenText`) und `research.md` im Film-Ordner. Wer Filme veröffentlicht, sollte eine Beschreibung oder Untertitel ergänzen.

Barrieren bitte als [GitHub-Issue](https://github.com/expositions/kurzfilm-studio-demo/issues) melden, möglichst mit dem Stichwort „Barrierefreiheit“ im Titel.

## Sicherheit und Datenschutz

Kurzfassung: Der lokale Server lauscht nur auf `127.0.0.1`, prüft Host- und Origin-Header und nimmt Befehle nur als JSON an. Agentengeschriebenes HTML/JS läuft nur im isolierten Headless-Chrome des Renderers, der nur bekannte CDN-Hosts erreicht. Deine Filmwünsche und Zwischenergebnisse gehen an Anthropic; beim Rendern lädt Chrome Bibliotheken und Schriften von CDNs. Das Projekt selbst sendet keine Telemetrie.

- Bedrohungsmodell und Meldeweg für Sicherheitslücken: [SECURITY.md](SECURITY.md)
- Welche Daten wohin gehen und was lokal liegt: [DATENSCHUTZ.md](DATENSCHUTZ.md)

## Risiken und Haftung

Die Software wird ohne Gewähr bereitgestellt (siehe [LICENSE](LICENSE)). Beachte insbesondere:

- KI-Agenten schreiben Dateien und rufen Werkzeuge auf. Das Studio beschränkt sie auf den Ordner ihres Films; im Plugin gilt das nur, solange der Studio-Server läuft, sonst entscheiden allein deine Claude-Code-Berechtigungen (siehe [SECURITY.md](SECURITY.md#rechte-der-agenten)). Arbeite in einem eigenen Ordner, nicht in einem Ordner mit wichtigen Daten.
- Der Renderer führt von der KI geschriebenen Code (HTML/JS) samt nachgeladenen CDN-Skripten in Headless Chrome aus.
- Jeder Lauf kostet Geld bzw. Kontingent.
- Inhalte der Filme können sachlich falsch sein. Prüfe sie, bevor du sie zeigst oder veröffentlichst.

## Rechte, Lizenzen und Marken

- **Code dieses Repositorys:** MIT – siehe [LICENSE](LICENSE). Die Lizenz umfasst keine Namens- oder Markenrechte am Namen „Kurzfilm-Studio“; Forks sollten einen eigenen Namen wählen.
- **Abhängigkeiten:** Das Plugin hat keine npm-Abhängigkeiten. Die App nutzt das Claude Agent SDK, das proprietär ist (© Anthropic PBC, Nutzung nach Anthropics Commercial Terms) und nicht in diesem Repository liegt, sondern bei `npm install` geladen wird. Übersicht aller Pakete und Lizenzen: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Anthropic-Bedingungen:** Für die Nutzung von Claude, Claude Code, API und Agent SDK gelten Anthropics Bedingungen (Consumer Terms bzw. Commercial Terms und die Usage Policy). Links in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md#anthropic).
- **Erzeugte Filme:** Die Filme sind KI-generiert. Ob an ihnen Urheberrechte entstehen und wem sie zustehen, hängt vom Recht deines Landes ab; viele Rechtsordnungen schützen rein maschinell erzeugte Werke nicht. Für Ausgaben gelten außerdem Anthropics Bedingungen. Die Verantwortung für Inhalt und Veröffentlichung liegt bei dir.
- **Bibliotheken und Schriften in Filmen:** Die Agenten binden Bibliotheken (z. B. GSAP, three.js, d3) und Schriften (z. B. Google Fonts) per CDN ein. Diese gehören nicht zu diesem Projekt; ob ihre Lizenzen deine Nutzung erlauben, musst du selbst prüfen. Hinweise in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md#in-filmen-geladene-bibliotheken-und-schriften).
- **Marken:** „Claude“ und „Claude Code“ sind Marken von Anthropic. Dieses Projekt ist ein unabhängiges Community-Projekt und kein offizielles Produkt von Anthropic.

## Mitmachen und Fehler melden

- Fehler und Wünsche: [GitHub-Issues](https://github.com/expositions/kurzfilm-studio-demo/issues). Agenten-Protokolle (`logs/*.jsonl`) enthalten deine Eingaben und lokale Pfade – vor dem Anhängen prüfen und kürzen.
- Sicherheitslücken nicht öffentlich melden, sondern wie in [SECURITY.md](SECURITY.md) beschrieben.
- Tests laufen lokal mit `npm test` (node:test, keine zusätzlichen Pakete nötig). Eine CI auf GitHub gibt es bewusst nicht.
- Beiträge, Ablauf und Lizenz von Beiträgen: [CONTRIBUTING.md](CONTRIBUTING.md). Änderungen je Version: [CHANGELOG.md](CHANGELOG.md).
