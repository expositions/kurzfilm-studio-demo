# Mitmachen

Danke für dein Interesse. Kurzfilm-Studio ist ein kleines Freizeit- und Seminarprojekt; Antworten können dauern.

## Fehler und Wünsche

- Als [GitHub-Issue](https://github.com/expositions/kurzfilm-studio-demo/issues) melden: Variante (Plugin oder App), Betriebssystem, Node- und Claude-Code-Version, Schritte zum Nachstellen, Fehlermeldung.
- Agenten-Protokolle (`logs/*.jsonl`) und `state.json` enthalten deine Eingaben und lokale Pfade. Nur gekürzt und geprüft anhängen, keine API-Schlüssel.
- Barrieren in der Oberfläche bitte mit „Barrierefreiheit“ im Titel melden.
- Sicherheitslücken nicht öffentlich, sondern nach [SECURITY.md](SECURITY.md).

## Pull Requests

1. Für größere Änderungen vorher ein Issue anlegen und den Ansatz abstimmen.
2. Entwicklungsumgebung: Node.js ≥ 22, ffmpeg mit ffprobe, Chrome/Chromium; `npm install`.
3. Tests vor dem Pull Request lokal ausführen: `npm test` (node:test). Es gibt bewusst keine CI auf GitHub. Neue Logik möglichst mit Test.
4. Das Plugin (`plugin/`) bleibt ohne npm-Abhängigkeiten; nur Node-Bordmittel.
5. Oberflächentexte und Doku sind auf Deutsch. Oberflächenänderungen an WCAG 2.2 AA ausrichten (Tastatur, Kontrast, Beschriftungen).
6. Nutzer-sichtbare Änderungen in [CHANGELOG.md](CHANGELOG.md) unter „unveröffentlicht“ eintragen.

## Lizenz von Beiträgen

Mit einem Pull Request erklärst du, dass du die Rechte an deinem Beitrag hast und ihn unter der [MIT-Lizenz](LICENSE) dieses Projekts zur Verfügung stellst (eingehend = ausgehend). Fremden Code, Schriften oder Bilder bitte nur mit kompatibler Lizenz und Quellenangabe aufnehmen.
