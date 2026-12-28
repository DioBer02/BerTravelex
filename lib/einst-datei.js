'use strict';
// Server-Einstellungen in einer eigenen Datei (ab v2.55.2, Umzug auf den eigenen Server): Auf einem Server mit systemd bekommt der
// Dienst über StateDirectory einen eigenen, dauerhaften Ordner ($STATE_DIRECTORY). Speicherort (WEBDAV_*) und Fahrzeug-Zugang
// (FAHRZEUG_*/RENAULT_*), die in der App gespeichert werden, liegen dort in einstellungen.json (nur für den Dienst lesbar, wie die
// .env-Datei) und werden beim Start über die Umgebungsvariablen gelegt. Bei Render gilt weiter lib/render-api.js, im
// Windows-Programm die Programm-Einstellungen.
// Regeln:
// - Es gilt immer die letzte Änderung: zu jeder Gruppe ist ein Fingerabdruck der .env-Werte vom Speichern vermerkt. Hat sich seitdem
//   einer davon geändert (auf dem Server eingetragen), gilt für die ganze Gruppe wieder die .env – nie Benutzername und Passwort mischen.
// - Ein neuer Speicherort ist bis zum ersten gelungenen Start nur auf Probe. Scheitert der Start, gilt wieder der vorherige (sonst
//   startete der Dienst endlos neu und die Einstellungen wären nicht mehr erreichbar). Ein bestätigter Speicherort wird bei einer
//   Störung nie verlassen – sonst entstünden zwei Datenstände.
// - EINST_APP=aus in der Umgebung: Datei nicht beachten (Notausgang), sie bleibt liegen.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GRUPPEN = {
  speicher: ['WEBDAV_URL', 'WEBDAV_USER', 'WEBDAV_PASSWORD', 'WEBDAV_DIR'],
  fahrzeug: ['FAHRZEUG_MARKE', 'FAHRZEUG_EMAIL', 'FAHRZEUG_PASSWORT', 'FAHRZEUG_VIN', 'FAHRZEUG_LAND', 'FAHRZEUG_SCHLUESSEL', 'FAHRZEUG_CLIENT_ID', 'FAHRZEUG_CLIENT_SECRET', 'FAHRZEUG_TOKEN',
    'RENAULT_EMAIL', 'RENAULT_PASSWORD', 'RENAULT_VIN', 'RENAULT_COUNTRY'],
};
const NAME = 'einstellungen.json', KOPIE = 'einstellungen.kopie.json';
const istObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const auswahl = (o, namen) => Object.fromEntries(namen.map((k) => [k, String(o[k] == null ? '' : o[k])]));

