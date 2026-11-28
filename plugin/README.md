# Kurzfilm-Studio – Claude-Code-Plugin

Erzeugt kurze animierte Erklärfilme (HTML/CSS/JS → MP4) über eine Pipeline aus fünf Subagenten: Recherche, visuelle Spezifikation, Dramaturgie, Bauen & Rendern und Frame-Check. Eine Live-Oberfläche im Browser zeigt jeden Schritt und erlaubt Pause, Stopp, Nachrichten an Agenten und Modellwahl pro Schritt.

Installation in Claude Code:

```
/plugin install kurzfilm-studio --marketplace expositions/kurzfilm-studio-demo
```

Start in Claude Code: `/kurzfilm-studio:kurzfilm Zwei 15-Sekunden-Filme über Vulkane`

Voraussetzungen: Node.js ≥ 22, ffmpeg und Chrome/Chromium/Edge. Ausführliche Anleitung im README des Repositorys.
