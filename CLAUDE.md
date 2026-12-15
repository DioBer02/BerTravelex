# BerTravelex – Hinweise für die Weiterentwicklung

- Antworten immer auf Deutsch.
- Name in der Oberfläche: „leoBerTravelex“ („leo“ türkis #0f8a7a, „Ber“ indigo #4338ca, „TravelEx“ (großes E, ab v1.4) orange #ea580c in Handschrift Dancing Script (Teilmenge `scripts/dancing-travelex.woff2`, eingebettet als „BT Script“ in style.css und login.html; neue Buchstaben → mit pyftsubset neu schneiden), Versions-Kästchen, darunter „supported by DioMar“). Repository und Server heißen BerTravelex.
- Quelle der Oberfläche ist `src/` (app.js, style.css, engine.js, model.js, render.js, pdf.js, xlsx.js, scan.js, urlaub.js, template.json, Schriften). `npm run build` (= `python3 scripts/build_app.py`) erzeugt daraus `public/index.html` (Server-Fassung mit `shim.js`, Manifest, Service Worker) und setzt die Version aus package.json ins Logo (auch in `public/login.html`).
- Dieselbe Oberfläche läuft als claude.ai-Artefakt (https://claude.ai/artifact/XTPQbYnyGRsKosMorZwqdp): `python3 scripts/build_app.py --artifact <datei.html>` und dann veröffentlichen. Änderungen an der Oberfläche dort und hier gleich halten.
- Die Oberfläche spricht nur über `window.claude.use('db'|'user'|'sample'|'downloads')` mit der Außenwelt; `public/shim.js` bildet das auf den Server ab (`/api/sync`, `/api/ops`, `/api/beleg/…`, `/api/sample`) und hält offline Spiegel + Warteschlange in der IndexedDB `bertravelex` (Warteschlange zusätzlich sofort im localStorage `bt-warteschlange`). `public/sw.js` speichert die App für den Offline-Start (bei Änderungen an `public/` `SHELL` hochzählen).
- Server ohne Zusatzpakete (Node ≥ 20): `server.js`, `lib/store.js` (Sammlungen `db/<name>.json`, ETag-sichere Schreibvorgänge, tägliche Sicherung), `lib/backend.js` (WebDAV/MagentaCLOUD oder lokaler Ordner `DATA_DIR`), `lib/renault.js` (Gigya + Kamereon → km-Stand), `lib/zeitplan.js` (deutsche Zeit, Fenster 05:00 = Tacho Anfang, 23:59 = Tacho Ende).
- km-Stand vom Renault: Eingaben des Nutzers haben immer Vorrang, Tage ohne km bleiben leer (wie Excel). Falsche Zugangsdaten → kein weiterer Versuch, bis sie geändert sind (sonst sperrt Renault das Konto).
- Ausdrucke müssen zu 100 % wie der Excel-Ausdruck aussehen (pdf.js mit Liberation Sans = Arial-Maße).
- Zugangsdaten (APP_PASSWORD, WEBDAV_*, ANTHROPIC_API_KEY, RENAULT_*) nur als Umgebungsvariablen bei Render, nie ins Repository. Keine echten Abrechnungen, Belege, Namen, Kennzeichen oder Orte ins Repository oder ins Artefakt (build_app.py prüft das).
- Versionsnummer: bei jeder neuen Version in package.json erhöhen (1.3 → 1.4 … → 1.10, danach 2.0 …), dann `npm run build`.
- Tests: `npm test` (Server mit lokalem Ordner, nachgebauter Renault-Server, Playwright: Anmeldung, zwei Geräte, offline, Belege, km-Stand).
- Änderungen immer selbst committen und auf GitHub (DioBer02/BerTravelex) hochladen; Push auf `main` → Render baut neu.
- App-Symbole: `node scripts/symbol-bauen.js`, danach `iconVersion` in package.json erhöhen und `npm run build`.
- Windows-Fassung erst ganz am Schluss (Wunsch des Nutzers); bis dahin nur die Webversion weiterentwickeln.
- Claude-Code-Sitzungen dürfen keine GitHub-Releases anlegen.
