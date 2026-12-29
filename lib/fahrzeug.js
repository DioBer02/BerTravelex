'use strict';
// km-Stand vom Fahrzeughersteller (ab v2.42, Wunsch des Nutzers: „als Fahrzeughersteller sollen Ford, Mercedes, Opel usw.
// ausgewählt werden können“). Jede Marke ist ein eigenes Modul mit derselben Schnittstelle:
//   readOdometer(conf, cache, opts) → { km, reportedAt, parkedAt, cache }
// Fehler tragen die Merker von RenaultError: badLogin (Anmeldung abgelehnt), falsch (Passwort/Schlüssel sicher falsch –
// kein weiterer Versuch, bis die Zugangsdaten geändert sind), temporary (später erneut), expired, notConfigured.
// Browser-Anmeldung (OAuth) erledigt das Windows-Programm über `browser` der Marke; der Server bekommt nur das Token
// (FAHRZEUG_TOKEN) und merkt sich erneuerte Tokens verschlüsselt in secrets.enc (cache).

const DESK = () => process.env.BT_DESKTOP === '1';

const { FahrzeugError } = require('./marken/gemeinsam');

// felder: was die Marke braucht. email/passwort, schluessel (API-Schlüssel), clientId/clientSecret, token (Browser-Anmeldung)
// browser: 'geraet' (Code im Browser bestätigen, BMW) oder 'code' (Anmeldefenster mit Weiterleitung) – nur im Windows-Programm
const MARKEN = {
  renault: { name: 'Renault', modul: './renault.js', felder: ['email', 'passwort'], land: true, hinweis: 'Zugang der My-Renault-App.' },
  skoda: { name: 'Škoda', modul: './marken/skoda.js', felder: ['schluessel', 'vin'], hinweis: 'Offizielle Škoda-Schnittstelle: in der MyŠkoda-App unter Profil → Smart Home einen API-Schlüssel für dieses Auto erzeugen.' },
  bmw: { name: 'BMW / MINI', modul: './marken/bmw.js', felder: ['clientId', 'vin', 'token'], browser: 'geraet', hinweis: 'Offizielle BMW-CarData-Schnittstelle: im MyBMW-Portal (Fahrzeug → BMW CarData → CARDATA API) eine Client-ID erzeugen und „Zugriff auf CarData API anfordern“. Die Anmeldung gilt 14 Tage ohne Abruf.' },
  ford: { name: 'Ford', modul: './marken/ford.js', felder: ['clientId', 'clientSecret', 'token'], browser: 'code', hinweis: 'Offizielle FordConnect-Query-Schnittstelle: auf developer.ford.com (EU) eine App „for personal use“ anlegen; als Redirect-URL die unten angezeigte Adresse eintragen. Danach ca. 2 Stunden warten.' },
  volvo: { name: 'Volvo', modul: './marken/volvo.js', felder: ['clientId', 'clientSecret', 'schluessel', 'token'], browser: 'code', hinweis: 'Offizielle Volvo-Schnittstelle: auf developer.volvocars.com eine App anlegen und veröffentlichen (Scopes vehicle_relation, odometer_status; Redirect-URL wie unten). Beim Anmelden „Remember me“ ankreuzen – hält bis ca. 3 Monate.' },
  toyota: { name: 'Toyota', modul: './marken/toyota.js', felder: ['email', 'passwort'], beta: true, hinweis: 'Zugang der MyToyota-App (inoffiziell – Toyota ändert die Schnittstelle immer wieder). Konto mit E-Mail und Passwort, nicht Google/Apple.' },
  lexus: { name: 'Lexus', modul: './marken/toyota.js', felder: ['email', 'passwort'], beta: true, hinweis: 'Zugang der Lexus-Link-App (inoffiziell, wie Toyota). Konto mit E-Mail und Passwort, nicht Google/Apple.' },
  mercedes: { name: 'Mercedes-Benz', modul: './marken/mercedes.js', felder: ['email', 'passwort'], beta: true, hinweis: 'Zugang der Mercedes-me-App (inoffiziell). Zwei-Faktor-Anmeldung muss aus sein – am besten ein eigenes Konto nur für das Programm, für das das Auto freigegeben ist.' },
  opel: { name: 'Opel', modul: './marken/opel.js', teil: 'opel', felder: ['token'], browser: 'code', beta: true, nurProgramm: true, hinweis: 'Zugang der App „MyOpel“ (inoffiziell; nicht „MyOpel 2.0“). Anmeldung im Fenster mit den Daten der App.' },
  peugeot: { name: 'Peugeot', modul: './marken/opel.js', teil: 'peugeot', felder: ['token'], browser: 'code', beta: true, nurProgramm: true, hinweis: 'Zugang der App „MyPeugeot“ (inoffiziell).' },
  citroen: { name: 'Citroën', modul: './marken/opel.js', teil: 'citroen', felder: ['token'], browser: 'code', beta: true, nurProgramm: true, hinweis: 'Zugang der App „MyCitroën“ (inoffiziell).' },
  ds: { name: 'DS', modul: './marken/opel.js', teil: 'ds', felder: ['token'], browser: 'code', beta: true, nurProgramm: true, hinweis: 'Zugang der App „MyDS“ (inoffiziell).' },
};

