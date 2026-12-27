'use strict';
// leoBerTravelex für Windows (ab v2.41, Wunsch des Nutzers): eigenständiges Programm, das den Server von BerTravelex
// (server.js, lib/, public/) lokal auf diesem Rechner startet (nur 127.0.0.1) und die Oberfläche in einem eigenen Fenster zeigt.
// Einstellungen im Programm (nie im Repository): Speicherort der Daten (Ordner – z. B. Google Drive, OneDrive, Dropbox für
// Desktop – oder WebDAV wie MagentaCLOUD/Nextcloud), Renault-Zugang für den km-Stand, optional Kalender-Adresse und
// Claude-Schlüssel für den Belegleser. Zugangsdaten verschlüsselt mit Windows (safeStorage/DPAPI) in %APPDATA%\leoBerTravelex.
// Das Programm läuft nach dem Schließen neben der Uhr weiter (05:00-Ablesung); war der PC aus, holt der Server den
// Morgenstand beim nächsten Start nach (wie online, „Morgenstand nachholen“).
const { app, BrowserWindow, Tray, Menu, nativeImage, shell, ipcMain, dialog, safeStorage, screen, session, Notification, clipboard, powerMonitor } = require('electron');
const kontextmenue = require('./kontextmenue');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const crypto = require('crypto');
const { fork } = require('child_process');

const AUMID = 'de.diomar.bertravelex';
process.env.BT_DESKTOP = '1'; // Texte von lib/renault.js („Verbindung prüfen“) wie im Programm
const WIN = process.platform === 'win32';
const TEST = process.argv.includes('--test');
app.setName('leoBerTravelex');
if (TEST && process.env.BT_USERDATA) app.setPath('userData', process.env.BT_USERDATA);
const UD = app.getPath('userData');
const BILD = (n) => path.join(__dirname, 'bilder', n);
// Server: im fertigen Programm unter resources/server, beim Entwickeln das Repository selbst
const SERVER_DIR = app.isPackaged ? path.join(process.resourcesPath, 'server') : path.join(__dirname, '..');
const VERSION = (() => { try { return require(path.join(SERVER_DIR, 'package.json')).version; } catch (e) { return app.getVersion(); } })();

// ---------- Protokoll
const LOGS = path.join(UD, 'logs');
function logIn(datei, t) {
  try {
    fs.mkdirSync(LOGS, { recursive: true });
    const f = path.join(LOGS, datei);
    try { if (fs.statSync(f).size > 2 * 1048576) fs.renameSync(f, f + '.1'); } catch (e) { /* neu */ }
    fs.appendFileSync(f, String(t).split('\n').filter((z) => z.trim()).map((z) => new Date().toISOString() + ' ' + z.replace(/\s+$/, '')).join('\n') + '\n');
  } catch (e) { /* egal */ }
}
const log = (t) => logIn('programm.log', t);
// Startsicherheit (v2.55, Nutzer: „Programm öffnet nicht“ ohne Protokoll): jeder Aufruf und jeder Fehler steht im Protokoll;
// ein Fehler beim Start wird als Meldung gezeigt statt still abzubrechen (Fehler im async-Teil sind sonst unsichtbar)
log('Aufruf ' + (process.argv.slice(1).filter((a) => a.startsWith('--')).join(' ') || '(ohne Schalter)') + ' · Electron ' + process.versions.electron + ' · ' + os.platform() + ' ' + os.release());
let fehlerGezeigt = false;
function startFehler(wo, e) {
  const t = (e && (e.stack || e.message)) || String(e);
  log('FEHLER ' + wo + ': ' + t);
  if (TEST) { console.error('FEHLER ' + wo + ': ' + t); return; }
  if (fehlerGezeigt) return;
  fehlerGezeigt = true;
  try { dialog.showErrorBox('leoBerTravelex – Fehler beim Start', 'leoBerTravelex konnte nicht richtig starten (' + wo + '):\n\n' + ((e && e.message) || String(e)) + '\n\nProtokoll: ' + path.join(LOGS, 'programm.log')); } catch (x) { /* egal */ }
}
process.on('uncaughtException', (e) => startFehler('Programm', e));
process.on('unhandledRejection', (e) => log('Unbehandelt: ' + ((e && (e.stack || e.message)) || e)));

// ---------- Einstellungen
const CFG_DATEI = path.join(UD, 'einstellungen.json');
const CFG0 = () => ({
  speicher: { art: '', ordner: '', url: 'https://magentacloud.de/remote.php/webdav', benutzer: '', unterordner: 'leoBerTravelex-Programm' },
  renault: { email: '', vin: '', land: 'DE' }, // bis v2.41 – bleibt für ältere Fassungen gefüllt, solange Renault gewählt ist
  fahrzeug: { marke: 'renault', email: '', vin: '', land: 'DE', clientId: '' }, // ab v2.42
  autostart: true, port: 0, fenster: null, hinweisGezeigt: false, id: crypto.randomBytes(8).toString('hex'),
  geheim: {}, // app, webdav, renault (Passwort des Fahrzeugkontos), fzschluessel, fzsecret, fztoken, claude, kalender – verschlüsselt
});
let cfg = CFG0();
try { const r = JSON.parse(fs.readFileSync(CFG_DATEI, 'utf8')); cfg = Object.assign(CFG0(), r, { speicher: Object.assign(CFG0().speicher, r.speicher || {}), renault: Object.assign(CFG0().renault, r.renault || {}), geheim: Object.assign({}, r.geheim || {}) });
  // v2.41 → v2.42: Renault-Zugang wird Fahrzeug-Zugang
  cfg.fahrzeug = Object.assign(CFG0().fahrzeug, r.fahrzeug || { marke: 'renault', email: cfg.renault.email, vin: cfg.renault.vin, land: cfg.renault.land || 'DE' });
} catch (e) { /* erster Start */ }
function cfgSpeichern() {
  try {
    fs.mkdirSync(UD, { recursive: true });
    const tmp = CFG_DATEI + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 1)); fs.renameSync(tmp, CFG_DATEI);
  } catch (e) { log('einstellungen.json: ' + e.message); }
}
// Geheimnisse: mit Windows verschlüsselt (an dieses Benutzerkonto gebunden); ohne safeStorage (nur Linux-Tests) erkennbar als „k:“
const kannVerschl = () => { try { return safeStorage.isEncryptionAvailable(); } catch (e) { return false; } };
function geheimSetzen(k, v) {
  if (!v) { delete cfg.geheim[k]; return; }
  cfg.geheim[k] = kannVerschl() ? 'v:' + safeStorage.encryptString(String(v)).toString('base64') : 'k:' + Buffer.from(String(v)).toString('base64');
}
function geheim(k) {
  const v = cfg.geheim[k]; if (!v) return '';
  try {
    if (v.startsWith('v:')) return safeStorage.decryptString(Buffer.from(v.slice(2), 'base64'));
    if (v.startsWith('k:')) return Buffer.from(v.slice(2), 'base64').toString('utf8');
  } catch (e) { log('Geheimnis ' + k + ' nicht lesbar: ' + e.message); }
  return '';
}
const eingerichtet = () => (cfg.speicher.art === 'ordner' && !!cfg.speicher.ordner) || (cfg.speicher.art === 'webdav' && !!cfg.speicher.url && !!cfg.speicher.benutzer && !!geheim('webdav'));
// Datenordner im gewählten Ordner (z. B. „G:\Meine Ablage\leoBerTravelex“)
const datenOrdner = () => path.join(cfg.speicher.ordner, 'leoBerTravelex');

