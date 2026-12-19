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

// ---------- Einstellungen
const CFG_DATEI = path.join(UD, 'einstellungen.json');
const CFG0 = () => ({
  speicher: { art: '', ordner: '', url: 'https://magentacloud.de/remote.php/webdav', benutzer: '', unterordner: 'leoBerTravelex-Programm' },
  renault: { email: '', vin: '', land: 'DE' },
  autostart: true, port: 0, fenster: null, hinweisGezeigt: false, id: crypto.randomBytes(8).toString('hex'),
  geheim: {}, // app, webdav, renault, claude, kalender – verschlüsselt
});
let cfg = CFG0();
try { const r = JSON.parse(fs.readFileSync(CFG_DATEI, 'utf8')); cfg = Object.assign(CFG0(), r, { speicher: Object.assign(CFG0().speicher, r.speicher || {}), renault: Object.assign(CFG0().renault, r.renault || {}), geheim: Object.assign({}, r.geheim || {}) }); } catch (e) { /* erster Start */ }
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
  } else app.quit();
  return;
}
try { fs.mkdirSync(UD, { recursive: true }); fs.writeFileSync(PID_DATEI, String(process.pid)); } catch (e) { /* egal */ }
app.on('second-instance', (_e, argv) => { if (argv.includes('--beenden')) return beenden(); zeigen(); });
if (process.argv.includes('--beenden')) { app.quit(); return; }
if (WIN) app.setAppUserModelId(AUMID);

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
function portFrei(p) {
  return new Promise((r) => { const s = net.createServer(); s.once('error', () => r(false)); s.listen(p, '127.0.0.1', () => s.close(() => r(true))); });
}
async function portWaehlen() {
  // fester Port je Installation: Fenster-Einstellungen und Offline-Speicher der Oberfläche hängen an der Adresse.
  // Ist er belegt (fremdes Programm), nur für diesen Lauf einen anderen nehmen – nicht speichern.
  if (!cfg.port) { cfg.port = 41000 + crypto.randomInt(0, 8000); cfgSpeichern(); }
  for (let i = 0; i < 6; i++) { if (await portFrei(cfg.port)) return cfg.port; await new Promise((r) => setTimeout(r, 500)); }
  for (let i = 0; i < 20; i++) { const p = 41000 + crypto.randomInt(0, 8000); if (await portFrei(p)) { log('Port ' + cfg.port + ' belegt – nehme für diesen Lauf ' + p); return p; } }
  throw new Error('Kein freier Port gefunden.');
}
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
  if (cfg.renault.email && geheim('renault')) Object.assign(e, { RENAULT_EMAIL: cfg.renault.email, RENAULT_PASSWORD: geheim('renault'), RENAULT_VIN: cfg.renault.vin || '', RENAULT_COUNTRY: cfg.renault.land || 'DE' });
  if (geheim('claude')) e.ANTHROPIC_API_KEY = geheim('claude');
  if (geheim('kalender')) e.KALENDER_ICS_URL = geheim('kalender');
  if (TEST) for (const k of ['RENAULT_GIGYA_URL', 'RENAULT_KAMEREON_URL', 'RENAULT_TAKT_MS', 'BT_JETZT']) if (process.env[k]) e[k] = process.env[k];
  return e;
}
// Startet den Server, falls keiner läuft (nur innerhalb der Kette aufrufen)
async function _starten() {
  if (kind || beendet) return !!kind;
  if (!eingerichtet()) { serverStatus = { art: 'einrichten', text: '' }; statusZeigen(); return false; }
  serverStatus = { art: 'startet', text: 'leoBerTravelex wird gestartet …' }; statusZeigen();
  const sp = await sperrePruefen();
  if (sp === 'geaendert') return false;
  if (!sp) { beenden(); return false; }
  let k, env;
  try { const port = await portWaehlen(); env = serverEnv(port); }
  catch (e) { log('Start fehlgeschlagen: ' + e.message); sperreLoesen(); serverStatus = { art: 'fehler', text: e.message }; statusZeigen(); return false; }
  k = fork(path.join(SERVER_DIR, 'server.js'), [], { cwd: SERVER_DIR, env, execPath: process.execPath, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  kind = k; startLaeuft = true;
  LEBEND.add(k); k.once('exit', () => LEBEND.delete(k));
  let fehler = '';
  k.stdout.on('data', (d) => logIn('server.log', d.toString('utf8')));
  k.stderr.on('data', (d) => { const t = d.toString('utf8'); logIn('server.log', t); fehler = (fehler + t).slice(-600); });
  k.on('error', (e) => log('Server-Prozess: ' + e.message));
  const ok = await new Promise((r) => {
    const zeit = setTimeout(() => r({ fehler: 'Der Server hat nicht innerhalb von 2 Minuten gestartet.' }), 120000);
    k.on('message', (m) => { if (m && m.bereit) { clearTimeout(zeit); r({ port: m.port }); } else if (m && m.fehler) { clearTimeout(zeit); r({ fehler: m.fehler }); } });
    k.once('exit', (c) => { clearTimeout(zeit); r({ fehler: 'Server beendet (Code ' + c + ')' + (fehler ? ': ' + fehler.trim().split('\n').pop() : '') }); });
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
    sperreLoesen();
    serverStatus = { art: 'fehler', text: ok.fehler }; statusZeigen();
    return false;
  }
  if (kind !== k || beendet) { await stoppe(k); return false; } // während des Starts gestoppt (Neustart/Beenden)
  basis = 'http://127.0.0.1:' + ok.port;
  try { await anmelden(); } catch (e) { log(e.message); }
  serverStatus = { art: 'laeuft', text: '' };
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
const eigeneSeite = (url) => { try { const u = new URL(url); return (basis && u.origin === basis) || u.protocol === 'blob:' || u.protocol === 'file:' || u.protocol === 'about:'; } catch (e) { return false; } };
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
  wc.on('will-navigate', (e, url) => { if (eigeneSeite(url)) return; e.preventDefault(); extern(url); });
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
  win.once('ready-to-show', () => { if (!process.argv.includes('--versteckt') || !eingerichtet()) zeigen(); });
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
  einstWin.on('closed', () => { einstWin = null; if (!eingerichtet() && !beendet && !TEST) beenden(); });
}
// Was das Einstellungsfenster sieht: nie die Geheimnisse selbst, nur ob sie gesetzt sind
const einstSicht = () => ({
  version: VERSION, erstesMal: !eingerichtet(), verschluesselt: kannVerschl(), pc: os.hostname(),
  speicher: Object.assign({}, cfg.speicher, { datenOrdner: cfg.speicher.ordner ? datenOrdner() : '' }),
  renault: Object.assign({}, cfg.renault), autostart: !!cfg.autostart, autostartMoeglich: WIN && app.isPackaged,
  gesetzt: { webdav: !!geheim('webdav'), renault: !!geheim('renault'), claude: !!geheim('claude'), kalender: !!geheim('kalender') },
  logs: LOGS,
});
const txt = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
// Wählt jemand den Datenordner „…\leoBerTravelex“ selbst (z. B. am zweiten PC), nicht „…\leoBerTravelex\leoBerTravelex“ anlegen
function ordnerNormal(o) {
  if (!o) return o;
  const daten = (d) => ['db', 'meta', 'programm-sperre.json'].some((n) => fs.existsSync(path.join(d, n)));
  return /^leobertravelex$/i.test(path.basename(o)) && daten(o) && !daten(path.join(o, 'leoBerTravelex')) ? path.dirname(o) : o;
}
function pruefeEingabe(e) {
  const s = e && e.speicher || {}, rn = e && e.renault || {};
  const art = s.art === 'webdav' ? 'webdav' : s.art === 'ordner' ? 'ordner' : '';
  const out = { speicher: { art, ordner: ordnerNormal(txt(s.ordner, 1000)), url: txt(s.url, 500), benutzer: txt(s.benutzer, 200), unterordner: txt(s.unterordner, 120).replace(/^[\\/]+|[\\/]+$/g, '') || 'leoBerTravelex-Programm' },
    renault: { email: txt(rn.email, 200), vin: txt(rn.vin, 17).toUpperCase(), land: /^[A-Z]{2}$/.test(txt(rn.land, 2).toUpperCase()) ? txt(rn.land, 2).toUpperCase() : 'DE' },
    geheim: {}, autostart: e && e.autostart !== false };
  for (const k of ['webdav', 'renault', 'claude', 'kalender']) {
    const g = e && e.geheim && e.geheim[k];
    if (g === null) out.geheim[k] = null; // löschen
    else if (typeof g === 'string' && g.trim()) out.geheim[k] = g.trim().slice(0, 2000);
  }
  if (!art) throw new Error('Bitte einen Speicherort wählen.');
  if (art === 'ordner') {
    if (!out.speicher.ordner || !path.isAbsolute(out.speicher.ordner)) throw new Error('Bitte einen Ordner wählen.');
  } else {
    let u; try { u = new URL(out.speicher.url); } catch (x) { throw new Error('WebDAV-Adresse ist ungültig.'); }
    if (u.protocol !== 'https:') throw new Error('WebDAV-Adresse muss mit https:// beginnen.');
    if (!out.speicher.benutzer) throw new Error('Bitte den WebDAV-Benutzernamen eintragen.');
    if (!out.geheim.webdav && !geheim('webdav')) throw new Error('Bitte das WebDAV-Passwort eintragen.');
    if (/[\\]|\.\./.test(out.speicher.unterordner)) throw new Error('Unterordner ungültig.');
    // „BerTravelex“ ist der Ordner der Webversion – zwei Server auf denselben Dateien würden sich gegenseitig überschreiben
    if (/^bertravelex$/i.test(out.speicher.unterordner)) throw new Error('Der Unterordner „BerTravelex“ gehört zur Webversion – bitte einen eigenen wählen (z. B. leoBerTravelex-Programm).');
  }
  if (out.renault.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.renault.email)) throw new Error('Renault: E-Mail-Adresse ist ungültig.');
  if (out.renault.email && !out.geheim.renault && !geheim('renault')) throw new Error('Renault: bitte das Passwort eintragen (oder die E-Mail leer lassen).');
  if (out.renault.vin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(out.renault.vin)) throw new Error('Renault: die Fahrgestellnummer (VIN) hat 17 Zeichen (ohne I, O, Q) – oder leer lassen.');
  if (out.geheim.kalender) { let u; try { u = new URL(out.geheim.kalender.replace(/^webcal:/i, 'https:')); } catch (x) { throw new Error('Kalender-Adresse ist ungültig.'); } if (u.protocol !== 'https:') throw new Error('Kalender-Adresse muss mit https:// oder webcal:// beginnen.'); }
  return out;
}
// WebDAV-Zugang finden: viele tragen nur die Startadresse der Cloud ein („https://cloud.firma.de“) – dann die üblichen
// Nextcloud/ownCloud-Pfade versuchen. Ergebnis: funktionierende Adresse, sonst ein verständlicher Fehler.
async function webdavFinden(url, user, pw) {
  const auth = 'Basic ' + Buffer.from(user + ':' + pw).toString('base64');
  const probe = async (u) => {
    try {
      const r = await fetch(u.replace(/\/+$/, '') + '/', { method: 'PROPFIND', headers: { Authorization: auth, Depth: '0', 'Content-Type': 'application/xml' }, body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>', signal: AbortSignal.timeout(20000) });
      return r.status;
    } catch (e) { return 0; }
  };
  const roh = url.replace(/\/+$/, '');
  let st = await probe(roh);
  if (st === 207) return roh;
  const ohnePfad = (() => { try { return new URL(roh).pathname.replace(/\/+$/, '') === ''; } catch (e) { return false; } })();
  if (ohnePfad) {
    for (const k of ['/remote.php/dav/files/' + encodeURIComponent(user), '/remote.php/webdav']) {
      const s2 = await probe(roh + k);
      if (s2 === 207) return roh + k;
      if (s2 === 401) st = 401;
    }
  }
  if (st === 401) throw new Error('Benutzername oder Passwort falsch (bei Nextcloud/MagentaCLOUD mit Zwei-Faktor-Anmeldung ein App-Passwort anlegen).');
  if (st === 0) throw new Error('Die Cloud ist nicht erreichbar – Adresse und Internetverbindung prüfen.');
  throw new Error('Unter dieser Adresse ist kein WebDAV-Zugang (Antwort ' + st + '). Nextcloud: https://<server>/remote.php/dav/files/<benutzer> · MagentaCLOUD: https://magentacloud.de/remote.php/webdav');
}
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
ipcMain.handle('einst:renaultTest', async (ev, e) => {
  if (!einstWin || ev.sender !== einstWin.webContents) throw new Error('nicht erlaubt');
  try {
    const p = pruefeEingabe(Object.assign({}, e, { speicher: { art: 'ordner', ordner: os.homedir() } }));
    if (!p.renault.email) return { ok: false, text: 'Bitte zuerst E-Mail und Passwort des Renault-Kontos eintragen.' };
    const renault = require(path.join(SERVER_DIR, 'lib', 'renault.js'));
    const r = await Promise.race([
      renault.readOdometer({ email: p.renault.email, password: p.geheim.renault || geheim('renault'), vin: p.renault.vin, country: p.renault.land }, {}),
      new Promise((_r, j) => setTimeout(() => j(new Error('Keine Antwort von Renault (60 s).')), 60000)),
    ]);
    const km = r && (r.km != null ? r.km : r.odometer);
    return { ok: true, text: 'Verbindung klappt' + (km != null ? ': km-Stand ' + Number(km).toLocaleString('de-DE') : '') + (r && r.cache && r.cache.vin ? ' · Fahrzeug …' + String(r.cache.vin).slice(-6) : '') + '.' };
  } catch (x) { return { ok: false, text: 'Renault: ' + (x && x.message ? x.message : x) }; }
});
ipcMain.handle('einst:speichern', async (ev, e) => {
  if (!einstWin || ev.sender !== einstWin.webContents) throw new Error('nicht erlaubt');
  let p; try { p = pruefeEingabe(e); } catch (x) { return { ok: false, text: x.message }; }
  // WebDAV: Adresse prüfen (und bei bloßer Startadresse den richtigen Pfad ergänzen), bevor gespeichert wird
  if (p.speicher.art === 'webdav') {
    try { p.speicher.url = await webdavFinden(p.speicher.url, p.speicher.benutzer, p.geheim.webdav || geheim('webdav')); }
    catch (x) { return { ok: false, text: x.message }; }
  }
  const vorher = JSON.stringify([cfg.speicher, cfg.renault, cfg.geheim.webdav, cfg.geheim.renault, cfg.geheim.claude, cfg.geheim.kalender]);
  const ersterStart = !eingerichtet();
  if (p.speicher.art !== cfg.speicher.art || p.speicher.ordner !== cfg.speicher.ordner || p.speicher.url !== cfg.speicher.url || p.speicher.unterordner !== cfg.speicher.unterordner) sperreLoesen();
  cfg.speicher = p.speicher; cfg.renault = p.renault; cfg.autostart = p.autostart;
  for (const [k, v] of Object.entries(p.geheim)) geheimSetzen(k, v);
  if (!cfg.renault.email) geheimSetzen('renault', null);
  cfgSpeichern(); autostartSetzen(); trayMenue();
  const geaendert = vorher !== JSON.stringify([cfg.speicher, cfg.renault, cfg.geheim.webdav, cfg.geheim.renault, cfg.geheim.claude, cfg.geheim.kalender]);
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
  log('Start ' + VERSION + (app.isPackaged ? '' : ' (Entwicklung)'));
  Menu.setApplicationMenu(null);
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
});
if (TEST) global.btTest = { cfg: () => cfg, basis: () => basis, status: () => serverStatus, einstellungenOeffnen, beenden, neuStarten, fenster: () => win, einst: () => einstWin, pid: () => kind && kind.pid, lebend: () => LEBEND.size, sperreTick, webdavFinden };
