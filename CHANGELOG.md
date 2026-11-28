# Änderungen

Format nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/). Versionen 0.x sind Vorabversionen; Schnittstellen und Dateiformate können sich zwischen ihnen ändern.

## 0.2.0 – 2026-11-28

Korrekturen nach einem Veröffentlichungscheck.

### Hinzugefügt

- Testsuite mit `npm test` (node:test).
- Dokumente: `SECURITY.md` (Meldeweg, Bedrohungsmodell), `DATENSCHUTZ.md` (Datenflüsse, lokale Speicherung, Löschen), `THIRD_PARTY_NOTICES.md` (Lizenzen der Abhängigkeiten, Anthropic-Bedingungen, Bibliotheken und Schriften in Filmen), `REFERENZ.md` (Film-Vertrag, Werkzeuge, Umgebungsvariablen), `CONTRIBUTING.md`, dieses Changelog.
- README: Fehlerbehebung, Deinstallation, Barrierefreiheit, Risiken und Haftung, Rechte an erzeugten Filmen, Hinweis auf Vorabstatus und getestete Plattformen.
- Lizenztext auch im Plugin-Ordner (`plugin/LICENSE`).

### Geändert

- Hook-Meldungen an den lokalen Server sind mit einem zufälligen Token pro Sitzung abgesichert.
- Render-Browser lädt nur von freigegebenen CDN-Hosts (erweiterbar mit `KURZFILM_NET_ALLOW`).
- Subagenten dürfen nur im Ordner ihres Films lesen und schreiben.
- Ungültige Werte für `PORT`/`KURZFILM_PORT` führen zum Standardport; relatives `KURZFILM_DIR` gilt im Plugin relativ zum Projektordner.
- Die App bricht unter Node < 22 mit verständlicher Meldung ab; ffprobe wird als Voraussetzung geprüft.
- Seminar-Schnellstart: dauerhafte Freigabe der Studio-Werkzeuge ist jetzt freiwillig und wird erklärt.
- README: Kostenangabe als Erfahrungswert gekennzeichnet; Wirkung der Live-Steuerung je Variante genauer beschrieben; Plugin-Installation über `claude plugin install … --marketplace` im Terminal, Ausweichweg über `/plugin marketplace add`.
- `.gitignore` ergänzt (`.env`, Editor-Dateien).

Weitere Korrekturen an Server, Renderer und Oberfläche (u. a. Barrierefreiheit) siehe Commit-Verlauf.

## [0.1.0] – 2026-11-28

Erste Veröffentlichung.

### Hinzugefügt

- Claude-Code-Plugin mit Skill `/kurzfilm-studio:kurzfilm`, fünf Subagenten (Recherche, visuelle Spezifikation, Dramaturgie, Bauen & Rendern, Frame-Check), Hooks für Live-Ansicht und Steuerung.
- Eigenständige App auf Basis des Claude Agent SDK mit Planer und Orchestrierung.
- Gemeinsamer Renderer (Headless Chrome über das DevTools-Protokoll, ffmpeg) und Live-Oberfläche.