const MARKEN_LISTE = () => Object.entries(MARKEN).map(([k, m]) => ({ k, name: m.name, beta: !!m.beta, felder: m.felder.slice(), browser: m.browser || null, land: !!m.land, nurProgramm: !!m.nurProgramm, hinweis: m.hinweis || '' }));
const marke = (k) => MARKEN[k] || null;
const modul = (k) => { const m = marke(k); if (!m) return null; const x = require(m.modul); return m.teil ? x[m.teil] : x; };
const name = (k) => (marke(k) ? marke(k).name : 'Fahrzeug'); // unbekannte Marke: nicht „Renault“ anzeigen

// Einstellungen aus der Umgebung: FAHRZEUG_* (ab v2.42), für Renault weiter RENAULT_* (Webversion bei Render)
function konfig(env) {
  const k = String(env.FAHRZEUG_MARKE || 'renault').trim().toLowerCase();
  const g = (n, alt) => String(env['FAHRZEUG_' + n] || (k === 'renault' && alt ? env['RENAULT_' + alt] : '') || '').trim();
  return {
    marke: k, // unbekannte Marke bleibt stehen → konfiguriert() = false mit Meldung
    email: g('EMAIL', 'EMAIL'), password: String(env.FAHRZEUG_PASSWORT || (k === 'renault' ? env.RENAULT_PASSWORD : '') || ''),
    vin: g('VIN', 'VIN').toUpperCase(), country: (g('LAND', 'COUNTRY') || 'DE').toUpperCase(),
    key: g('SCHLUESSEL'), clientId: g('CLIENT_ID'), clientSecret: String(env.FAHRZEUG_CLIENT_SECRET || ''), token: String(env.FAHRZEUG_TOKEN || ''),
  };
}
const FELD = { email: 'email', passwort: 'password', schluessel: 'key', clientId: 'clientId', clientSecret: 'clientSecret', token: 'token', vin: 'vin' };
function fehlt(conf) {
  const m = marke(conf.marke);
  if (!m) return ['marke'];
  return m.felder.filter((f) => !conf[FELD[f]]);
}
const konfiguriert = (conf) => !!marke(conf.marke) && fehlt(conf).length === 0;
// Wechseln die Zugangsdaten, gilt ein gemerkter Fehler/Token nicht mehr
const schluesselText = (conf) => [conf.marke, conf.email, conf.password, conf.key, conf.clientId, conf.clientSecret, conf.token].map(String).join('\0');

async function readOdometer(conf, cache = {}, opts = {}) {
  const m = marke(conf.marke);
  if (!m) throw new FahrzeugError('Unbekannter Fahrzeughersteller „' + conf.marke + '“.', { notConfigured: true });
  if (fehlt(conf).length) throw new FahrzeugError('Für den km-Stand fehlt der Zugang zu ' + m.name + (DESK() ? ' (Programm-Einstellungen).' : ' (⚙ Server-Einstellungen).'), { notConfigured: true });
  const out = await modul(conf.marke).readOdometer(conf, cache || {}, opts || {});
  if (!out || typeof out.km !== 'number' || !isFinite(out.km) || out.km < 0) throw new FahrzeugError(m.name + ': Antwort enthält keinen Kilometerstand.');
  return Object.assign({ reportedAt: null, parkedAt: null }, out, { km: Math.round(out.km) });
}

module.exports = { MARKEN, MARKEN_LISTE, marke, modul, name, konfig, konfiguriert, fehlt, schluesselText, readOdometer, FahrzeugError };
