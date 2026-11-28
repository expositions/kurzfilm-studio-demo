# Datenschutz

Kurzfilm-Studio ist Software, die du auf deinem eigenen Rechner ausführst. Das Projekt betreibt keine Server, erhebt keine Telemetrie und erhält keine Daten von dir. Verantwortlich im Sinne der DSGVO für das, was du damit verarbeitest, bist du selbst (bzw. deine Hochschule oder Organisation, wenn du die Software in deren Auftrag einsetzt).

Die Software verarbeitet keine personenbezogenen Daten, außer du gibst sie in einen Filmwunsch oder eine Nachricht an einen Agenten ein. **Bitte tu das nicht** – also keine Namen, Fotos, Kontaktdaten oder Angaben über andere Personen.

## Welche Daten wohin gehen

| Daten | Empfänger | Wann |
|---|---|---|
| Filmwunsch, Nachrichten an Agenten, Zwischenergebnisse (Recherche, Spezifikation, Storyboard, `film.html`), Kontrollbilder aus dem Film, Tool-Ergebnisse | **Anthropic** – im Plugin über deine Claude-Code-Sitzung, in der App über die API mit deinem Schlüssel | bei jedem Schritt |
| Suchbegriffe und abgerufene Webadressen | Websuche bzw. Abruf von Webseiten über die Werkzeuge `WebSearch`/`WebFetch` von Claude Code bzw. dem Agent SDK; die abgerufenen Webseiten sehen die Anfrage | nur im Schritt Recherche, wenn Websuche aktiv ist (bei „schneller Test“ meist aus) |
| IP-Adresse, Browserkennung, angefragte Datei | CDNs und Schriftdienste, die `film.html` einbindet; beim Rendern nur jsDelivr, esm.sh, unpkg, cdnjs (Cloudflare) und Google Fonts, sofern du die Liste nicht mit `KURZFILM_NET_ALLOW` erweiterst | beim Rendern in Headless Chrome und wenn du `film.html` selbst im Browser öffnest |
| Nutzungsdaten von Claude Code bzw. dem Agent SDK | Anthropic, nach Anthropics eigenen Regeln (nicht durch dieses Projekt gesteuert) | siehe [Data usage](https://code.claude.com/docs/en/data-usage) |

Die Live-Oberfläche selbst lädt nichts aus dem Internet; sie läuft nur auf `127.0.0.1`. Die Hooks des Plugins schicken Ereignisse deiner Claude-Code-Sitzung (Tool-Name und -Eingaben) nur an diesen lokalen Server.

### Anbieterbedingungen und Drittländer

Anthropic, die Websuche und die CDNs können Daten außerhalb des EWR verarbeiten, insbesondere in den USA. Welche Garantien gelten, regeln die Bedingungen der Anbieter:

- Anthropic: [Datenschutzerklärung](https://www.anthropic.com/legal/privacy), [Commercial Terms](https://www.anthropic.com/legal/commercial-terms) (API, Agent SDK), [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) (Claude-Abos), [Rechtliches zu Claude Code](https://code.claude.com/docs/en/legal-and-compliance)
- Google Fonts: [Datenschutz-FAQ](https://developers.google.com/fonts/faq/privacy)
- jsDelivr: [Bedingungen](https://www.jsdelivr.com/terms)

Verarbeitest du im Auftrag einer Organisation personenbezogene Daten Dritter, brauchst du in der Regel einen Auftragsverarbeitungsvertrag mit Anthropic (bei API-Nutzung Teil der Commercial Terms). Für private Claude-Abos gibt es das nicht – dann keine solchen Daten eingeben.

## Was lokal gespeichert wird

| Ort | Inhalt |
|---|---|
| `kurzfilme/` im Projektordner (Plugin) bzw. `work/` (App) | pro Film alle Zwischenergebnisse, `film.mp4`, Kontrollbilder und die Agenten-Protokolle `logs/*.jsonl` mit deinen Eingaben, Tool-Aufrufen, Antworten der Agenten, Kosten und lokalen Dateipfaden; außerdem `state.json` |
| `~/.kurzfilm-studio/ports/` | Port, Prozess-ID, Projektpfad und Hook-Token des laufenden Plugin-Servers (Dateirechte 0600) |
| Temp-Ordner (`kurzfilm-chrome-*`) | temporäres Chrome-Profil des Renderers |
| Claude Code (`~/.claude/`) | Gesprächsverläufe und Einstellungen nach den Regeln von Claude Code, nicht durch dieses Projekt |

Bewahre `work/`, `kurzfilme/` und die Protokolle nicht in öffentlichen Repositorys auf (`.gitignore` schließt sie aus) und prüfe Protokolle, bevor du sie in einem Issue teilst.

## Löschen

- Einen Film: seinen Ordner unter `kurzfilme/` bzw. `work/` löschen.
- Alles lokal: `kurzfilme/` in deinen Projektordnern, den App-Ordner (mit `work/`), `~/.kurzfilm-studio/` und Reste `kurzfilm-chrome-*` im Temp-Ordner löschen.
- Bei Anthropic gespeicherte Daten: nach Anthropics Regeln, z. B. über die Einstellungen deines Kontos oder der Console.

## Fragen

Fragen zum Datenschutz dieser Software als [GitHub-Issue](https://github.com/expositions/kurzfilm-studio-demo/issues) – ohne personenbezogene Daten. Das Projekt selbst hat keine Daten von dir und kann deshalb keine Auskunft über bei Anbietern gespeicherte Daten geben.
