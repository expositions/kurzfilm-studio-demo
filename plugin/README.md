# Kurzfilm-Studio – Claude-Code-Plugin

Erzeugt kurze animierte Erklärfilme (HTML/CSS/JS → MP4) über eine Pipeline aus fünf Subagenten: Recherche, visuelle Spezifikation, Dramaturgie, Bauen & Rendern und Frame-Check. Eine Live-Oberfläche im Browser zeigt jeden Schritt und erlaubt Pause, Stopp, Nachrichten an Agenten und Modellwahl pro Schritt. Eingriffe wirken beim nächsten Tool-Aufruf des jeweiligen Agenten.

Vorabversion (0.x), getestet unter macOS.

Voraussetzungen: Node.js ≥ 22, ffmpeg (mit ffprobe) und Chrome/Chromium/Edge/Brave.

Installation (Terminal):

```bash
claude plugin install kurzfilm-studio --marketplace expositions/kurzfilm-studio-demo
```

Ausweichweg in Claude Code: `/plugin marketplace add expositions/kurzfilm-studio-demo`, dann `/plugin install kurzfilm-studio@kurzfilm-studio`.

Start in Claude Code: `/kurzfilm-studio:kurzfilm Zwei 15-Sekunden-Filme über Vulkane`

Deinstallation: `claude plugin uninstall kurzfilm-studio` (bzw. `/plugin uninstall kurzfilm-studio`), danach bei Bedarf `kurzfilme/` und `~/.kurzfilm-studio/` löschen.

Wichtig: Die Hooks des Plugins laufen bei jedem Tool-Aufruf in jeder Sitzung kurz mit. Filmwünsche und Zwischenergebnisse gehen an Anthropic; beim Rendern lädt Chrome Bibliotheken und Schriften von CDNs. Jeder Film kostet Tokens.

Weitere Dokumentation im Repository:

- [README](https://github.com/expositions/kurzfilm-studio-demo#readme) – Anleitung, Kosten, Fehlerbehebung
- [REFERENZ](https://github.com/expositions/kurzfilm-studio-demo/blob/main/REFERENZ.md) – Film-Vertrag, Werkzeuge, Umgebungsvariablen
- [SECURITY](https://github.com/expositions/kurzfilm-studio-demo/blob/main/SECURITY.md) · [DATENSCHUTZ](https://github.com/expositions/kurzfilm-studio-demo/blob/main/DATENSCHUTZ.md) · [THIRD_PARTY_NOTICES](https://github.com/expositions/kurzfilm-studio-demo/blob/main/THIRD_PARTY_NOTICES.md)

Lizenz: MIT, siehe [LICENSE](LICENSE). „Claude“ und „Claude Code“ sind Marken von Anthropic; dies ist kein offizielles Produkt von Anthropic.
