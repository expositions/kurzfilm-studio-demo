# Hinweise zu Drittanbietern

Dieses Repository enthält nur eigenen Code unter der [MIT-Lizenz](LICENSE). Es enthält keine fremden Pakete, Schriften oder Bilder. Die folgenden Teile kommen bei Installation oder Nutzung hinzu und stehen unter den Bedingungen ihrer jeweiligen Rechteinhaber.

## Plugin (Variante 1)

Keine npm-Abhängigkeiten. Benötigt werden Node.js, ffmpeg und ein Chromium-basierter Browser, die du selbst installierst; dieses Projekt verteilt sie nicht. ffmpeg wird nur als externes Programm aufgerufen.

## App (Variante 2): npm-Pakete

Werden mit `npm install` aus der npm-Registry geladen (Stand: `package-lock.json`, November 2026).

### Anthropic

| Paket | Lizenz |
|---|---|
| `@anthropic-ai/claude-agent-sdk` 0.3.332 und die plattformspezifischen Pakete `@anthropic-ai/claude-agent-sdk-<plattform>` (optional, je nach System eines davon) | **proprietär** – © Anthropic PBC, alle Rechte vorbehalten. Nutzung nach Anthropics [Commercial Terms of Service](https://www.anthropic.com/legal/commercial-terms) und den [rechtlichen Bedingungen für Claude Code](https://code.claude.com/docs/en/legal-and-compliance). |
| `@anthropic-ai/sdk` 1.14.0 | Apache-2.0 |

Das Agent SDK ist **keine** Open-Source-Software und nicht Teil dieses Repositorys. Wer die App nutzt, lädt es selbst herunter und akzeptiert damit Anthropics Bedingungen. Für die Nutzung von Claude, Claude Code und der API gelten außerdem:

- [Commercial Terms](https://www.anthropic.com/legal/commercial-terms) (API, Agent SDK)
- [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) (Claude-Abos, z. B. bei Nutzung des Plugins mit Abo)
- [Usage Policy](https://www.anthropic.com/legal/aup)
- [Datenschutzerklärung](https://www.anthropic.com/legal/privacy)

### Übrige Pakete

Alle übrigen Pakete stehen unter freizügigen Open-Source-Lizenzen; es gibt keine Copyleft-Lizenz (GPL, LGPL, AGPL, MPL o. Ä.). Die Lizenztexte liegen nach `npm install` in `node_modules/<paket>/`.

| Lizenz | Pakete |
|---|---|
| MIT | `@babel/runtime`, `@hono/node-server`, `@modelcontextprotocol/sdk`, `@stablelib/base64`, `accepts`, `ajv`, `ajv-formats`, `body-parser`, `bytes`, `call-bind-apply-helpers`, `call-bound`, `content-disposition`, `content-type`, `cookie`, `cookie-signature`, `cors`, `cross-spawn`, `debug`, `depd`, `dunder-proto`, `ee-first`, `encodeurl`, `es-define-property`, `es-errors`, `es-object-atoms`, `escape-html`, `etag`, `eventsource`, `eventsource-parser`, `express`, `express-rate-limit`, `fast-deep-equal`, `finalhandler`, `forwarded`, `fresh`, `function-bind`, `get-intrinsic`, `get-proto`, `gopd`, `has-symbols`, `hasown`, `hono`, `http-errors`, `iconv-lite`, `ip-address`, `ipaddr.js`, `is-promise`, `jose`, `json-schema-to-ts`, `json-schema-traverse`, `math-intrinsics`, `media-typer`, `merge-descriptors`, `mime-db`, `mime-types`, `ms`, `negotiator`, `object-assign`, `object-inspect`, `on-finished`, `parseurl`, `path-key`, `path-to-regexp`, `pkce-challenge`, `proxy-addr`, `range-parser`, `raw-body`, `require-from-string`, `router`, `safer-buffer`, `send`, `serve-static`, `shebang-command`, `shebang-regex`, `side-channel`, `side-channel-list`, `side-channel-map`, `side-channel-weakmap`, `standardwebhooks`, `statuses`, `toidentifier`, `ts-algebra`, `type-is`, `unpipe`, `vary`, `zod` |
| ISC | `inherits`, `isexe`, `once`, `setprototypeof`, `which`, `wrappy`, `zod-to-json-schema` |
| Apache-2.0 | `@anthropic-ai/sdk`, `@opentelemetry/api` |
| BSD-3-Clause | `fast-uri`, `qs` |
| BSD-2-Clause | `json-schema-typed` |
| Unlicense | `fast-sha256` |

Die genauen Versionen stehen in `package-lock.json`. Diese Liste wird von Hand gepflegt; maßgeblich ist die Lizenzangabe im jeweiligen Paket.

## In Filmen geladene Bibliotheken und Schriften

Die Agenten dürfen in `film.html` Bibliotheken und Schriften per CDN einbinden, zum Beispiel:

| Was | Lizenz (Stand Veröffentlichung, bitte selbst prüfen) |
|---|---|
| GSAP | eigene Lizenz von GreenSock/Webflow, keine Open-Source-Lizenz – [Standard License](https://gsap.com/standard-license) |
| three.js | MIT |
| d3 | ISC |
| Google Fonts | je Schrift, meist SIL Open Font License |

Welche Bibliotheken und Schriften ein Film tatsächlich nutzt, entscheidet der Agent; es steht in `film.html`. Diese Projekte gehören nicht zu Kurzfilm-Studio. Ob ihre Lizenzen deine Nutzung erlauben – insbesondere bei Veröffentlichung oder kommerzieller Nutzung der Filme –, musst du selbst prüfen. Die CDN-Anbieter (z. B. jsDelivr, esm.sh, Google Fonts) haben eigene Nutzungs- und Datenschutzbedingungen, siehe [DATENSCHUTZ.md](DATENSCHUTZ.md).

## Marken

„Claude“, „Claude Code“ und „Anthropic“ sind Marken von Anthropic PBC. GSAP, Google Fonts und weitere genannte Namen sind Marken ihrer jeweiligen Inhaber. Kurzfilm-Studio ist ein unabhängiges Community-Projekt, nicht mit diesen Unternehmen verbunden und kein offizielles Produkt von Anthropic.
