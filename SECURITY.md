# Sicherheit

## Sicherheitslücke melden

Bitte **nicht** als öffentliches Issue, sondern vertraulich über GitHub: [Sicherheitslücke melden](https://github.com/expositions/kurzfilm-studio-demo/security/advisories/new) (Reiter „Security“ → „Report a vulnerability“).

Hilfreich sind: betroffene Version bzw. Commit, Variante (Plugin oder App), Betriebssystem, Schritte zum Nachstellen und die vermutete Auswirkung. Keine echten API-Schlüssel oder personenbezogenen Daten mitschicken.

Dies ist ein unbezahltes Freizeitprojekt. Ziel ist eine erste Antwort innerhalb von 14 Tagen; eine feste Frist gibt es nicht.

## Unterstützte Versionen

Nur die jeweils neueste Version auf dem Branch `main` erhält Korrekturen. Ältere 0.x-Stände werden nicht gepflegt.

## Bedrohungsmodell

Kurzfilm-Studio ist ein Werkzeug für eine Person an ihrem eigenen Rechner. Es ist nicht dafür gedacht, auf einem Server oder einem Rechner mit mehreren Benutzerkonten betrieben zu werden.

### Lokaler Server (Live-Oberfläche)

Geschützt wird gegen **Webseiten im eigenen Browser** und gegen **andere Rechner im Netz**:

- Der Server bindet nur an `127.0.0.1` und ist von außen nicht erreichbar.
- Er weist fremde `Host`-Header (Schutz vor DNS-Rebinding), fremde `Origin`-Header und vom Browser als cross-site markierte Anfragen ab.
- `POST` nimmt er nur mit `Content-Type: application/json` an; das erzwingt bei fremden Seiten eine CORS-Vorabprüfung, die an der Origin-Prüfung scheitert. Antworten tragen `Cross-Origin-Resource-Policy: same-origin`, fremde Seiten können also auch keine Filme oder Dateien einbetten.
- Hook-Meldungen aus Claude Code (`/hook`) sind mit einem zufälligen Token pro Sitzung abgesichert. Es steht nur in der Port-Datei `~/.kurzfilm-studio/ports/<hash>.json` mit Dateirechten 0600.

Nicht geschützt wird gegen **andere Programme auf demselben Rechner**: `/api/cmd` und `/events` haben bewusst keine Anmeldung, weil die Oberfläche eine einfache Seite ohne Login ist. Jeder lokale Prozess – auch eines anderen Benutzerkontos auf demselben Rechner – kann darüber die Oberfläche bedienen (Pipelines pausieren, stoppen, entfernen, Nachrichten an Agenten schicken und in der App kostenpflichtige Läufe starten). Das Studio ist für Einzelplatzrechner gedacht.

### Ausführung von agentengeneriertem Code

- Der Render-Agent schreibt `film.html` mit HTML/CSS/JavaScript, das CDN-Skripte nachladen darf. Der Renderer führt diesen Code in einem eigenen Headless-Chrome mit temporärem, leerem Profil aus – getrennt von deinem normalen Browserprofil (keine Cookies, Logins oder Erweiterungen).
- HTTP(S)-Anfragen der Seite sind nur an freigegebene CDN-Hosts erlaubt (`cdn.jsdelivr.net`, `esm.sh`, `unpkg.com`, `cdnjs.cloudflare.com`, `fonts.googleapis.com`, `fonts.gstatic.com`); alle anderen blockiert der Renderer. Mit `KURZFILM_NET_ALLOW` lassen sich weitere Hosts freigeben (`*` schaltet die Sperre ab – nicht empfohlen). **WebSocket-Verbindungen werden nicht gefiltert.**
- In der Live-Oberfläche wird `film.html` nur als Text angezeigt und nie unter der Adresse des Studios ausgeführt.
- Ein CDN-Skript oder ein manipulierter Recherche-Inhalt (Prompt-Injection über Webseiten) könnte das Verhalten eines Agenten oder des Films beeinflussen. Die Folgen sind auf die Rechte des jeweiligen Agenten begrenzt (siehe unten).

### Rechte der Agenten

- Subagenten dürfen nur im Ordner ihres Films lesen und schreiben. Durchgesetzt wird das in der App über `canUseTool`, im Plugin über den PreToolUse-Hook; symbolische Links werden dabei aufgelöst. Keiner der Subagenten hat eine Shell.
- **Einschränkung im Plugin:** Die Prüfung greift erst, nachdem der Subagent `step_begin` aufgerufen hat, und nur solange der Studio-Server läuft. Ist er nicht erreichbar, lässt der Hook den Aufruf durch (fail-open), damit Claude Code nicht blockiert. Dann gelten nur deine Claude-Code-Berechtigungen; im Modus „Edits akzeptieren“ darf ohne Rückfrage im Projektordner geschrieben werden – deshalb in einem eigenen Ordner arbeiten.
- Der Recherche-Agent darf bei aktiver Websuche `WebSearch` und `WebFetch` nutzen; `WebFetch` kann beliebige Webadressen abrufen.

### API-Schlüssel

Die App liest `ANTHROPIC_API_KEY` aus der Umgebung und speichert ihn nicht. Lege ihn nicht in Dateien im Repository ab; `.env`-Dateien sind in `.gitignore` ausgeschlossen.

## Was keine Sicherheitslücke ist

- Andere lokale Programme oder Benutzer können die Oberfläche über `/api/cmd` und `/events` bedienen (siehe oben).
- Filme laden Code von den freigegebenen öffentlichen CDNs; das ist so vorgesehen.
- Inhaltlich falsche oder unpassende Filme – bitte als normales Issue melden.