function einstDatei(env, log = console) {
  const ordner = String(env.STATE_DIRECTORY || '').split(':')[0];
  const an = !!ordner && path.isAbsolute(ordner) && env.BT_DESKTOP !== '1' && !env.RENDER_SERVICE_ID && !/^(aus|0|nein)$/i.test(String(env.EINST_APP || '').trim());
  const basis = {}; // Werte der .env, bevor die gespeicherten darübergelegt werden
  for (const [g, namen] of Object.entries(GRUPPEN)) basis[g] = auswahl(env, namen);
  let stand = { v: 1, salz: '', gruppen: {}, hinweis: null };

  const abdruck = (g) => crypto.createHmac('sha256', stand.salz).update(JSON.stringify(basis[g])).digest('hex');
  const gleichBasis = (g, werte) => GRUPPEN[g].every((k) => werte[k] === basis[g][k]);
  const gueltig = (d) => istObj(d) && d.v === 1 && typeof d.salz === 'string' && d.salz && istObj(d.gruppen)
    && Object.entries(d.gruppen).every(([g, x]) => GRUPPEN[g] && istObj(x) && istObj(x.werte) && typeof x.basis === 'string');

  function lesenDatei() {
    let da = false;
    for (const n of [NAME, KOPIE]) {
      let t; try { t = fs.readFileSync(path.join(ordner, n), 'utf8'); } catch (e) { if (e.code === 'ENOENT') continue; da = true; continue; }
      da = true;
      try { const d = JSON.parse(t); if (gueltig(d)) return d; } catch (e) { /* nächste Fassung */ }
    }
    // nie still mit der .env weiter: das könnte ein anderer Speicherort sein (zwei Datenstände)
    if (da) throw new Error('Die in der App gespeicherten Server-Einstellungen (' + path.join(ordner, NAME) + ') sind nicht lesbar. Mit EINST_APP=aus startet der Server ohne sie, nur mit den Werten der Umgebung.');
    return null;
  }
  function schreiben(neu) {
    const buf = Buffer.from(JSON.stringify(neu));
    for (const n of [NAME, KOPIE]) {
      const ziel = path.join(ordner, n), tmp = ziel + '.neu';
      fs.rmSync(tmp, { force: true });
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try { fs.writeFileSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, ziel);
    }
    stand = neu;
  }
  const kopie = () => JSON.parse(JSON.stringify(stand));

  // beim Start, vor allem anderen: gespeicherte Werte über die Umgebung legen
  function anwenden() {
    if (!an) return;
    const d = lesenDatei(); if (!d) return;
    stand = d;
    const weg = Object.keys(stand.gruppen).filter((g) => stand.gruppen[g].basis !== abdruck(g));
    if (weg.length) {
      const neu = kopie(); for (const g of weg) delete neu.gruppen[g];
      if (weg.includes('speicher')) neu.hinweis = null;
      stand = neu; // gilt auch, wenn das Schreiben scheitert
      try { schreiben(neu); } catch (e) { log.error('Server-Einstellungen: Datei nicht schreibbar (' + e.message + ')'); }
      log.log('Server-Einstellungen: auf dem Server geänderte Werte gelten (' + weg.join(', ') + '), die in der App gespeicherten sind abgelöst.');
    }
    for (const [g, x] of Object.entries(stand.gruppen)) for (const k of GRUPPEN[g]) { const v = String(x.werte[k] || ''); if (v) env[k] = v; else delete env[k]; }
    if (Object.keys(stand.gruppen).length) log.log('Server-Einstellungen aus der App: ' + Object.keys(stand.gruppen).join(', ') + (stand.gruppen.speicher && stand.gruppen.speicher.probe ? ' (Speicherort auf Probe)' : ''));
  }

  // ---- dieselbe Schnittstelle wie lib/render-api.js ----
  const bereit = () => an;
  // Werte, die nach einem Neustart gelten
  const lesen = async () => Object.assign({}, ...Object.keys(GRUPPEN).map((g) => (stand.gruppen[g] ? auswahl(stand.gruppen[g].werte, GRUPPEN[g]) : basis[g])));
  async function setzen(_env, werte) {
    const ist = await lesen(), neu = kopie();
    for (const k of Object.keys(werte)) if (!Object.values(GRUPPEN).some((n) => n.includes(k))) throw new Error('Ungültiger Name: ' + k);
    if (!neu.salz) { neu.salz = crypto.randomBytes(16).toString('hex'); stand.salz = neu.salz; }
    for (const [g, namen] of Object.entries(GRUPPEN)) {
      if (!namen.some((k) => k in werte)) continue;
      const w = auswahl(Object.assign({}, ist, werte), namen), alt = neu.gruppen[g];
      const x = { werte: w, basis: abdruck(g), at: new Date().toISOString() };
      if (g === 'speicher') { x.probe = true; x.vorher = alt ? (alt.probe ? alt.vorher || null : { werte: alt.werte, basis: alt.basis, at: alt.at }) : null; }
      if (g !== 'speicher' && gleichBasis(g, w)) delete neu.gruppen[g]; else neu.gruppen[g] = x;
    }
    neu.hinweis = null;
    try { schreiben(neu); } catch (e) { throw new Error('Die Einstellungen ließen sich auf dem Server nicht speichern (' + (e.code || e.message) + ').'); }
  }

  // ---- Speicherort auf Probe ----
  const probe = () => !!(an && stand.gruppen.speicher && stand.gruppen.speicher.probe);
  function bestaetigen() {
    if (!probe()) return;
    const neu = kopie(), x = neu.gruppen.speicher;
    if (gleichBasis('speicher', x.werte)) delete neu.gruppen.speicher; else { delete x.probe; delete x.vorher; }
    try { schreiben(neu); log.log('Server-Einstellungen: neuer Speicherort bestätigt.'); } catch (e) { log.error('Server-Einstellungen: Bestätigung nicht gespeichert (' + e.message + ')'); }
  }
  function verwerfen(grund) { // → true, wenn beim nächsten Start wieder der vorherige Speicherort gilt
    if (!probe()) return false;
    const neu = kopie(), v = neu.gruppen.speicher.vorher;
    if (v) neu.gruppen.speicher = v; else delete neu.gruppen.speicher;
    neu.hinweis = { text: 'Der Server konnte mit dem neuen Speicherort nicht starten (' + String(grund).slice(0, 300) + '). Es gilt wieder der vorherige.', at: new Date().toISOString() };
    try { schreiben(neu); return true; } catch (e) { log.error('Server-Einstellungen: Rückkehr zum vorherigen Speicherort nicht gespeichert (' + e.message + ')'); return false; }
  }
  const hinweis = () => (an && stand.hinweis && stand.hinweis.text) || '';
  return { an, anwenden, bereit, lesen, setzen, probe, bestaetigen, verwerfen, hinweis };
}
module.exports = { einstDatei, GRUPPEN };
