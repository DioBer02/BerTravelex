'use strict';
// Server-Einstellungen in einer eigenen Datei (ab v2.55.2, Umzug auf den eigenen Server): Auf einem Server mit systemd bekommt der
// Dienst über StateDirectory einen eigenen, dauerhaften Ordner ($STATE_DIRECTORY). Speicherort (WEBDAV_*) und Fahrzeug-Zugang
// (FAHRZEUG_*/RENAULT_*), die in der App gespeichert werden, liegen dort in einstellungen.json (nur für den Dienst lesbar, wie die
// .env-Datei) und werden beim Start über die Umgebungsvariablen gelegt. Bei Render gilt weiter lib/render-api.js, im
// Windows-Programm die Programm-Einstellungen.
// Regeln:
// - Es gilt immer die letzte Änderung: zu jeder Gruppe ist ein Fingerabdruck der .env-Werte vom Speichern vermerkt. Hat sich seitdem
//   einer davon geändert (auf dem Server eingetragen), gilt für die ganze Gruppe wieder die .env.
//   Ausnahme Speicher: sind in der .env nur Benutzer/Passwort neu (Adresse und Ordner gleich), wird nur die Anmeldung übernommen und
//   der in der App gewählte Ort bleibt – sonst schaltete ein neues Passwort still auf den alten Ordner zurück (zwei Datenstände).
// - Ein neuer Speicherort ist bis zum ersten gelungenen Start nur auf Probe. Scheitert der Start, gilt wieder der vorherige (sonst
//   startete der Dienst endlos neu und die Einstellungen wären nicht mehr erreichbar). Ist nur das Passwort neu (gleicher Ort), wird
//   bei einer Störung weiter versucht statt zum womöglich ungültigen alten Passwort zurückzukehren. Lehnt der vorherige Speicher die
//   Anmeldung ab, kommt der verworfene noch einmal dran. Ein bestätigter Speicherort wird bei einer Störung nie verlassen – sonst
//   entstünden zwei Datenstände.
// - Der zuletzt wirklich benutzte Speicherort steht in `zuletzt`. Startet der Server ohne Wechsel in der App an einem anderen, gibt es
//   immer einen Hinweis mit beiden Orten. Durch die .env abgelöste Einstellungen bleiben (`abgeloest`), bis der Ort der .env einmal
//   gelaufen ist: ein zurückgenommener Tippfehler stellt den Stand von vorher wieder her.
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
  const eigen = !!ordner && path.isAbsolute(ordner) && env.BT_DESKTOP !== '1' && !env.RENDER_SERVICE_ID; // eigener Server mit Dienst-Ordner
  const an = eigen && !/^(aus|0|nein)$/i.test(String(env.EINST_APP || '').trim());
  const basis = {}; // Werte der .env, bevor die gespeicherten darübergelegt werden
  for (const [g, namen] of Object.entries(GRUPPEN)) basis[g] = auswahl(env, namen);
  let stand = { v: 1, salz: '', gruppen: {}, hinweis: null };
  let start = null, laeuft = false; // Kennung (at) des Speicherorts, mit dem dieser Prozess gestartet ist; laeuft = Start gelungen

  const mac = (v) => crypto.createHmac('sha256', stand.salz).update(JSON.stringify(v)).digest('hex');
  const abdruck = (g) => mac(basis[g]);
  const felder = () => Object.fromEntries(GRUPPEN.speicher.map((k) => [k, mac([k, basis.speicher[k]])]));
  const ordnerName = (w) => w.WEBDAV_DIR || 'BerTravelex';
  // Speicherort ohne Passwort, Standardwerte wie lib/backend.js; ohne Zugang = Ordner auf dem Server
  const ort = (w) => (w.WEBDAV_USER && w.WEBDAV_PASSWORD
    ? { url: String(w.WEBDAV_URL || 'https://magentacloud.de/remote.php/webdav').replace(/\/+$/, ''), user: w.WEBDAV_USER, dir: ordnerName(w) } : { url: '', user: '', dir: '' });
  const gleich = (a, b) => a.url === b.url && a.user === b.user && a.dir === b.dir;
  const ortText = (o, mitUser) => { let h = ''; try { h = new URL(o.url).host; } catch (e) { /* ohne Adresse */ } return h ? h + (mitUser ? ', Benutzer ' + o.user : '') + ', Ordner ' + o.dir : 'Ordner auf dem Server'; };
  const gilt = (s) => (s.gruppen.speicher ? s.gruppen.speicher.werte : basis.speicher);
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
    if (da) throw new Error('Die in der App gespeicherten Server-Einstellungen (' + path.join(ordner, NAME) + ') sind nicht lesbar. Mit EINST_APP=aus startet der Server ohne sie, nur mit den Werten der Umgebung. Achtung: Dort kann ein anderer, älterer Speicherort stehen – vorher WEBDAV_URL und WEBDAV_DIR prüfen.');
    return null;
  }
  function schreiben(neu) {
    const buf = Buffer.from(JSON.stringify(neu)), ziel = path.join(ordner, NAME), kop = path.join(ordner, KOPIE);
    // erst beide Fassungen vollständig schreiben, dann umbenennen: ein gemeldeter Fehler heißt sicher „nichts geändert“
    try {
      for (const z of [ziel, kop]) {
        fs.rmSync(z + '.neu', { force: true });
        const fd = fs.openSync(z + '.neu', 'wx', 0o600);
        try { fs.writeFileSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      fs.renameSync(ziel + '.neu', ziel);
    } catch (e) { for (const z of [ziel, kop]) try { fs.rmSync(z + '.neu', { force: true }); } catch (_) { /* bleibt liegen */ } throw e; }
    stand = neu; // ab hier gilt der neue Stand
    try { fs.renameSync(kop + '.neu', kop); }
    catch (e) { log.error('Server-Einstellungen: Kopie nicht geschrieben (' + e.message + ')'); try { fs.rmSync(kop, { force: true }); } catch (_) { /* veraltete Kopie bleibt */ } }
  }
  const kopie = () => JSON.parse(JSON.stringify(stand));

  // beim Start, vor allem anderen: gespeicherte Werte über die Umgebung legen
  function anwenden() {
    if (!an) return;
    const d = lesenDatei(); if (!d) return;
    stand = d;
    const neu = kopie(), jetzt = abdruck('speicher');
    if (neu.hinweis && neu.hinweis.basis && neu.hinweis.basis !== jetzt) neu.hinweis = null; // „verworfen“ gilt nur für diesen Stand der .env
    if (neu.verworfen && neu.verworfen.basis !== jetzt) delete neu.verworfen;
    if (neu.abgeloest && !neu.gruppen.speicher && neu.abgeloest.basis === jetzt) { neu.gruppen.speicher = neu.abgeloest; delete neu.abgeloest; }
    const sp = neu.gruppen.speicher;
    if (sp && sp.basis !== jetzt && sp.felder) {
      const f = felder(), b = basis.speicher, anders = (k) => sp.felder[k] !== f[k];
      if (!anders('WEBDAV_URL') && !anders('WEBDAV_DIR')) { // nur die Anmeldung ist neu → der Ort der App bleibt
        if (b.WEBDAV_USER && b.WEBDAV_PASSWORD) {
          // auf Probe: lehnt der Speicher sie ab, gilt wieder die bisherige (sonst wäre deren Passwort verloren)
          if (!sp.probe) { sp.vorher = { werte: Object.assign({}, sp.werte), basis: jetzt, felder: f, at: sp.at }; sp.probe = true; sp.env = true; }
          if (anders('WEBDAV_USER')) sp.werte.WEBDAV_USER = b.WEBDAV_USER;
          sp.werte.WEBDAV_PASSWORD = b.WEBDAV_PASSWORD; sp.at = new Date().toISOString() + '-' + crypto.randomBytes(3).toString('hex');
          log.log('Server-Einstellungen: neue Speicher-Anmeldung vom Server übernommen, der in der App gewählte Speicherort bleibt.');
        }
        sp.basis = jetzt; sp.felder = f;
        if (sp.vorher && sp.vorher.basis) { sp.vorher.basis = jetzt; sp.vorher.felder = f; }
      }
    }
    const weg = Object.keys(neu.gruppen).filter((g) => neu.gruppen[g].basis !== abdruck(g));
    for (const g of weg) { if (g === 'speicher') neu.abgeloest = neu.gruppen[g]; delete neu.gruppen[g]; }
    if (weg.length) log.log('Server-Einstellungen: auf dem Server geänderte Werte gelten (' + weg.join(', ') + '), die in der App gespeicherten sind abgelöst.');
    // anderer Ort als zuletzt benutzt, ohne dass er in der App gewählt wurde → Hinweis mit beiden Orten
    const x = neu.gruppen.speicher, o = ort(gilt(neu)), h = neu.hinweis;
    if (neu.zuletzt && !gleich(o, neu.zuletzt) && !(x && x.probe && !x.env)) {
      const davor = h && h.vorher && !h.offen && !gleich(h.vorher, o) && !gleich(h.vorher, neu.zuletzt) ? h.vorher : (h && h.offen && h.davor) || null;
      const u = [neu.zuletzt, davor].some((y) => y && y.user !== o.user);
      neu.hinweis = { text: 'Der Speicherort wurde auf dem Server geändert. Jetzt: ' + ortText(o, u) + ' – vorher: ' + ortText(neu.zuletzt, u) + (davor ? ', davor: ' + ortText(davor, u) : '') + '. Die bisherigen Daten liegen am vorherigen Ort.',
        at: h && h.offen ? h.at : new Date().toISOString(), offen: true, vorher: neu.zuletzt, davor };
    } else if (h && h.offen) neu.hinweis = null; // der andere Ort ist nie gelaufen
    if (JSON.stringify(neu) !== JSON.stringify(stand)) {
      stand = neu; // gilt auch, wenn das Schreiben scheitert
      try { schreiben(neu); } catch (e) { log.error('Server-Einstellungen: Datei nicht schreibbar (' + e.message + ')'); }
    }
    start = stand.gruppen.speicher ? stand.gruppen.speicher.at : null;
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
      const x = { werte: w, basis: abdruck(g), at: new Date().toISOString() + '-' + crypto.randomBytes(3).toString('hex') };
      if (g === 'speicher') {
        if (alt ? namen.every((k) => w[k] === alt.werte[k]) : gleichBasis(g, w)) continue; // unverändert: nicht erneut auf Probe
        // zurück geht es immer zu dem Speicherort, der wirklich in Betrieb war (nicht zu einem nie gestarteten)
        const benutzt = alt && (!alt.probe || (laeuft && alt.at === start));
        x.felder = felder(); x.probe = true; x.vorher = benutzt ? { werte: alt.werte, basis: alt.basis, felder: alt.felder, at: alt.at } : (alt && alt.vorher) || null;
      }
      if (g !== 'speicher' && gleichBasis(g, w)) delete neu.gruppen[g]; else neu.gruppen[g] = x;
    }
    neu.hinweis = null; delete neu.verworfen; delete neu.abgeloest;
    if (laeuft && !neu.zuletzt) neu.zuletzt = ort(env); // damit läuft dieser Prozess
    try { schreiben(neu); } catch (e) { throw new Error('Die Einstellungen ließen sich auf dem Server nicht speichern (' + (e.code || e.message) + ').'); }
  }

  // ---- Speicherort auf Probe ----
  const probe = () => !!(an && stand.gruppen.speicher && stand.gruppen.speicher.probe);
  // nach gelungenem Start und danach regelmäßig (falls sich die Bestätigung nicht schreiben ließ); nur der Speicherort, mit dem
  // dieser Prozess läuft – ein eben erst gespeicherter bleibt auf Probe
  function bestaetigen() {
    if (!an) return;
    laeuft = true;
    if (!stand.salz || (stand.gruppen.speicher ? stand.gruppen.speicher.at : null) !== start) return;
    const neu = kopie(), x = neu.gruppen.speicher, neuerOrt = !!(x && x.probe);
    neu.zuletzt = ort(gilt(neu));
    if (x && gleichBasis('speicher', x.werte)) delete neu.gruppen.speicher; else if (x) { delete x.probe; delete x.vorher; delete x.env; }
    delete neu.verworfen; delete neu.abgeloest; if (neu.hinweis) delete neu.hinweis.offen;
    if (JSON.stringify(neu) === JSON.stringify(stand)) return;
    try { schreiben(neu); start = neu.gruppen.speicher ? neu.gruppen.speicher.at : null; if (neuerOrt) log.log('Server-Einstellungen: neuer Speicherort bestätigt.'); }
    catch (e) { log.error('Server-Einstellungen: Bestätigung nicht gespeichert (' + e.message + ')'); }
  }
  // Start gescheitert → Text fürs Protokoll, wenn beim nächsten Start ein anderer Speicherort gilt, sonst ''
  function verwerfen(grund, code) {
    if (!an) return '';
    const neu = kopie(), x = neu.gruppen.speicher;
    let text;
    if (probe()) {
      const v = x.vorher, alt = v ? v.werte : basis.speicher;
      const selber = gleich(ort(alt), ort(x.werte));
      if ((selber || x.env) && code !== 'auth') return ''; // nur neue Anmeldung + Störung: weiter versuchen
      const u = ort(alt).user !== ort(x.werte).user, grundText = String(grund).slice(0, 300);
      if (v) neu.gruppen.speicher = v; else delete neu.gruppen.speicher;
      neu.hinweis = { text: (selber || x.env ? 'Der Server konnte mit der neuen Speicher-Anmeldung nicht starten: ' + grundText + '. Es gilt wieder die vorherige (' + ortText(ort(alt), u) + ').'
        : 'Der Server konnte mit dem neuen Speicherort (' + ortText(ort(x.werte), u) + ') nicht starten: ' + grundText + '. Es gilt wieder der vorherige (' + ortText(ort(alt), u) + ').'), at: new Date().toISOString(), basis: abdruck('speicher') };
      delete x.probe; delete x.vorher; neu.verworfen = x;
      text = 'Neuer Speicherort verworfen – beim nächsten Start gilt wieder der vorherige.';
    } else if (neu.verworfen && code === 'auth') { // der vorherige lehnt die Anmeldung ab (gekündigt, Passwort alt) → den neuen erneut versuchen
      neu.gruppen.speicher = Object.assign(neu.verworfen, { probe: true, vorher: x || null });
      delete neu.verworfen; neu.hinweis = null;
      text = 'Der vorherige Speicherort lehnt die Anmeldung ab – beim nächsten Start wird der neue noch einmal versucht.';
    } else return '';
    try { schreiben(neu); return text; } catch (e) { log.error('Server-Einstellungen: Wechsel des Speicherorts nicht gespeichert (' + e.message + ')'); return ''; }
  }
  // Start mit einem bestätigten Speicherort aus der App gescheitert: die Einstellungen in der App sind dann nicht erreichbar
  const ausweg = () => (an && stand.gruppen.speicher ? 'Der Speicherort stammt aus den Server-Einstellungen der App (Ordner ' + ordnerName(stand.gruppen.speicher.werte) + '), nicht aus der .env. Neues Passwort: WEBDAV_PASSWORD in der .env ändern – Adresse und Ordner bleiben. Zurück zum Speicherort der .env: EINST_APP=aus eintragen – dort liegt ein anderer, älterer Datenstand.' : '');
  const HINWEIS_MS = 30 * 86400000;
  function hinweis() {
    if (eigen && !an) return [NAME, KOPIE].some((n) => fs.existsSync(path.join(ordner, n))) ? 'EINST_APP=aus: Die in der App gespeicherten Server-Einstellungen gelten nicht. Neue Eingaben landen im Speicherort der Umgebung (' + ortText(ort(basis.speicher)) + '); ohne EINST_APP gilt wieder der in der App gewählte.' : '';
    const h = an && stand.hinweis; return h && h.text && !(Date.now() - Date.parse(h.at) > HINWEIS_MS) ? h.text : '';
  }
  return { an, eigen, anwenden, bereit, lesen, setzen, probe, bestaetigen, verwerfen, ausweg, hinweis };
}
module.exports = { einstDatei, GRUPPEN };
