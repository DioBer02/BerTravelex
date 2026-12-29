'use strict';
// Server-Einstellungen in einer eigenen Datei (ab v2.55.2, Umzug auf den eigenen Server): Auf einem Server mit systemd bekommt der
// Dienst über StateDirectory einen eigenen, dauerhaften Ordner ($STATE_DIRECTORY). Speicherort (WEBDAV_*) und Fahrzeug-Zugang
// (FAHRZEUG_*/RENAULT_*), die in der App gespeichert werden, liegen dort in einstellungen.json (nur für den Dienst lesbar, wie die
// .env-Datei) und werden beim Start über die Umgebungsvariablen gelegt. Bei Render gilt weiter lib/render-api.js, im
// Windows-Programm die Programm-Einstellungen.
// Regeln:
// - Es gilt immer die letzte Änderung: zu jeder Gruppe ist ein Fingerabdruck der .env-Werte vermerkt. Hat sich seitdem einer davon
//   geändert (auf dem Server eingetragen), gilt für die ganze Gruppe die .env. Ausnahme Speicher: sind in der .env nur Benutzer/Passwort
//   neu (Adresse und Ordner gleich), wird nur die Anmeldung übernommen, der in der App gewählte Ort bleibt – sonst schaltete ein neues
//   Passwort still auf den alten Ordner zurück (zwei Datenstände).
// - Eine geänderte .env wird bei jedem Start neu gegen den Stand des letzten GELUNGENEN Starts bewertet und erst nach gelungenem Start
//   festgeschrieben (`bestaetigen`). Ein gescheiterter Start ändert daran nichts: Tippfehler in der .env lassen sich zurücknehmen oder
//   berichtigen, als wären sie nie passiert. Vermerkt wird nur, dass eine Anmeldung abgelehnt wurde (`abgelehnt`) – dann gilt die
//   bisherige; wird auch die abgelehnt, ist wieder die neue dran.
// - Ein in der App gewählter Speicherort ist bis zum ersten gelungenen Start auf Probe (`probe`, `vorher`). Scheitert der Start, gilt
//   wieder der vorherige (sonst startete der Dienst endlos neu und die Einstellungen wären nicht mehr erreichbar); lehnt der die
//   Anmeldung ab, kommt der verworfene (`verworfen`) noch einmal dran. Ist nur das Passwort neu, wird bei einer Störung weiter versucht.
//   Ein bestätigter Speicherort wird bei einer Störung nie verlassen – sonst entstünden zwei Datenstände.
// - speicherort.json (ohne Passwort) hält den Ort des letzten gelungenen Starts, auch mit EINST_APP=aus. Läuft der Server ohne Wechsel
//   in der App an einem anderen, zeigt die App immer beide Orte.
// - EINST_APP=aus in der Umgebung: einstellungen.json nicht beachten (Notausgang), sie bleibt liegen.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GRUPPEN = {
  speicher: ['WEBDAV_URL', 'WEBDAV_USER', 'WEBDAV_PASSWORD', 'WEBDAV_DIR'],
  fahrzeug: ['FAHRZEUG_MARKE', 'FAHRZEUG_EMAIL', 'FAHRZEUG_PASSWORT', 'FAHRZEUG_VIN', 'FAHRZEUG_LAND', 'FAHRZEUG_SCHLUESSEL', 'FAHRZEUG_CLIENT_ID', 'FAHRZEUG_CLIENT_SECRET', 'FAHRZEUG_TOKEN',
    'RENAULT_EMAIL', 'RENAULT_PASSWORD', 'RENAULT_VIN', 'RENAULT_COUNTRY'],
};
const NAME = 'einstellungen.json', KOPIE = 'einstellungen.kopie.json', ORT = 'speicherort.json';
const HINWEIS_MS = 30 * 86400000;
const istObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const auswahl = (o, namen) => Object.fromEntries(namen.map((k) => [k, String(o[k] == null ? '' : o[k])]));
const jetztIso = () => new Date().toISOString();
const klon = (o) => JSON.parse(JSON.stringify(o));

// Speicherort ohne Passwort, Standardwerte wie lib/backend.js; ohne Zugang = Ordner auf dem Server
const ort = (w) => (w.WEBDAV_USER && w.WEBDAV_PASSWORD
  ? { url: String(w.WEBDAV_URL || 'https://magentacloud.de/remote.php/webdav').replace(/\/+$/, ''), user: w.WEBDAV_USER, dir: w.WEBDAV_DIR || 'BerTravelex' } : { url: '', user: '', dir: '' });