// ---------- nur eine Instanz; „--beenden“ (vom Installer) beendet die laufende und wartet, bis sie ganz weg ist
// (der Server speichert dabei noch offene Änderungen – der Installer darf erst danach Dateien ersetzen)
const PID_DATEI = path.join(UD, 'programm.pid');
if (!app.requestSingleInstanceLock()) {
  if (process.argv.includes('--beenden')) {
    // die laufende Instanz bekommt „second-instance“ mit --beenden; hier warten, bis ihr Prozess weg ist
    let pid = 0; try { pid = Number(fs.readFileSync(PID_DATEI, 'utf8')) || 0; } catch (e) { /* unbekannt */ }
    const laeuft = () => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
    const t0 = Date.now();
    const warten = () => { if (!laeuft() || Date.now() - t0 > 60000) app.exit(0); else setTimeout(warten, 300); };
    setTimeout(warten, 300);
  } else { log('Läuft schon – zeige das laufende Programm'); app.quit(); }
  return;
}
try { fs.mkdirSync(UD, { recursive: true }); fs.writeFileSync(PID_DATEI, String(process.pid)); } catch (e) { /* egal */ }
app.on('second-instance', (_e, argv) => { log('Zweiter Aufruf' + (argv.includes('--beenden') ? ' (--beenden)' : ' – zeige Fenster')); if (argv.includes('--beenden')) return beenden(); zeigen(); });
if (process.argv.includes('--beenden')) { app.quit(); return; }
if (WIN) app.setAppUserModelId(AUMID);
// Grafiktreiber: stürzt die GPU beim Malen ab, bleibt das Fenster leer bzw. erscheint nie – dann ab dem nächsten Start ohne
// Grafikbeschleunigung (auch per Schalter --ohne-gpu); die App braucht keine Beschleunigung
if (cfg.ohneGpu || process.argv.includes('--ohne-gpu')) { app.disableHardwareAcceleration(); log('Ohne Grafikbeschleunigung'); }
app.on('child-process-gone', (_e, d) => {
  log('Teilprozess beendet: ' + d.type + ' ' + d.reason + ' (Code ' + d.exitCode + ')');
  if (d.type === 'GPU' && !beendet && ['crashed', 'abnormal-exit', 'launch-failed', 'oom'].includes(d.reason) && !cfg.ohneGpu) { cfg.ohneGpu = true; cfgSpeichern(); log('Nächster Start ohne Grafikbeschleunigung'); }
});

// ---------- Sperre bei geteiltem Ordner: Google Drive & Co. gleichen Dateien verzögert ab – zwei PCs gleichzeitig
// auf denselben Daten bringen sie durcheinander. Jeder laufende PC schreibt alle 2 min ein Lebenszeichen und prüft
// vorher, ob inzwischen ein anderer PC übernommen hat (z. B. nach dem Ruhezustand) – dann nicht überschreiben, sondern melden.
const SPERRE = () => path.join(datenOrdner(), 'programm-sperre.json');
let sperreTakt = null, sperreZuletzt = 0, sperreFrage = false, sperreAktiv = false, sperreAkzeptiert = '';
function sperreLesen() { try { return JSON.parse(fs.readFileSync(SPERRE(), 'utf8')); } catch (e) { return null; } }
function sperreSchreiben() {
  try {
    fs.mkdirSync(datenOrdner(), { recursive: true });
    const jetzt = new Date(); fs.writeFileSync(SPERRE(), JSON.stringify({ id: cfg.id, pc: os.hostname(), zeit: jetzt.toISOString() })); sperreZuletzt = jetzt.getTime();
  } catch (e) { log('Sperre: ' + e.message); }
}
const fremd = (s) => s && s.id && s.id !== cfg.id;
async function sperreFragen(s, beimStart) {
  const alter = s.zeit ? Date.now() - Date.parse(s.zeit) : 0, min = Math.max(1, Math.round(alter / 60000));
  log('Daten ' + (beimStart ? 'gerade' : 'inzwischen') + ' auf anderem PC in Benutzung (vor ' + min + ' min)');
  const r = TEST && process.env.BT_DIALOG ? { response: Number(process.env.BT_DIALOG) } : await dialog.showMessageBox({
    type: 'warning', title: 'leoBerTravelex', buttons: ['Beenden', beimStart ? 'Trotzdem öffnen' : 'Trotzdem weiterarbeiten'], defaultId: 0, cancelId: 0, noLink: true,
    message: (beimStart ? 'Die Daten werden gerade auf einem anderen PC benutzt' : 'Die Daten werden inzwischen auf einem anderen PC benutzt') + ' („' + String(s.pc || '?').slice(0, 60) + '“, Lebenszeichen vor ' + min + ' min).',
    detail: 'Google Drive, OneDrive und Dropbox gleichen Dateien verzögert ab. Wird auf zwei PCs gleichzeitig gearbeitet, können Änderungen verloren gehen. Bitte leoBerTravelex nur auf einem PC laufen lassen (Symbol neben der Uhr → Beenden).',
  });
  if (r.response === 1) { sperreAkzeptiert = String(s.id); log('Weiter trotz anderem PC (bewusst gewählt)'); }
  return r.response === 1;
}
async function sperreTick() {
  if (!sperreAktiv || sperreFrage) return;
  const s = sperreLesen();
  // fremdes Lebenszeichen, jünger als unser letztes → ein anderer PC hat übernommen
  if (fremd(s) && s.id !== sperreAkzeptiert && Date.parse(s.zeit) > sperreZuletzt) {
    sperreFrage = true;
    const weiter = await sperreFragen(s, false).finally(() => { sperreFrage = false; });
    if (!weiter) return beenden();
  }
  if (sperreAktiv) sperreSchreiben();
}
function sperreLoesen() {
  clearInterval(sperreTakt); sperreTakt = null; sperreAktiv = false;
  if (cfg.speicher.art !== 'ordner' || !cfg.speicher.ordner) return;
  const s = sperreLesen(); if (s && s.id === cfg.id) { try { fs.unlinkSync(SPERRE()); } catch (e) { /* egal */ } }
}
async function sperrePruefen() {
  if (cfg.speicher.art !== 'ordner') return true;
  const s = sperreLesen();
  const alter = s && s.zeit ? Date.now() - Date.parse(s.zeit) : Infinity;
  const vorher = JSON.stringify(cfg.speicher);
  if (fremd(s) && s.id !== sperreAkzeptiert && alter < 6 * 60000 && !(await sperreFragen(s, true))) return false;
  if (JSON.stringify(cfg.speicher) !== vorher) return 'geaendert'; // während der Rückfrage umgestellt – der nächste Schritt der Kette prüft den neuen Ort
  sperreSchreiben(); sperreAktiv = true;
  clearInterval(sperreTakt); sperreTakt = setInterval(() => sperreTick(), 2 * 60000);
  return true;
}

