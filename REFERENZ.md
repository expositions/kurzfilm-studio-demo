# Referenz

Stand: Version 0.x. Alles hier kann sich bis 1.0 ohne Übergangsfrist ändern; Änderungen stehen im [CHANGELOG](CHANGELOG.md).

## Slash-Befehl (Plugin)

| Befehl | Wirkung |
|---|---|
| `/kurzfilm-studio:kurzfilm <Freitext>` | Plant Filme nach dem Freitext, öffnet die Live-Oberfläche und startet die Pipelines. |
| `/kurzfilm-studio:kurzfilm weiter` | Holt Schritte ab, die in der Oberfläche nach Ende der Schleife neu gestartet wurden. |

Signalwörter im Freitext, die der Planer auswertet: „schnell/billig/Test/Entwurf“ (kleine Modelle, keine Websuche, weniger Züge), „gründlich/hochwertig“ (Opus für Rendern und Frame-Check, mehr Effort), Modellnamen pro Schritt (z. B. „Rendern mit Opus“), Länge, Format (Hochformat/Querformat), Zielgruppe.

## Film-Ordner

Pro Film ein Ordner `<id>` unter `kurzfilme/` (Plugin) bzw. `work/` (App):

| Datei | Inhalt |
|---|---|
| `research.md` | Recherche (Schritt 1) |
| `visual-spec.md` | Visuelle Spezifikation (Schritt 2) |
| `dramaturgy.md`, `storyboard.json` | Dramaturgie und Storyboard mit Szenen (`start`, `end`, `onScreenText`, `visuals`, …) (Schritt 3) |
| `film.html` | Film-Quelltext (Schritt 4) |
| `film.mp4`, `thumb.jpg` | gerenderter Film (H.264, ohne Ton) und Vorschaubild |
| `check/`, `framecheck.md` | Kontaktabzüge und Prüfbericht (Schritt 5) |
| `logs/<schritt>.jsonl` | Agenten-Protokoll: Eingaben, Tool-Aufrufe, Texte, Kosten |

Daneben liegt `state.json` mit dem Zustand aller Pipelines.

## Film-Vertrag

`film.html` muss zwei globale Werte setzen:

```js
window.FILM = { duration: 12, fps: 30, width: 1280, height: 720 };
window.renderFrame = (t) => { /* Zustand zum Zeitpunkt t (Sekunden) zeichnen */ };
```

Der Renderer prüft vor dem Rendern:

- `duration` größer 0 und höchstens 180 Sekunden
- `fps` ist 24, 25, 30 oder 60
- `width` und `height` gerade und höchstens 1920 (Standard 1280×720)
- `renderFrame` wirft bei Anfang, Mitte und Ende keinen Fehler

Beim Rendern darf die Seite nur von diesen Hosts laden: `cdn.jsdelivr.net`, `esm.sh`, `unpkg.com`, `cdnjs.cloudflare.com`, `fonts.googleapis.com`, `fonts.gstatic.com` (erweiterbar mit `KURZFILM_NET_ALLOW`). CDN-Adressen sollten eine feste Versionsnummer enthalten.

`renderFrame(t)` muss deterministisch sein: Derselbe Zeitpunkt ergibt immer dasselbe Bild, unabhängig von der Reihenfolge der Aufrufe. Vor dem ersten Frame wartet der Renderer auf das Laden der Schriften (`document.fonts.ready`).

## Werkzeuge des MCP-Servers (Plugin)

Server-Name `studio`, in Claude Code als `mcp__plugin_kurzfilm-studio_studio__<name>`.

| Werkzeug | Aufgerufen von | Zweck |
|---|---|---|
| `studio_start` | Hauptsitzung | Pipelines anlegen, Live-Oberfläche öffnen |
| `studio_next` | Hauptsitzung | nächste auszuführende Schritte abholen (wartet bei Bedarf) |
| `studio_status` | Hauptsitzung | Überblick und Adresse der Oberfläche |
| `step_begin`, `step_done` | Subagenten | Start und Ende eines Schritts melden |
| `render_film` | Render-Agent | `film.html` prüfen, rendern, `film.mp4` schreiben |
| `analyze_film`, `inspect_frames` | Frame-Check | automatische Analyse, Einzelbilder |

In der App laufen `render_film`, `analyze_film` und `inspect_frames` im selben Prozess über das Agent SDK.

## Umgebungsvariablen

| Variable | Variante | Standard | Bedeutung |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | App | – | API-Schlüssel (Pflicht) |
| `PORT` | App | 4317 | Port der Oberfläche (ganze Zahl 0–65535, sonst Standard) |
| `KURZFILM_PORT` | Plugin | 4320 | Port der Oberfläche (ganze Zahl 0–65535, sonst Standard) |
| `KURZFILM_DIR` | beide | `work/` bzw. `<Projekt>/kurzfilme/` | Ablageort der Filme; ein relativer Pfad gilt im Plugin relativ zum Projektordner |
| `KURZFILM_NO_BROWSER` | Plugin | – | gesetzt: Browser nicht automatisch öffnen |
| `CHROME_PATH` | beide | automatische Suche | Pfad zu Chrome/Chromium/Edge/Brave |
| `KURZFILM_NET_ALLOW` | beide | – | weitere Hosts (Kommaliste), die `film.html` beim Rendern laden darf; `*` erlaubt alle. Standard: nur jsDelivr, esm.sh, unpkg, cdnjs und Google Fonts |

Ist der Port belegt, versucht der Server die nächsten 20 Ports und nennt die tatsächliche Adresse.

## Lokale Dateien außerhalb der Film-Ordner

- `~/.kurzfilm-studio/ports/<hash>.json` – Port, Prozess-ID, Projektpfad und Hook-Token des laufenden Plugin-Servers, damit die Hooks ihn finden; Dateirechte 0600 (nur für dich lesbar). Wird beim regulären Beenden entfernt.
- Temporäres Chrome-Profil `kurzfilm-chrome-*` im System-Temp-Ordner. Es lebt, solange der Server läuft, und wird beim Beenden aufgeräumt; übrig gebliebene Ordner dieses Namens kannst du gefahrlos löschen.