const gleich = (a, b) => a.url === b.url && a.user === b.user && a.dir === b.dir;
const ortText = (o, mitUser) => { let h = ''; try { h = new URL(o.url).host; } catch (e) { /* ohne Adresse */ } return h ? h + (mitUser ? ', Benutzer ' + o.user : '') + ', Ordner ' + o.dir : 'Ordner auf dem Server'; };

function einstDatei(env, log = console) {
  const ordner = String(env.STATE_DIRECTORY || '').split(':')[0];
  const eigen = !!ordner && path.isAbsolute(ordner) && env.BT_DESKTOP !== '1' && !env.RENDER_SERVICE_ID; // eigener Server mit Dienst-Ordner
  const an = eigen && !/^(aus|0|nein)$/i.test(String(env.EINST_APP || '').trim());
  const basis = {}; // Werte der .env, bevor die gespeicherten darübergelegt werden
  for (const [g, namen] of Object.entries(GRUPPEN)) basis[g] = auswahl(env, namen);
  let stand = { v: 1, salz: '', gruppen: {}, hinweis: null }; // Inhalt der Datei
  // Womit dieser Prozess läuft. art: 'env' | 'app' | 'anmeldung' (Ort der App, Benutzer/Passwort neu aus der .env)
  const lauf = { art: 'env', werte: basis.speicher, gruppe: null, probe: false, abgeloest: null, weg: [] };
  let laeuft = false, gespeichert = false, festgeschrieben = false, ortFertig = false;
  let nachher = Object.assign({}, basis); // Werte, die nach einem Neustart gelten
  let ortStand = null; // speicherort.json: { ort, hinweis, n } – n zählt die gelungenen Starts
  let offen = null; // Hinweis, der sich nicht schreiben ließ
  const gemeldet = new Set();
  const fehler = (t) => { if (!gemeldet.has(t)) log.error(t); gemeldet.add(t); }; // wiederholte Versuche nicht jedes Mal melden

  const laeufe = () => (ortStand && ortStand.n) || 0;
  const mac = (v) => crypto.createHmac('sha256', stand.salz).update(JSON.stringify(v)).digest('hex');
  const abdruck = (g) => mac(basis[g]);
  const felder = () => Object.fromEntries(GRUPPEN.speicher.map((k) => [k, mac([k, basis.speicher[k]])]));
  const gleichBasis = (g, werte) => GRUPPEN[g].every((k) => werte[k] === basis[g][k]);
  const gueltig = (d) => istObj(d) && d.v === 1 && typeof d.salz === 'string' && d.salz && istObj(d.gruppen)
    && Object.entries(d.gruppen).every(([g, x]) => GRUPPEN[g] && istObj(x) && istObj(x.werte) && typeof x.basis === 'string');

  function lesenDatei() {
    let da = false;
    for (const n of [NAME, KOPIE]) {
      let t; try { t = fs.readFileSync(path.join(ordner, n), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') da = true; continue; }
      da = true;
      try { const d = JSON.parse(t); if (gueltig(d)) return d; } catch (e) { /* nächste Fassung */ }
    }
    // nie still mit der .env weiter: das könnte ein anderer Speicherort sein (zwei Datenstände)
    if (da) throw new Error('Die in der App gespeicherten Server-Einstellungen (' + path.join(ordner, NAME) + ') sind nicht lesbar. Mit EINST_APP=aus startet der Server ohne sie, nur mit den Werten der Umgebung. Achtung: Dort kann ein anderer, älterer Speicherort stehen – vorher WEBDAV_URL und WEBDAV_DIR prüfen.');
    return null;
  }
  function ablegen(namen, daten) { // erst alle Fassungen vollständig schreiben, dann umbenennen: ein Fehler heißt sicher „nichts geändert“
    const buf = Buffer.from(JSON.stringify(daten)), ziele = namen.map((n) => path.join(ordner, n));
    try {
      for (const z of ziele) {
        fs.rmSync(z + '.neu', { force: true });
        const fd = fs.openSync(z + '.neu', 'wx', 0o600);
        try { fs.writeFileSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      fs.renameSync(ziele[0] + '.neu', ziele[0]);
    } catch (e) { for (const z of ziele) try { fs.rmSync(z + '.neu', { force: true }); } catch (_) { /* bleibt liegen */ } throw e; }
    for (const z of ziele.slice(1)) try { fs.renameSync(z + '.neu', z); }
    catch (e) { log.error('Server-Einstellungen: Kopie nicht geschrieben (' + e.message + ')'); try { fs.rmSync(z, { force: true }); } catch (_) { /* veraltete Kopie bleibt */ } }
  }
  const schreiben = (neu) => { ablegen([NAME, KOPIE], neu); stand = neu; };

  // beim Start, vor allem anderen: gespeicherte Werte über die Umgebung legen. Schreibt nichts.
  function anwenden() {
    if (!eigen) return;
    try { const d = JSON.parse(fs.readFileSync(path.join(ordner, ORT), 'utf8')); if (istObj(d) && istObj(d.ort)) ortStand = d; } catch (e) { /* noch nie vermerkt */ }
    if (!an) return;
    const d = lesenDatei(); if (!d) return;
    stand = d;
    const wirk = {};
    for (const g of Object.keys(stand.gruppen)) if (g !== 'speicher') { if (stand.gruppen[g].basis === abdruck(g)) wirk[g] = stand.gruppen[g].werte; else lauf.weg.push(g); }
    const sp = stand.gruppen.speicher;
    if (sp) {
      const jetzt = abdruck('speicher'), b = basis.speicher, f = sp.felder || {}, neu = felder(), anders = (k) => f[k] !== neu[k];
      let art = 'app', werte = sp.werte;
      if (sp.basis !== jetzt) {
        if (anders('WEBDAV_URL') || anders('WEBDAV_DIR')) art = 'env';
        else if (b.WEBDAV_PASSWORD && (b.WEBDAV_USER || !anders('WEBDAV_USER')) && stand.abgelehnt !== jetzt) {
          art = 'anmeldung';
          werte = Object.assign({}, sp.werte, { WEBDAV_PASSWORD: b.WEBDAV_PASSWORD }, anders('WEBDAV_USER') ? { WEBDAV_USER: b.WEBDAV_USER } : {});
        }
      }
      if (art === 'env') { lauf.weg.push('speicher'); lauf.abgeloest = sp; } else { wirk.speicher = werte; Object.assign(lauf, { art, werte, gruppe: sp, probe: !!sp.probe }); }
    }
    if (lauf.weg.length) log.log('Server-Einstellungen: auf dem Server geänderte Werte gelten (' + lauf.weg.join(', ') + ').');
    if (lauf.art === 'anmeldung') log.log('Server-Einstellungen: neue Speicher-Anmeldung vom Server übernommen, der in der App gewählte Speicherort bleibt.');
    for (const [g, w] of Object.entries(wirk)) {
      nachher[g] = auswahl(w, GRUPPEN[g]);
      for (const k of GRUPPEN[g]) { const v = nachher[g][k]; if (v) env[k] = v; else delete env[k]; }
    }
    if (Object.keys(wirk).length) log.log('Server-Einstellungen aus der App: ' + Object.keys(wirk).join(', ') + (lauf.probe ? ' (Speicherort auf Probe)' : ''));
  }

  // Inhalt der Datei, wenn der Start dieses Prozesses gelungen ist
  function speicherGruppe() { // null = es gilt die .env
    if (lauf.art === 'env') return null;
    const g = lauf.gruppe, x = { werte: lauf.werte, basis: abdruck('speicher'), felder: felder(), at: g.at };
    // abgelehnte Anmeldung der .env: alten Fingerabdruck behalten, damit die nächste Änderung gegen den Stand davor bewertet wird
    if (lauf.art === 'app' && g.basis !== x.basis && stand.abgelehnt === x.basis) { x.basis = g.basis; x.felder = g.felder; }
    return x;
  }
  function gelungen() {
    const neu = klon(stand), x = speicherGruppe(), jetzt = abdruck('speicher');
    for (const g of lauf.weg) delete neu.gruppen[g];
    if (x && !gleichBasis('speicher', x.werte)) neu.gruppen.speicher = x; else delete neu.gruppen.speicher;
    delete neu.verworfen; if (neu.abgelehnt && (neu.abgelehnt !== jetzt || !neu.gruppen.speicher || neu.gruppen.speicher.basis === jetzt)) delete neu.abgelehnt;
    if (neu.hinweis && neu.hinweis.basis !== jetzt) neu.hinweis = null;
    return neu;
  }

  // ---- dieselbe Schnittstelle wie lib/render-api.js ----
  const bereit = () => an;
  // Werte, die nach einem Neustart gelten
  const lesen = async () => Object.assign({}, ...Object.values(nachher));
  async function setzen(_env, werte) { // nur aus dem laufenden Server, sein Start ist also gelungen
    for (const k of Object.keys(werte)) if (!Object.values(GRUPPEN).some((n) => n.includes(k))) throw new Error('Ungültiger Name: ' + k);
    if (!stand.salz) stand.salz = crypto.randomBytes(16).toString('hex');
    const neu = gespeichert ? klon(stand) : gelungen(), dann = Object.assign({}, nachher);
    for (const [g, namen] of Object.entries(GRUPPEN)) {
      const da = namen.filter((k) => k in werte); if (!da.length) continue;
      const w = Object.assign({}, nachher[g], auswahl(werte, da));
      if (g === 'speicher') {
        if (namen.every((k) => w[k] === nachher[g][k])) continue; // unverändert: nicht erneut auf Probe
        // zurück geht es immer zu dem Speicherort, mit dem dieser Prozess läuft (nicht zu einem nie gestarteten)
        neu.gruppen[g] = { werte: w, basis: abdruck(g), felder: felder(), at: jetztIso(), nach: laeufe(), probe: true, vorher: speicherGruppe() };
      } else if (gleichBasis(g, w)) delete neu.gruppen[g]; else neu.gruppen[g] = { werte: w, basis: abdruck(g), at: jetztIso() };
      dann[g] = w;
    }
    neu.hinweis = null; delete neu.verworfen;
    try { schreiben(neu); } catch (e) { throw new Error('Die Einstellungen ließen sich auf dem Server nicht speichern (' + (e.code || e.message) + ').'); }
    gespeichert = true; nachher = dann; offen = null;
    if (ortStand && ortStand.hinweis) { // im Fenster gesehen
      const o = Object.assign({}, ortStand, { hinweis: null });
      try { ablegen([ORT], o); ortStand = o; } catch (e) { /* der Hinweis bleibt eben stehen */ }
    }
  }

  // nach gelungenem Start und danach regelmäßig, bis alles geschrieben ist: diesen Stand festschreiben. Nach einem Speichern in der App
  // nicht mehr – der neue Speicherort ist erst dran, wenn ein Start mit ihm gelungen ist.
  function ortVermerken() {
    const o = ort(lauf.werte), h = (ortStand && ortStand.hinweis) || null, zuletzt = ortStand && ortStand.ort;
    const nie = lauf.abgeloest && lauf.abgeloest.probe ? ort(lauf.abgeloest.werte) : null; // in der App gewählt, Bestätigung nie geschrieben
    const vorher = nie && !gleich(nie, o) ? nie : zuletzt;
    let hinweis = h;
    if (lauf.art === 'app' && lauf.probe && lauf.gruppe.nach === laeufe()) hinweis = null; // eben in der App gewählt, seither lief nichts anderes
    else if (vorher && !gleich(vorher, o)) {
      const davor = [vorher === nie ? zuletzt : null, h && Date.now() - Date.parse(h.at) < HINWEIS_MS ? h.vorher : null].find((y) => y && !gleich(y, o) && !gleich(y, vorher)) || null;
      const u = [vorher, davor].some((y) => y && y.user !== o.user);
      hinweis = { text: 'Der Speicherort ist ein anderer als zuletzt (auf dem Server geändert). Jetzt: ' + ortText(o, u) + ' – vorher: ' + ortText(vorher, u) + (davor ? ', davor: ' + ortText(davor, u) : '') + '. Die dort eingetragenen Daten bleiben am jeweiligen Ort.', at: jetztIso(), vorher };
    }
    const neu = { ort: o, hinweis, n: laeufe() + 1 };
    try { ablegen([ORT], neu); ortStand = neu; } catch (e) { offen = hinweis; fehler('Server-Einstellungen: Speicherort nicht vermerkt (' + e.message + ')'); return; }
    offen = null; ortFertig = true;
  }
  function bestaetigen() {
    if (!eigen || gespeichert) return;
    laeuft = true;
    if (!ortFertig) ortVermerken();
    if (!an || festgeschrieben || !stand.salz) return;
    const neu = gelungen();
    if (JSON.stringify(neu) !== JSON.stringify(stand)) {
      try { schreiben(neu); } catch (e) { fehler('Server-Einstellungen: Bestätigung nicht gespeichert (' + e.message + ')'); return; }
      if (lauf.probe) log.log('Server-Einstellungen: neuer Speicherort bestätigt.');
    }
    festgeschrieben = true;
  }

  // Start gescheitert → Text fürs Protokoll, wenn beim nächsten Start etwas anderes versucht wird, sonst ''
  function verwerfen(grund, code) {
    if (!an || laeuft || !stand.salz) return '';
    const neu = klon(stand), sp = neu.gruppen.speicher || null, jetzt = abdruck('speicher'), nein = code === 'auth', warum = String(grund).slice(0, 300);
    const hin = (text) => ({ text, at: jetztIso(), basis: jetzt });
    let text;
    if (lauf.art === 'anmeldung') {
      if (!nein) return ''; // Störung: weiter versuchen
      neu.abgelehnt = jetzt; neu.hinweis = hin('Die auf dem Server eingetragene neue Speicher-Anmeldung wurde nicht angenommen: ' + warum + '. Es gilt weiter die bisherige (' + ortText(ort(sp.werte), true) + ').');
      text = 'Neue Speicher-Anmeldung aus der .env abgelehnt – beim nächsten Start gilt wieder die bisherige.';
    } else if (lauf.art === 'app' && lauf.probe) {
      const alt = sp.vorher ? sp.vorher.werte : basis.speicher, selber = gleich(ort(alt), ort(sp.werte)), u = ort(alt).user !== ort(sp.werte).user;
      if (selber && !nein) return ''; // nur neues Passwort + Störung: das alte ist meist schon ungültig
      if (sp.vorher) neu.gruppen.speicher = sp.vorher; else delete neu.gruppen.speicher;
      neu.hinweis = hin(selber ? 'Der Server konnte mit der neuen Speicher-Anmeldung nicht starten: ' + warum + '. Es gilt wieder die vorherige.'
        : 'Der Server konnte mit dem neuen Speicherort (' + ortText(ort(sp.werte), u) + ') nicht starten: ' + warum + '. Es gilt wieder der vorherige (' + ortText(ort(alt), u) + ').');
      delete sp.probe; delete sp.vorher; neu.verworfen = sp;
      text = 'Neuer Speicherort verworfen – beim nächsten Start gilt wieder der vorherige.';
    } else if (nein && neu.verworfen && neu.verworfen.basis === jetzt) { // der vorherige ist gekündigt o. Ä. → den neuen erneut versuchen
      neu.gruppen.speicher = Object.assign(neu.verworfen, { probe: true, vorher: sp });
      delete neu.verworfen; neu.hinweis = null;
      text = 'Der vorherige Speicherort lehnt die Anmeldung ab – beim nächsten Start wird der neue noch einmal versucht.';
    } else if (nein && lauf.art === 'app' && stand.abgelehnt === jetzt && lauf.gruppe.basis !== jetzt) {
      delete neu.abgelehnt; neu.hinweis = null;
      text = 'Auch die bisherige Speicher-Anmeldung wird abgelehnt – beim nächsten Start wird wieder die aus der .env versucht.';
    } else return '';
    try { schreiben(neu); return text; } catch (e) { log.error('Server-Einstellungen: Wechsel des Speicherorts nicht gespeichert (' + e.message + ')'); return ''; }
  }

  const probe = () => lauf.probe;
  // Start mit einem Speicherort aus der App gescheitert: die Einstellungen in der App sind dann nicht erreichbar
  const ausweg = () => (lauf.art !== 'env' ? 'Der Speicherort stammt aus den Server-Einstellungen der App (Ordner ' + (lauf.werte.WEBDAV_DIR || 'BerTravelex') + '), nicht aus der .env. Neues Passwort: WEBDAV_PASSWORD (bei anderem Konto auch WEBDAV_USER) in der .env ändern – Adresse und Ordner bleiben. Zurück zum Speicherort der .env: EINST_APP=aus eintragen – dort liegt ein anderer, älterer Datenstand.' : '');
  function hinweis() {
    const frisch = (h) => (h && h.text && !(Date.now() - Date.parse(h.at) > HINWEIS_MS) ? h : null);
    const o = frisch(offen) || frisch(ortStand && ortStand.hinweis);
    if (eigen && !an && [NAME, KOPIE].some((n) => fs.existsSync(path.join(ordner, n)))) return 'EINST_APP=aus: Die in der App gespeicherten Server-Einstellungen gelten nicht. Neue Eingaben landen im Speicherort der Umgebung (' + ortText(ort(basis.speicher)) + '); ohne EINST_APP gilt wieder der in der App gewählte.';
    const s = stand.hinweis && stand.hinweis.basis === abdruck('speicher') ? frisch(stand.hinweis) : null;
    const beide = [s, o].filter(Boolean).sort((a, b) => (a.at < b.at ? 1 : -1));
    return beide.length ? beide[0].text : '';
  }
  return { an, eigen, anwenden, bereit, lesen, setzen, probe, bestaetigen, verwerfen, ausweg, hinweis };
}
module.exports = { einstDatei, GRUPPEN };