// ---------- Server
// Starten, Stoppen und Neustarten laufen nacheinander (kette) – nie zwei Server gleichzeitig auf denselben Daten.
let kind = null, basis = '', serverStatus = { art: 'aus', text: '' }, neustartTimer = null, startLaeuft = false;
let kette = Promise.resolve();
const LEBEND = new Set(); // alle Server-Prozesse, die noch laufen (Test: nie mehr als einer)
function inKette(f) { const p = kette.then(f, f); kette = p.catch((e) => log('Fehler: ' + (e && e.message || e))); return p; }
// Neuer Startversuch später (Autostart vor dem Cloud-Laufwerk, Start im Infobereich gescheitert) – nur über neustartTimer,
// den Neustart/Beenden ohnehin abräumen; der Zustand wird nicht gespeichert
let ordnerWartetSeit = 0, ordnerGemeldet = false, startFehlerGemeldet = false;
const WARTE_MS = TEST && Number(process.env.BT_WARTE_MS) || 0;
function spaeterNochmal(ms) {
  if (beendet) return;
  clearTimeout(neustartTimer);
  neustartTimer = setTimeout(() => { neustartTimer = null; inKette(async () => { if (await _starten()) oberflaecheLaden(); }); }, WARTE_MS || ms);
}
// Start gescheitert, während das Fenster versteckt ist (Autostart --versteckt): die Fehlerseite sieht niemand –
// einmal melden und jede Minute erneut versuchen, bis es klappt oder der Nutzer das Fenster öffnet
function startFehlerVersteckt(text) {
  if (beendet || !win || win.isDestroyed() || win.isVisible()) return;
  if (!startFehlerGemeldet) { startFehlerGemeldet = true; hinweis('leoBerTravelex konnte nicht starten', String(text || '').slice(0, 160) + ' – neuer Versuch jede Minute.'); }
  spaeterNochmal(60000);
}
function portFrei(p) {
  return new Promise((r) => { const s = net.createServer(); s.once('error', () => r(false)); s.listen(p, '127.0.0.1', () => s.close(() => r(true))); });
}
async function portWaehlen() {
  // fester Port je Installation: Fenster-Einstellungen und Offline-Speicher der Oberfläche hängen an der Adresse.
  // Ist er belegt (fremdes Programm), nur für diesen Lauf einen anderen nehmen – nicht speichern.
  portFest();
  for (let i = 0; i < 6; i++) { if (await portFrei(cfg.port)) return cfg.port; await new Promise((r) => setTimeout(r, 500)); }
  for (let i = 0; i < 20; i++) { const p = 41000 + crypto.randomInt(0, 8000); if (await portFrei(p)) { log('Port ' + cfg.port + ' belegt – nehme für diesen Lauf ' + p); return p; } }
  throw new Error('Kein freier Port gefunden.');
}
// ---------- Fahrzeug (ab v2.42: Hersteller wählbar, lib/fahrzeug.js im Server-Ordner)
const FZ = () => require(path.join(SERVER_DIR, 'lib', 'fahrzeug.js'));
const FZ_TEST_URLS = ['SKODA_API_URL', 'BMW_AUTH_URL', 'BMW_API_URL', 'FORD_API_URL', 'FORD_TOKEN_URL', 'VOLVO_AUTH_URL', 'VOLVO_API_URL', 'TOYOTA_LOGIN_URL', 'TOYOTA_API_URL', 'STELLANTIS_IDP_URL', 'STELLANTIS_API_URL', 'MB_LOGIN_URL', 'MB_TOKEN_URL', 'MB_BFF_URL', 'MB_WS_URL', 'MB_WS_WARTEN_MS'];
const FZ_GEHEIM = ['renault', 'fzschluessel', 'fzsecret', 'fztoken'];
// Zugang für lib/fahrzeug.js: Felder aus den Einstellungen, Geheimnisse aus der Eingabe (g) oder gespeichert
// Geheimnisse der Eingabe; beim Wechsel der Marke gelten die gespeicherten (der alten Marke) nicht
function fzGeheim(p) {
  const g = Object.assign({}, p.geheim);
  if (p.fahrzeug.marke !== cfg.fahrzeug.marke) for (const k of ['renault', 'fzschluessel', 'fzsecret']) if (g[k] === undefined) g[k] = null;
  return g;
}
function fzConf(f, g) {
  const w = (k) => (g && typeof g[k] === 'string' ? g[k] : g && g[k] === null ? '' : geheim(k)) || '';
  return { marke: f.marke, email: f.email || '', password: w('renault'), vin: f.vin || '', country: f.land || 'DE', key: w('fzschluessel'), clientId: f.clientId || '', clientSecret: w('fzsecret'), token: w('fztoken') };
}
// Rückruf-Adresse der Browser-Anmeldung (Ford, Volvo): fest je Installation, das Anmeldefenster fängt sie ab
function portFest() { if (!cfg.port) { cfg.port = 41000 + crypto.randomInt(0, 8000); cfgSpeichern(); } return cfg.port; }
const rueckrufUrl = () => 'http://localhost:' + portFest() + '/fahrzeug/rueckruf';
function serverEnv(port) {
  if (!geheim('app')) { geheimSetzen('app', crypto.randomBytes(24).toString('base64url')); cfgSpeichern(); }
  const e = { ELECTRON_RUN_AS_NODE: '1', BT_DESKTOP: '1', PORT: String(port), BIND_HOST: '127.0.0.1', APP_PASSWORD: geheim('app'), SECRETS_PASSWORD: 'leoBerTravelex-Programm', TZ: process.env.TZ || '' };
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'PATH', 'Path', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS']) if (process.env[k]) e[k] = process.env[k];
  if (!e.TZ) delete e.TZ;
  if (cfg.speicher.art === 'webdav') {
    const pw = geheim('webdav');
    if (!pw) throw new Error('Das WebDAV-Passwort fehlt oder lässt sich auf diesem PC nicht mehr lesen – bitte in den Einstellungen neu eintragen.');
    Object.assign(e, { WEBDAV_URL: cfg.speicher.url, WEBDAV_USER: cfg.speicher.benutzer, WEBDAV_PASSWORD: pw, WEBDAV_DIR: cfg.speicher.unterordner || 'leoBerTravelex-Programm' });
  } else if (cfg.speicher.art === 'ordner' && cfg.speicher.ordner) e.DATA_DIR = datenOrdner();
  else throw new Error('Kein Speicherort eingestellt.');
  const fz = fzConf(cfg.fahrzeug, {});
  if (FZ().konfiguriert(fz)) {
    const fe = { MARKE: fz.marke, EMAIL: fz.email, PASSWORT: fz.password, VIN: fz.vin, LAND: fz.country, SCHLUESSEL: fz.key, CLIENT_ID: fz.clientId, CLIENT_SECRET: fz.clientSecret, TOKEN: fz.token };
    for (const [k, v] of Object.entries(fe)) if (v) e['FAHRZEUG_' + k] = v;
  }
  if (geheim('claude')) e.ANTHROPIC_API_KEY = geheim('claude');
  if (geheim('kalender')) e.KALENDER_ICS_URL = geheim('kalender');
  if (TEST) for (const k of ['RENAULT_GIGYA_URL', 'RENAULT_KAMEREON_URL', 'RENAULT_TAKT_MS', 'BT_JETZT', ...FZ_TEST_URLS]) if (process.env[k]) e[k] = process.env[k];
  return e;
}
// Startet den Server, falls keiner läuft (nur innerhalb der Kette aufrufen)
async function _starten() {
  if (kind || beendet) return !!kind;
  if (!eingerichtet()) { serverStatus = { art: 'einrichten', text: '' }; statusZeigen(); return false; }
  // Datenordner auf einem Cloud-Laufwerk (z. B. Google Drive für Desktop) ist beim Autostart nach der Windows-Anmeldung
  // oft noch nicht eingebunden: dann nichts anlegen (Sperre, Server) und selbst erneut versuchen – 15 min alle 30 s, danach jede Minute
  if (cfg.speicher.art === 'ordner' && cfg.speicher.ordner && !fs.existsSync(cfg.speicher.ordner)) {
    if (!ordnerWartetSeit) { ordnerWartetSeit = Date.now(); log('Datenordner nicht erreichbar, warte: ' + cfg.speicher.ordner); }
    const lange = Date.now() - ordnerWartetSeit;
    serverStatus = { art: 'fehler', text: 'Der Datenordner „' + cfg.speicher.ordner + '“ ist nicht erreichbar – z. B. weil Google Drive, OneDrive oder das Netzlaufwerk noch nicht bereit ist. leoBerTravelex versucht es von selbst erneut …' }; statusZeigen();
    if (lange > 5 * 60000 && !ordnerGemeldet && win && !win.isDestroyed() && !win.isVisible()) { ordnerGemeldet = true; hinweis('leoBerTravelex wartet auf den Datenordner', 'Der Datenordner ist nicht erreichbar. Der km-Stand wird erst abgeholt, wenn das Laufwerk bereit ist.'); }
    spaeterNochmal(lange < 15 * 60000 ? 30000 : 60000);
    return false;
  }
  if (ordnerWartetSeit) { log('Datenordner wieder erreichbar'); ordnerWartetSeit = 0; ordnerGemeldet = false; }
  serverStatus = { art: 'startet', text: 'leoBerTravelex wird gestartet …' }; statusZeigen();
  const sp = await sperrePruefen();
  if (sp === 'geaendert') return false;
  if (!sp) { beenden(); return false; }
  let k, env;
  try { const port = await portWaehlen(); env = serverEnv(port); }
  catch (e) { log('Start fehlgeschlagen: ' + e.message); sperreLoesen(); serverStatus = { art: 'fehler', text: e.message }; statusZeigen(); startFehlerVersteckt(e.message); return false; }
  k = fork(path.join(SERVER_DIR, 'server.js'), [], { cwd: SERVER_DIR, env, execPath: process.execPath, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  kind = k; startLaeuft = true;
  LEBEND.add(k); k.once('exit', () => LEBEND.delete(k));
  let fehler = '';
  k.stdout.on('data', (d) => logIn('server.log', d.toString('utf8')));
  k.stderr.on('data', (d) => { const t = d.toString('utf8'); logIn('server.log', t); fehler = (fehler + t).slice(-8000); }); // ganzer Stack: „Error: …“ steht oft über 1000 Zeichen vor dem Ende
  k.on('error', (e) => log('Server-Prozess: ' + e.message));
  const ok = await new Promise((r) => {
    const zeit = setTimeout(() => r({ fehler: 'Der Server hat nicht innerhalb von 2 Minuten gestartet.' }), 120000);
    k.on('message', (m) => { if (m && m.bereit) { clearTimeout(zeit); r({ port: m.port }); } else if (m && m.fehler) { clearTimeout(zeit); r({ fehler: m.fehler }); } });
    k.once('exit', (c) => { clearTimeout(zeit); const g = fehlerGrund(fehler); r({ fehler: 'Server beendet (Code ' + c + ')' + (g ? ': ' + g : '') }); });
  });
  startLaeuft = false;
  k.on('exit', (c) => {
    if (kind !== k) return; // gewollt gestoppt (kind schon geleert)
    kind = null; basis = '';
    if (beendet) return;
    log('Server unerwartet beendet (Code ' + c + ')');
    serverStatus = { art: 'fehler', text: 'Der Server wurde unerwartet beendet. Neustart …' }; statusZeigen();
    clearTimeout(neustartTimer);
    neustartTimer = setTimeout(() => { neustartTimer = null; inKette(async () => { if (await _starten()) oberflaecheLaden(); }); }, 3000);
  });
  if (ok.fehler) {
    const gewollt = kind !== k || beendet;
    if (kind === k) kind = null;
    await stoppe(k);
    if (gewollt) return false;
    log('Start fehlgeschlagen: ' + ok.fehler);
    if (fehler.trim()) log('Fehlerausgabe des Servers (Ende): ' + fehler.trim().slice(-1500)); // auch ohne server.log nachvollziehbar
    sperreLoesen();
    serverStatus = { art: 'fehler', text: ok.fehler }; statusZeigen();
    startFehlerVersteckt(ok.fehler);
    return false;
  }
  if (kind !== k || beendet) { await stoppe(k); return false; } // während des Starts gestoppt (Neustart/Beenden)
  basis = 'http://127.0.0.1:' + ok.port;
  try { await anmelden(); } catch (e) { log(e.message); }
  serverStatus = { art: 'laeuft', text: '' }; startFehlerGemeldet = false;
  log('Server läuft auf ' + basis + ' · Speicher: ' + (cfg.speicher.art === 'webdav' ? 'WebDAV' : 'Ordner'));
  return true;
}
// Anmelden mit dem zufälligen Programm-Passwort (nur dieser Rechner kennt es); das Sitzungs-Cookie bekommt nur das Programmfenster
async function anmelden() {
  const r = await fetch(basis + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=' + encodeURIComponent(geheim('app')) });
  const sc = r.headers.get('set-cookie') || '';
  const m = /(?:^|,\s*)bt=([^;]+)/.exec(sc);
  if (!m) throw new Error('Anmeldung am lokalen Server fehlgeschlagen (' + r.status + ').');
  await session.defaultSession.cookies.set({ url: basis, name: 'bt', value: decodeURIComponent(m[1]), httpOnly: true, sameSite: 'lax', expirationDate: Math.floor(Date.now() / 1000) + 400 * 86400 });
}
// Server-Prozess geordnet beenden (er speichert offene Änderungen), nach 30 s hart
function stoppe(k) {
  return new Promise((r) => {
    if (!k || k.exitCode !== null || k.signalCode !== null) return r();
    const fertig = setTimeout(() => { try { k.kill(); } catch (e) { /* weg */ } r(); }, 30000);
    k.once('exit', () => { clearTimeout(fertig); r(); });
    try { k.send('beenden'); } catch (e) { try { k.kill(); } catch (x) { /* weg */ } }
  });
}
// laufenden (oder gerade startenden) Server stoppen; kind wird sofort geleert, damit kein Auto-Neustart folgt
function _stoppen() { const k = kind; kind = null; basis = ''; return stoppe(k); }
function neuStarten() {
  clearTimeout(neustartTimer); neustartTimer = null;
  if (startLaeuft) _stoppen(); // laufenden Start abbrechen, statt bis zu 2 min zu warten
  return inKette(async () => {
    await _stoppen(); sperreLoesen();
    if (await _starten()) oberflaecheLaden();
  });
}
function serverStarten() { return inKette(() => _starten()); }

// ---------- Fenster
let win = null, einstWin = null, tray = null, beendet = false;
function fensterLage() {
  const f = Object.assign({}, cfg.fenster || {});
  const sichtbar = typeof f.x === 'number' && typeof f.y === 'number' && screen.getAllDisplays().some((d) => {
    const a = d.workArea; return f.x < a.x + a.width - 120 && f.x + (f.w || 1400) > a.x + 120 && f.y >= a.y - 20 && f.y < a.y + a.height - 80;
  });
  if (!sichtbar) { delete f.x; delete f.y; }
  return f;
}
// Neue Fenster (PDF-Vorschau, blob:) – nie file:, eine fremde Datei bekäme sonst ein Programmfenster
const eigeneSeite = (url) => { try { const u = new URL(url); return (basis && u.origin === basis) || u.protocol === 'blob:' || u.protocol === 'about:'; } catch (e) { return false; } };
// Das Hauptfenster selbst darf nur Seiten des eigenen Servers zeigen: eine ins Fenster gezogene Datei (PDF/Foto neben dem
// Ablagefeld) navigierte sonst zu file:///… – ohne Menü und Zurück-Knopf, mit window.btDesktop. status.html kommt per loadFile (kein will-navigate).
const serverSeite = (url) => { try { const u = new URL(url); return !!basis && u.protocol === 'http:' && u.origin === basis; } catch (e) { return false; } };
function extern(url) {
  let u; try { u = new URL(url); } catch (e) { return; }
  if (/^(https?|mailto|tel):$/.test(u.protocol)) shell.openExternal(url);
}
function fensterBauen() {
  const f = fensterLage();
  win = new BrowserWindow({
    width: f.w || 1400, height: f.h || 900, x: f.x, y: f.y, minWidth: 380, minHeight: 500, show: false,
    title: 'leoBerTravelex', icon: BILD(WIN ? 'app.ico' : 'symbol.png'), backgroundColor: '#f4f5f9', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  win.setMenuBarVisibility(false);
  const merken = () => { if (!win || win.isMinimized()) return; const b = win.getNormalBounds(); cfg.fenster = { x: b.x, y: b.y, w: b.width, h: b.height, max: win.isMaximized() }; cfgSpeichern(); };
  win.on('resized', merken); win.on('moved', merken); win.on('maximize', merken); win.on('unmaximize', merken);
  win.on('close', (e) => {
    if (beendet) return;
    e.preventDefault(); win.hide();
    if (!cfg.hinweisGezeigt) {
      cfg.hinweisGezeigt = true; cfgSpeichern();
      hinweis('leoBerTravelex läuft weiter', 'Das Programm bleibt unten rechts neben der Uhr, damit der km-Stand um 05:00 abgeholt wird. Beenden über das Symbol dort.');
    }
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank' || eigeneSeite(url)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: BILD(WIN ? 'app.ico' : 'symbol.png'), webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } } };
    extern(url); return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => { if (serverSeite(url)) return; e.preventDefault(); extern(url); });
  wc.on('did-fail-load', (_e, code, text, url, mainFrame) => {
    if (!mainFrame || code === -3 || !basis || !String(url).startsWith(basis)) return;
    log('Laden fehlgeschlagen: ' + code + ' ' + text);
  });
  let neuAnmeldung = 0;
  wc.on('did-navigate', (_e, url) => {
    if (!basis || !url.startsWith(basis + '/login') || Date.now() - neuAnmeldung < 15000) return;
    neuAnmeldung = Date.now();
    anmelden().then(() => wc.loadURL(basis + '/')).catch((x) => log('Neu anmelden: ' + x.message));
  });
  wc.on('render-process-gone', (_e, d) => { log('Fenster abgestürzt: ' + d.reason); if (!beendet) setTimeout(() => oberflaecheLaden(), 1000); });
  kontextAn(win);
  wc.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    if (i.key === 'F5' || (i.control && !i.shift && i.key.toLowerCase() === 'r')) { e.preventDefault(); wc.reload(); }
    if (i.control && i.key === ',') { e.preventDefault(); einstellungenOeffnen(); }
    if (i.key === 'F12' && !app.isPackaged) wc.toggleDevTools();
  });
  const sichtbarStarten = () => !process.argv.includes('--versteckt') || !eingerichtet();
  win.once('ready-to-show', () => { if (sichtbarStarten()) zeigen(); });
  // Rückfall: kommt „ready-to-show“ nicht (Grafiktreiber, hängende Seite), das Fenster trotzdem zeigen
  // – nur wenn es noch nie zu sehen war: hat der Nutzer es schon gesehen und mit X in den Infobereich geschickt, bleibt es dort
  const w = win, rueckfall = setTimeout(() => { if (w === win && !w.isDestroyed() && !w.isVisible() && !beendet && sichtbarStarten()) { log('Fenster nach 8 s noch nicht gezeigt – zeige es'); zeigen(); } }, 8000);
  w.once('show', () => clearTimeout(rueckfall));
}
// Rechtsklick: Rechtschreibung, Ausschneiden/Kopieren/Einfügen, Link kopieren (Electron zeigt von sich aus kein Menü)
function kontextAn(w) {
  const wc = w.webContents;
  wc.on('context-menu', (_e, params) => {
    const v = kontextmenue.vorlage(params, {
      ersetzen: (x) => wc.replaceMisspelling(x),
      hinzufuegen: (x) => { try { wc.session.addWordToSpellCheckerDictionary(x); } catch (y) { log('Wörterbuch: ' + y.message); } },
      linkKopieren: (u) => clipboard.writeText(u),
    });
    if (v.length) Menu.buildFromTemplate(v).popup({ window: w });
  });
}
// Grund aus der Fehlerausgabe des Servers: die letzte „…Error: …“-Zeile, nicht die Schlusszeile „Node.js v…“ oder Stack-Zeilen
function fehlerGrund(t) {
  const z = String(t || '').split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !/^Node\.js v\d/.test(x) && !/^at\s/.test(x) && !/^[\^~]+$/.test(x) && !/^[{}\[\]]$|^(code|requireStack|errno|syscall|path):|^- |^Require stack:/.test(x));
  const f = z.filter((x) => /^(\[?\w*(Error|Exception)\b)|Cannot find module|^Uncaught\b/.test(x)).pop();
  return (f || z.pop() || '').slice(0, 300);
}
function statusZeigen() {
  if (!win || win.isDestroyed()) return;
  if (serverStatus.art === 'laeuft') return;
  win.loadFile(path.join(__dirname, 'status.html'), { query: { art: serverStatus.art, text: serverStatus.text, version: VERSION } });
}
function oberflaecheLaden() {
  if (!win || win.isDestroyed()) return;
  if (!basis) return statusZeigen();
  win.loadURL(basis + '/');
}
function zeigen() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible() && cfg.fenster && cfg.fenster.max && !win.isMaximized()) win.maximize();
  win.show(); win.focus();
}
function hinweis(titel, text) {
  try { if (Notification.isSupported()) new Notification({ title: titel, body: text, icon: BILD('symbol.png') }).show(); } catch (e) { /* egal */ }
}

// ---------- Einstellungen (eigenes Fenster)
function einstellungenOeffnen() {
  if (einstWin && !einstWin.isDestroyed()) { einstWin.show(); einstWin.focus(); return; }
  fzLogin = null; // eine Anmeldung aus einem früheren (geschlossenen) Fenster gilt nicht
  einstWin = new BrowserWindow({
    width: 760, height: 860, minWidth: 520, minHeight: 500, parent: win && win.isVisible() ? win : undefined, modal: false, show: false,
    title: 'leoBerTravelex – Einstellungen', icon: BILD(WIN ? 'app.ico' : 'symbol.png'), backgroundColor: '#f4f5f9', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload-einstellungen.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  einstWin.setMenuBarVisibility(false);
  kontextAn(einstWin);
  einstWin.webContents.setWindowOpenHandler(({ url }) => { extern(url); return { action: 'deny' }; });
  einstWin.webContents.on('will-navigate', (e) => e.preventDefault());
  einstWin.loadFile(path.join(__dirname, 'einstellungen.html'));
  einstWin.once('ready-to-show', () => einstWin.show());
  einstWin.on('closed', () => { einstWin = null; fzLogin = null; if (fzLaeuft) fzLaeuft.ab = true; if (!eingerichtet() && !beendet && !TEST) beenden(); });
}
// Was das Einstellungsfenster sieht: nie die Geheimnisse selbst, nur ob sie gesetzt sind
const einstSicht = () => ({
  version: VERSION, erstesMal: !eingerichtet(), verschluesselt: kannVerschl(), pc: os.hostname(),
  speicher: Object.assign({}, cfg.speicher, { datenOrdner: cfg.speicher.ordner ? datenOrdner() : '' }),
  fahrzeug: Object.assign({}, cfg.fahrzeug), marken: FZ().MARKEN_LISTE(), rueckruf: rueckrufUrl(), autostart: !!cfg.autostart, autostartMoeglich: WIN && app.isPackaged,
  gesetzt: { webdav: !!geheim('webdav'), renault: !!geheim('renault'), fzschluessel: !!geheim('fzschluessel'), fzsecret: !!geheim('fzsecret'), fztoken: !!geheim('fztoken'), claude: !!geheim('claude'), kalender: !!geheim('kalender') },
  logs: LOGS,
});
const txt = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
// Wählt jemand den Datenordner „…\leoBerTravelex“ selbst (z. B. am zweiten PC), nicht „…\leoBerTravelex\leoBerTravelex“ anlegen
function ordnerNormal(o) {
  if (!o) return o;
  const daten = (d) => ['db', 'meta', 'programm-sperre.json'].some((n) => fs.existsSync(path.join(d, n)));
  return /^leobertravelex$/i.test(path.basename(o)) && daten(o) && !daten(path.join(o, 'leoBerTravelex')) ? path.dirname(o) : o;
}
// Programmordner (bei Update/Deinstallation gelöscht) und Einstellungsordner (auf Wunsch bei Deinstallation gelöscht) taugen nicht als Datenordner – auch nicht übereinander
function ordnerGeschuetzt(daten) {
  const norm = (x) => { const r = path.resolve(x); return WIN ? r.toLowerCase() : r; };
  const drin = (a, b) => { const r = path.relative(norm(b), norm(a)); return r === '' || (!!r && !r.startsWith('..') && !path.isAbsolute(r)); };
  const schutz = [UD]; if (app.isPackaged) schutz.push(path.dirname(process.execPath));
  return schutz.some((g) => drin(daten, g) || drin(g, daten));
}
function pruefeEingabe(e) {
  const s = e && e.speicher || {}, fz = e && e.fahrzeug || {};
  const art = s.art === 'webdav' ? 'webdav' : s.art === 'ordner' ? 'ordner' : '';
  const out = { speicher: { art, ordner: ordnerNormal(txt(s.ordner, 1000)), url: txt(s.url, 500), benutzer: txt(s.benutzer, 200), unterordner: txt(s.unterordner, 120).replace(/^[\\/]+|[\\/]+$/g, '') || 'leoBerTravelex-Programm' },
    fahrzeug: { marke: FZ().marke(txt(fz.marke, 30)) ? txt(fz.marke, 30) : 'renault', email: txt(fz.email, 200), vin: txt(fz.vin, 17).toUpperCase(), land: /^[A-Z]{2}$/.test(txt(fz.land, 2).toUpperCase()) ? txt(fz.land, 2).toUpperCase() : 'DE', clientId: txt(fz.clientId, 200) },
    geheim: {}, autostart: e && e.autostart !== false };
  for (const k of ['webdav', 'renault', 'fzschluessel', 'fzsecret', 'claude', 'kalender']) { // fztoken nur über „Im Browser anmelden“
    const g = e && e.geheim && e.geheim[k];
    if (g === null) out.geheim[k] = null; // löschen
    else if (typeof g === 'string' && g.trim()) out.geheim[k] = g.trim().slice(0, 2000);
  }
  if (!art) throw new Error('Bitte einen Speicherort wählen.');
  if (art === 'ordner') {
    if (!out.speicher.ordner || !path.isAbsolute(out.speicher.ordner)) throw new Error('Bitte einen Ordner wählen.');
    if (ordnerGeschuetzt(path.join(out.speicher.ordner, 'leoBerTravelex'))) throw new Error('Dieser Ordner gehört zum Programm selbst und wird bei Update oder Deinstallation gelöscht. Bitte einen Ordner außerhalb wählen (z. B. OneDrive, Google Drive, Dokumente).');
  } else {
    let u; try { u = new URL(out.speicher.url); } catch (x) { throw new Error('WebDAV-Adresse ist ungültig.'); }
    if (u.protocol !== 'https:') throw new Error('WebDAV-Adresse muss mit https:// beginnen.');
    if (!out.speicher.benutzer) throw new Error('Bitte den WebDAV-Benutzernamen eintragen.');
    if (!out.geheim.webdav && !geheim('webdav')) throw new Error('Bitte das WebDAV-Passwort eintragen.');
    if (/[\\]|\.\./.test(out.speicher.unterordner)) throw new Error('Unterordner ungültig.');
    // „BerTravelex“ ist der Ordner der Webversion – zwei Server auf denselben Dateien würden sich gegenseitig überschreiben
    if (/^bertravelex$/i.test(out.speicher.unterordner)) throw new Error('Der Unterordner „BerTravelex“ gehört zur Webversion – bitte einen eigenen wählen (z. B. leoBerTravelex-Programm).');
  }
  const fm = FZ().marke(out.fahrzeug.marke), fn = fm.name, ff = fm.felder;
  for (const k of ['email', 'clientId']) if (!ff.includes(k)) out.fahrzeug[k] = ''; // Felder anderer Marken nicht mitschleppen (VIN wählt bei allen das Fahrzeug)
  if (out.fahrzeug.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.fahrzeug.email)) throw new Error(fn + ': E-Mail-Adresse ist ungültig.');
  if (ff.includes('passwort') && out.fahrzeug.email && !out.geheim.renault && (out.geheim.renault === null || !geheim('renault') || out.fahrzeug.marke !== cfg.fahrzeug.marke)) throw new Error(fn + ': bitte das Passwort eintragen (oder die E-Mail leer lassen).');
  if (out.fahrzeug.vin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(out.fahrzeug.vin)) throw new Error(fn + ': die Fahrgestellnummer (VIN) hat 17 Zeichen (ohne I, O, Q) – oder leer lassen.');
  if (out.fahrzeug.clientId && !/^[\x21-\x7e]{4,200}$/.test(out.fahrzeug.clientId)) throw new Error(fn + ': die Client-ID ist ungültig.');
  if (out.geheim.kalender) { let u; try { u = new URL(out.geheim.kalender.replace(/^webcal:/i, 'https:')); } catch (x) { throw new Error('Kalender-Adresse ist ungültig.'); } if (u.protocol !== 'https:') throw new Error('Kalender-Adresse muss mit https:// oder webcal:// beginnen.'); }
  return out;
}
// WebDAV-Zugang finden (ab v2.43 gemeinsam mit der Webversion in lib/webdav-finden.js)
const webdavFinden = (...a) => require(path.join(SERVER_DIR, 'lib', 'webdav-finden.js')).webdavFinden(...a);
async function speicherTesten(e, gefunden) {
  const s = e.speicher;
  if (s.art === 'ordner') {
    const d = path.join(s.ordner, 'leoBerTravelex');
    fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, '.schreibtest-' + process.pid);
    fs.writeFileSync(f, 'ok'); const ok = fs.readFileSync(f, 'utf8') === 'ok'; fs.unlinkSync(f);
    if (!ok) throw new Error('Der Ordner lässt sich nicht beschreiben.');
    const vorhanden = fs.existsSync(path.join(d, 'db'));
    return 'Ordner ist beschreibbar' + (vorhanden ? ' – dort liegen schon Daten von leoBerTravelex, sie werden übernommen.' : ' – noch leer, die Daten werden dort angelegt.');
  }
  const { WebDavBackend } = require(path.join(SERVER_DIR, 'lib', 'backend.js'));
  const url = await webdavFinden(s.url, s.benutzer, e.geheim.webdav || geheim('webdav'));
  if (gefunden) gefunden.url = url;
  const b = new WebDavBackend({ url, user: s.benutzer, password: e.geheim.webdav || geheim('webdav'), dir: s.unterordner || 'leoBerTravelex-Programm' });
  const name = 'meta/schreibtest-' + cfg.id + '.txt';
  await b.put(name, Buffer.from('ok'), { type: 'text/plain' });
  const r = await b.get(name); await b.del(name).catch(() => {});
  if (!r || r.buf.toString('utf8') !== 'ok') throw new Error('Lesen nach dem Schreiben fehlgeschlagen.');
  const vorhanden = (await b.list('db').catch(() => [])).length > 0;
  return 'WebDAV-Verbindung klappt' + (url !== s.url.replace(/\/+$/, '') ? ' (Adresse ergänzt: ' + url + ')' : '') + (vorhanden ? ' – dort liegen schon Daten von leoBerTravelex, sie werden übernommen.' : ' – noch leer, die Daten werden dort angelegt.');
}
ipcMain.handle('einst:laden', (ev) => { if (!einstWin || ev.sender !== einstWin.webContents) throw new Error('nicht erlaubt'); return einstSicht(); });
ipcMain.handle('einst:ordner', async (ev) => {
  if (!einstWin || ev.sender !== einstWin.webContents) throw new Error('nicht erlaubt');
  const r = await dialog.showOpenDialog(einstWin, { title: 'Ordner für die Daten wählen (z. B. Google Drive, OneDrive, Dropbox)', properties: ['openDirectory', 'createDirectory'], defaultPath: cfg.speicher.ordner || os.homedir() });
  return r.canceled || !r.filePaths[0] ? '' : ordnerNormal(r.filePaths[0]);
});
ipcMain.handle('einst:speicherTest', async (ev, e) => {
  if (!einstWin || ev.sender !== einstWin.webContents) throw new Error('nicht erlaubt');
  const g = {};
  try { const text = await speicherTesten(pruefeEingabe(e), g); return { ok: true, text, url: g.url }; } catch (x) { return { ok: false, text: x.message }; }
});
const mitFrist = (p, ms, text) => Promise.race([p, new Promise((_r, j) => setTimeout(() => j(new Error(text)), ms))]);
const deZahl = (n) => Number(n).toLocaleString('de-DE');
// Gleicher Fahrzeug-Zugang wie gespeichert (dann prüft der laufende Server – er hält die aktuelle Anmeldung)?
const fzWieGespeichert = (p) => JSON.stringify(p.fahrzeug) === JSON.stringify(cfg.fahrzeug) && FZ_GEHEIM.every((k) => p.geheim[k] === undefined) && !(fzLogin && fzLogin.marke === p.fahrzeug.marke && fzLogin.clientId === p.fahrzeug.clientId);
async function serverFrage(pfad) {
  const c = await session.defaultSession.cookies.get({ url: basis, name: 'bt' });
  const r = await fetch(basis + pfad, { method: 'POST', headers: { Cookie: c[0] ? 'bt=' + encodeURIComponent(c[0].value) : '', 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(120000) });
  return r.json();
}
ipcMain.handle('einst:fahrzeugTest', async (ev, e) => {
  if (!einstWin || ev.sender !== einstWin.webContents) throw new Error('nicht erlaubt');
  let fn = 'Fahrzeug';
  try {
    const p = pruefeEingabe(Object.assign({}, e, { speicher: { art: 'ordner', ordner: os.homedir() } }));
    const m = FZ().marke(p.fahrzeug.marke); fn = m.name;
    if (basis && kind && fzWieGespeichert(p) && FZ().konfiguriert(fzConf(cfg.fahrzeug, {}))) {
      const r = await serverFrage('/api/renault/test');
      return r.ok ? { ok: true, text: 'Verbindung klappt: km-Stand ' + deZahl(r.km) + (r.hinweis ? ' – ' + r.hinweis : '') + '.' } : { ok: false, text: r.msg || 'Abruf fehlgeschlagen.' };
    }
    const conf = fzConf(p.fahrzeug, Object.assign(fzGeheim(p), fzLogin && fzLogin.marke === p.fahrzeug.marke && fzLogin.clientId === p.fahrzeug.clientId ? { fztoken: fzLogin.token } : {}));
    if (m.browser) {
      if (fzLogin && fzLogin.marke === p.fahrzeug.marke && fzLogin.clientId === p.fahrzeug.clientId) return { ok: true, text: 'Die Anmeldung ist geprüft – bitte jetzt „Speichern“.' };
      if (p.fahrzeug.marke !== cfg.fahrzeug.marke || p.fahrzeug.clientId !== cfg.fahrzeug.clientId || !conf.token) return { ok: false, text: 'Bitte zuerst „Im Browser anmelden“.' };
      return { ok: false, text: 'Bitte zuerst speichern – danach prüft „Verbindung prüfen“ mit dem laufenden Programm.' };
    }
    const fehlt = FZ().fehlt(conf);
    if (fehlt.length) return { ok: false, text: 'Bitte zuerst alle Felder für ' + m.name + ' ausfüllen.' };
    const r = await mitFrist(FZ().readOdometer(conf, {}), 90000, 'Keine Antwort von ' + m.name + ' (90 s).');
    return { ok: true, text: 'Verbindung klappt: km-Stand ' + deZahl(r.km) + (r.cache && r.cache.vin ? ' · Fahrzeug …' + String(r.cache.vin).slice(-6) : '') + '.' };
  } catch (x) { const t = x && x.message ? x.message : String(x); return { ok: false, text: t.startsWith(fn) ? t : fn + ': ' + t }; }
});
// Browser-Anmeldung (OAuth): BMW per Geräte-Code im Standardbrowser, Ford/Volvo/Opel … im eigenen Anmeldefenster, dessen
// Weiterleitung (localhost-Rückruf bzw. App-Schema) abgefangen wird. Danach ein Probe-Abruf; der dabei erneuerte Token wird
// beim Speichern verschlüsselt abgelegt (fzLogin bis dahin nur im Arbeitsspeicher).
let fzLogin = null, fzLaeuft = null;
function loginFenster(url, prefix, name, abgebrochen) {
  return new Promise((resolve, reject) => {
    const w = new BrowserWindow({ parent: einstWin || undefined, width: 540, height: 760, title: 'Anmelden bei ' + name, autoHideMenuBar: true, show: !TEST || !!process.env.BT_TEST_ZEIGEN,
      webPreferences: { partition: 'fzlogin-' + crypto.randomBytes(6).toString('hex'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    let fertig = false;
    const t = setInterval(() => { if (abgebrochen()) ende(new Error('Anmeldung abgebrochen.')); }, 400);
    function ende(err, u) { if (fertig) return; fertig = true; clearInterval(t); if (!w.isDestroyed()) w.destroy(); if (err) reject(err); else resolve(u); }
    const trifft = (u) => typeof u === 'string' && u.startsWith(prefix);
    const fang = (ev, u) => { if (trifft(u)) { ev.preventDefault(); ende(null, u); } };
    w.webContents.on('will-redirect', fang);
    w.webContents.on('will-navigate', fang);
    w.webContents.on('did-fail-load', (_e, _c, _d, u) => { if (trifft(u)) ende(null, u); });
    w.webContents.session.webRequest.onBeforeRequest((d, cb) => { if (trifft(d.url)) { cb({ cancel: true }); ende(null, d.url); } else cb({}); });
    w.webContents.setWindowOpenHandler(({ url: u }) => { if (trifft(u)) ende(null, u); else extern(u); return { action: 'deny' }; });
    kontextAn(w);
    w.on('closed', () => ende(new Error('Anmeldefenster geschlossen – Anmeldung abgebrochen.')));
    w.loadURL(url).catch(() => { /* did-fail-load */ });
  });
}
ipcMain.handle('einst:anmelden', async (ev, e) => {
  if (!einstWin || ev.sender !== einstWin.webContents) throw new Error('nicht erlaubt');
  if (fzLaeuft) return { ok: false, text: 'Eine Anmeldung läuft schon.' };
  let p; try { p = pruefeEingabe(Object.assign({}, e, { speicher: { art: 'ordner', ordner: os.homedir() } })); } catch (x) { return { ok: false, text: x.message }; }
  const m = FZ().marke(p.fahrzeug.marke), mod = FZ().modul(p.fahrzeug.marke);
  if (!m.browser) return { ok: false, text: m.name + ' braucht keine Anmeldung im Browser.' };
  const conf = Object.assign(fzConf(p.fahrzeug, fzGeheim(p)), { token: '' });
  if (m.felder.includes('clientId') && !conf.clientId) return { ok: false, text: m.name + ': bitte zuerst die Client-ID eintragen.' };
  if (m.felder.includes('clientSecret') && !conf.clientSecret) return { ok: false, text: m.name + ': bitte zuerst das Client-Secret eintragen.' };
  const lauf = fzLaeuft = { ab: false };
  const sender = ev.sender;
  try {
    let tok, hinweis = '';
    if (m.browser === 'geraet') {
      const st = await mod.geraetStart(conf);
      if (lauf.ab) throw new Error('Anmeldung abgebrochen.');
      if (!sender.isDestroyed()) sender.send('einst:fzInfo', { code: st.userCode, url: st.urlOhneCode || st.url });
      extern(st.url);
      for (;;) {
        await new Promise((r) => setTimeout(r, st.interval * 1000));
        if (lauf.ab) throw new Error('Anmeldung abgebrochen.');
        if (Date.now() > st.bis) throw new Error('Der Code ist abgelaufen – bitte noch einmal „Im Browser anmelden“.');
        let r;
        try { r = await mod.geraetPruefen(conf, st); } catch (x) { if (x && x.temporary) continue; throw x; } // Netz kurz weg: weiter warten
        if (r.token) { tok = r.token; break; }
      }
    } else {
      const st = await mod.codeStart(conf, rueckrufUrl());
      if (lauf.ab) throw new Error('Anmeldung abgebrochen.');
      const rueck = await loginFenster(st.url, st.abfangen || rueckrufUrl(), m.name, () => lauf.ab);
      const r = await mod.codeTausch(conf, rueck, st); tok = r.token; hinweis = r.hinweis || '';
    }
    if (lauf.ab) throw new Error('Anmeldung abgebrochen.');
    // Probe-Abruf mit der frischen Anmeldung; ein dabei erneuerter Token ersetzt den alten (Refresh-Token wechselt)
    let neu = tok, km = null, fehler = '';
    try {
      const out = await mitFrist(FZ().readOdometer(Object.assign({}, conf, { token: tok }), {}, { merken: (c) => { if (c && c.tok) neu = JSON.stringify(c.tok); } }), 120000, 'keine Antwort (120 s)');
      km = out.km; if (out.cache && out.cache.tok) neu = JSON.stringify(out.cache.tok); if (out.cache && out.cache.hinweis) hinweis = hinweis || out.cache.hinweis;
    } catch (x) { fehler = x && x.message ? x.message : String(x); }
    if (lauf.ab || !einstWin) throw new Error('Anmeldung abgebrochen.'); // Fenster zu bzw. „Abbrechen“ während des Probe-Abrufs
    fzLogin = { marke: p.fahrzeug.marke, clientId: p.fahrzeug.clientId, token: neu };
    log('Fahrzeug: Anmeldung bei ' + m.name + ' erfolgreich' + (fehler ? ' (Probe-Abruf: ' + fehler + ')' : ''));
    return { ok: true, angemeldet: true, text: 'Angemeldet bei ' + m.name + (km != null ? ' – km-Stand ' + deZahl(km) : '') + '.' + (fehler ? ' Der km-Stand ließ sich noch nicht abrufen: ' + fehler : '') + (hinweis ? ' ' + hinweis : '') + ' Bitte jetzt „Speichern“.' };
  } catch (x) { return { ok: false, text: x && x.message ? x.message : String(x) }; }
  finally { if (fzLaeuft === lauf) fzLaeuft = null; }
});
ipcMain.handle('einst:anmeldenAbbrechen', (ev) => { if (!einstWin || ev.sender !== einstWin.webContents) throw new Error('nicht erlaubt'); if (fzLaeuft) fzLaeuft.ab = true; });
ipcMain.handle('einst:speichern', async (ev, e) => {
  if (!einstWin || ev.sender !== einstWin.webContents) throw new Error('nicht erlaubt');
  let p; try { p = pruefeEingabe(e); } catch (x) { return { ok: false, text: x.message }; }
  // WebDAV: Adresse prüfen (und bei bloßer Startadresse den richtigen Pfad ergänzen), bevor gespeichert wird
  if (p.speicher.art === 'webdav') {
    try { p.speicher.url = await webdavFinden(p.speicher.url, p.speicher.benutzer, p.geheim.webdav || geheim('webdav')); }
    catch (x) { return { ok: false, text: x.message }; }
  }
  const stand = () => JSON.stringify([cfg.speicher, cfg.fahrzeug, cfg.geheim.webdav, ...FZ_GEHEIM.map((k) => cfg.geheim[k]), cfg.geheim.claude, cfg.geheim.kalender]);
  const vorher = stand();
  const ersterStart = !eingerichtet();
  if (p.speicher.art !== cfg.speicher.art || p.speicher.ordner !== cfg.speicher.ordner || p.speicher.url !== cfg.speicher.url || p.speicher.unterordner !== cfg.speicher.unterordner) sperreLoesen();
  const markeNeu = p.fahrzeug.marke !== cfg.fahrzeug.marke;
  const fzNeu = markeNeu || p.fahrzeug.clientId !== cfg.fahrzeug.clientId;
  cfg.speicher = p.speicher; cfg.fahrzeug = p.fahrzeug; cfg.autostart = p.autostart;
  cfg.renault = p.fahrzeug.marke === 'renault' ? { email: p.fahrzeug.email, vin: p.fahrzeug.vin, land: p.fahrzeug.land } : { email: '', vin: '', land: 'DE' };
  for (const [k, v] of Object.entries(p.geheim)) geheimSetzen(k, v);
  const fm = FZ().marke(cfg.fahrzeug.marke);
  if (fm.felder.includes('passwort') && !cfg.fahrzeug.email) geheimSetzen('renault', null);
  if (e && e.fzAbmelden) geheimSetzen('fztoken', null); // „Zugang entfernen“ hat Vorrang vor einer frischen Anmeldung
  else if (fzLogin && fzLogin.marke === cfg.fahrzeug.marke && fzLogin.clientId === cfg.fahrzeug.clientId) geheimSetzen('fztoken', fzLogin.token);
  else if (fzNeu) geheimSetzen('fztoken', null); // Anmeldung gehört zu Marke + Client-ID
  if (markeNeu) for (const k of ['renault', 'fzschluessel', 'fzsecret']) if (p.geheim[k] === undefined) geheimSetzen(k, null); // Zugang der alten Marke
  fzLogin = null;
  cfgSpeichern(); autostartSetzen(); trayMenue();
  const geaendert = vorher !== stand();
  if (ersterStart || geaendert || !kind) { neuStarten(); zeigen(); }
  return { ok: true, text: geaendert || ersterStart ? 'Gespeichert – leoBerTravelex startet neu.' : 'Gespeichert.' };
});
ipcMain.handle('einst:logs', (ev) => { if (!einstWin || ev.sender !== einstWin.webContents) throw new Error('nicht erlaubt'); fs.mkdirSync(LOGS, { recursive: true }); shell.openPath(LOGS); });
ipcMain.on('bt:einstellungen', (ev) => { if (win && ev.sender === win.webContents) einstellungenOeffnen(); });
ipcMain.on('status:einstellungen', (ev) => { if (win && ev.sender === win.webContents) einstellungenOeffnen(); });
ipcMain.on('status:nochmal', (ev) => { if (win && ev.sender === win.webContents) neuStarten(); });

// ---------- Infobereich (neben der Uhr)
function trayMenue() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'leoBerTravelex öffnen', click: zeigen },
    { label: 'Einstellungen …', click: einstellungenOeffnen },
    { type: 'separator' },
    { label: 'Mit Windows starten', type: 'checkbox', checked: !!cfg.autostart, enabled: WIN && app.isPackaged, click: (m) => { cfg.autostart = m.checked; cfgSpeichern(); autostartSetzen(); } },
    { label: 'Protokoll öffnen', click: () => { fs.mkdirSync(LOGS, { recursive: true }); shell.openPath(LOGS); } },
    { type: 'separator' },
    { label: 'Beenden', click: beenden },
  ]));
}
function autostartSetzen() {
  if (!WIN || !app.isPackaged) return;
  try { app.setLoginItemSettings({ openAtLogin: !!cfg.autostart, name: 'leoBerTravelex', args: ['--versteckt'] }); } catch (e) { log('Autostart: ' + e.message); }
}

// ---------- Beenden: Server speichert offene Änderungen, dann erst schließen
let beendenLaeuft = null;
function beenden() {
  if (beendenLaeuft) return beendenLaeuft;
  beendet = true;
  beendenLaeuft = (async () => {
    log('Beende …');
    try { if (tray) { tray.destroy(); tray = null; } } catch (e) { /* egal */ }
    clearTimeout(neustartTimer); neustartTimer = null;
    await _stoppen(); // auch einen gerade laufenden Start abbrechen
    await Promise.race([kette, new Promise((r) => setTimeout(r, 20000))]);
    await _stoppen(); sperreLoesen();
    app.exit(0);
  })();
  return beendenLaeuft;
}
app.on('before-quit', (e) => { if (!beendet || kind) { e.preventDefault(); beenden(); } });
app.on('window-all-closed', () => { /* läuft im Infobereich weiter */ });

app.whenReady().then(async () => {
  log('Start ' + VERSION + (app.isPackaged ? '' : ' (Entwicklung)') + ' · Server-Ordner ' + SERVER_DIR);
  if (!fs.existsSync(path.join(SERVER_DIR, 'server.js'))) throw new Error('Programmdateien unvollständig (' + path.join(SERVER_DIR, 'server.js') + ' fehlt) – bitte das Setup erneut ausführen.');
  Menu.setApplicationMenu(null);
  // nach einem Update den Service Worker der alten Fassung entfernen: ohne Netz (navigator.onLine false) liefert er sonst die gespeicherte
  // alte Oberfläche zum neuen lokalen Server, bis das Fenster neu lädt. Gerätespeicher (IndexedDB: Warteschlange, Belegbilder) bleibt.
  if (cfg.oberflaeche !== VERSION) {
    try { await session.defaultSession.clearStorageData({ storages: ['serviceworkers'] }); log('Update auf ' + VERSION + ': alter Service Worker entfernt'); } catch (e) { log('Service Worker entfernen: ' + e.message); }
    cfg.oberflaeche = VERSION; cfgSpeichern();
  }
  // Rechtschreibprüfung von Windows; keine Wörterbuch-Downloads von Google
  session.defaultSession.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
  tray = new Tray(nativeImage.createFromPath(BILD('tray.png')));
  tray.setToolTip('leoBerTravelex'); tray.on('click', zeigen); tray.on('double-click', zeigen);
  trayMenue(); autostartSetzen();
  // nach dem Ruhezustand sofort prüfen, ob inzwischen ein anderer PC die Daten benutzt
  powerMonitor.on('resume', () => { setTimeout(() => sperreTick(), 5000); });
  fensterBauen();
  if (!eingerichtet()) { serverStatus = { art: 'einrichten', text: '' }; statusZeigen(); einstellungenOeffnen(); return; }
  if (await serverStarten()) oberflaecheLaden();
}).catch((e) => {
  // mit Fenster: Fehler dort zeigen (Einstellungen/„Nochmal“ bleiben erreichbar); ohne Fenster: Meldung und beenden
  if (win && !win.isDestroyed()) { log('FEHLER beim Start: ' + ((e && (e.stack || e.message)) || e)); serverStatus = { art: 'fehler', text: 'Fehler beim Start: ' + ((e && e.message) || e) }; statusZeigen(); zeigen(); return; }
  startFehler('Fenster', e);
  if (!TEST) { try { if (tray) tray.destroy(); } catch (x) { /* egal */ } app.exit(1); }
});
if (TEST) global.btTest = { cfg: () => cfg, basis: () => basis, status: () => serverStatus, einstellungenOeffnen, beenden, neuStarten, fenster: () => win, einst: () => einstWin, pid: () => kind && kind.pid, lebend: () => LEBEND.size, sperreTick, webdavFinden, serverSeite, eigeneSeite, pruefeEingabe };
