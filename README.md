# leoBerService24 (bis v2.72: leoBerTravelex)

Reisekostenabrechnung wie die Excel-Vorlage – am PC und am Handy, auch offline (iPhone: „Zum Home-Bildschirm“).
Belegscanner, Urlaub-Import und automatischer km-Stand vom Renault (05:00 = Tacho Anfang, 23:59 = Tacho Ende).

## Starten

```
npm start            # http://localhost:3000, Daten im Ordner ./data
npm run build        # public/index.html aus src/ bauen
npm test             # alle Prüfungen
```

## Render (Einstellungen → Environment)

| Variable | Bedeutung |
|---|---|
| `APP_PASSWORD` | Passwort für die Anmeldung |
| `WEBDAV_URL`, `WEBDAV_USER`, `WEBDAV_PASSWORD`, `WEBDAV_DIR` | Speicher in der MagentaCLOUD (Ordner `BerTravelex`) |
| `ANTHROPIC_API_KEY` | Belege lesen (Scanner) |
| `RENAULT_EMAIL`, `RENAULT_PASSWORD`, optional `RENAULT_VIN` | km-Stand aus dem Renault-Konto |

Die Aufgabe „Server wecken“ (`.github/workflows/wecken.yml`) weckt den kostenlosen Server vor 05:00 und 23:59.
