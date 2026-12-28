'use strict';
// Server-Einstellungen auf dem eigenen Server (ab v2.55.2): node test/einst-datei.js
// Ein nachgebauter Dienst startet den Server wie systemd (Restart=always, $STATE_DIRECTORY) nach jedem Ende neu.
// Geprüft: Speichern in lib/einst-datei.js, Neustart, letzte Änderung gilt (.env gegen App), neuer Speicherort auf Probe, Fenster in der App.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs'); const path = require('path');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'einstdatei-' + process.pid);
const PORT = 3977, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort';
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined && !cond ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));

// WebDAV im Speicher; `kaputt` → alles außer der Prüfung schlägt mit 403 fehl
function dav(benutzer, passwort) {
  const F = new Map(), S = { F, kaputt: false, pw: passwort, abgelehnt: 0 };
  return new Promise((fertig) => {
    const s = http.createServer((req, res) => {
      const teile = []; req.on('data', (c) => teile.push(c)); req.on('end', () => {
        const u = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/+$/, '');
        if (req.headers.authorization !== 'Basic ' + Buffer.from(benutzer + ':' + S.pw).toString('base64')) { S.abgelehnt++; res.writeHead(401); return res.end(); }
        if (S.kaputt) { res.writeHead(S.kaputt === 503 ? 503 : 403); return res.end(); }
        if (req.method === 'PROPFIND') {
          const kinder = [...F.keys()].filter((k) => k.startsWith(u + '/') && !k.slice(u.length + 1).includes('/'));
          res.writeHead(207, { 'Content-Type': 'application/xml' });
          return res.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">' + ['' + u + '/'].concat(kinder).map((k, i) => `<d:response><d:href>${encodeURI(k)}</d:href><d:propstat><d:prop><d:resourcetype>${i ? '' : '<d:collection/>'}</d:resourcetype></d:prop></d:propstat></d:response>`).join('') + '</d:multistatus>');
        }
        if (req.method === 'MKCOL') { res.writeHead(201); return res.end(); }
        if (req.method === 'PUT') { const alt = F.get(u); if (req.headers['if-none-match'] === '*' && alt) { res.writeHead(412); return res.end(); } const e = '"' + (S.n = (S.n || 0) + 1) + '"'; F.set(u, { b: Buffer.concat(teile), e }); res.writeHead(201, { ETag: e }); return res.end(); }
        if (req.method === 'GET' || req.method === 'HEAD') { const f = F.get(u); if (!f) { res.writeHead(404); return res.end(); } res.writeHead(200, { ETag: f.e }); return res.end(req.method === 'GET' ? f.b : undefined); }
        if (req.method === 'DELETE') { F.delete(u); res.writeHead(204); return res.end(); }
        res.writeHead(405); res.end();
      });
    });
    s.listen(0, '127.0.0.1', () => { S.url = 'http://127.0.0.1:' + s.address().port + '/dav'; S.zu = () => { s.closeAllConnections(); s.close(); }; fertig(S); });
  });
}

// ---- Regeln ohne Server: jedes neu() ist ein Prozessstart mit der angegebenen .env
async function regeln() {
  console.log('Regeln der Einstellungs-Datei');
  const { einstDatei } = require('../lib/einst-datei');
  let nr = 0; const still = { log() {}, error() {} };
  const welt = (basis) => {
    const ordner = path.join(TMP, 'regeln-' + (++nr)); fs.mkdirSync(ordner, { recursive: true });
    const W = { env: Object.assign({}, basis), ordner, datei: () => JSON.parse(fs.readFileSync(path.join(ordner, 'einstellungen.json'), 'utf8')) };
    W.neu = () => { const env = Object.assign({ STATE_DIRECTORY: ordner }, W.env), E = einstDatei(env, still); E.anwenden(); E.env = env; return E; };
    W.ort = (E) => [E.env.WEBDAV_URL, E.env.WEBDAV_DIR, E.env.WEBDAV_USER, E.env.WEBDAV_PASSWORD].join('|');
    return W;
  };
  const envA = { WEBDAV_URL: 'https://a.example/dav', WEBDAV_USER: 'ua', WEBDAV_PASSWORD: 'p1', WEBDAV_DIR: 'BerTravelex' };
  const B = { WEBDAV_URL: 'https://b.example/dav', WEBDAV_USER: 'ub', WEBDAV_PASSWORD: 'pb', WEBDAV_DIR: 'Neu' };
  let W = welt(envA), E = W.neu();
  await E.setzen({}, { WEBDAV_DIR: 'Neu' }); E.bestaetigen();
  ok('eben gespeicherter Ort wird vom laufenden Prozess nicht bestätigt', W.datei().gruppen.speicher.probe === true);
  E = W.neu(); E.bestaetigen();
  W.env.WEBDAV_PASSWORD = 'tippfehler'; E = W.neu(); W.env.WEBDAV_PASSWORD = 'p2'; E = W.neu();
  ok('.env: nur Passwort neu → Ordner der App bleibt', W.ort(E) === 'https://a.example/dav|Neu|ua|p2' && !E.hinweis(), W.ort(E));
  W.env.WEBDAV_USER = 'ua2'; E = W.neu(); ok('.env: Benutzer neu → Ordner der App bleibt', W.ort(E) === 'https://a.example/dav|Neu|ua2|p2', W.ort(E));
  W.env.WEBDAV_DIR = 'Anders'; E = W.neu();
  ok('.env: Ordner neu → .env gilt, mit Hinweis', W.ort(E) === 'https://a.example/dav|Anders|ua2|p2' && /Jetzt: a\.example, Ordner Anders – vorher: a\.example, Ordner Neu/.test(E.hinweis()), E.hinweis());
  W = welt(envA); E = W.neu(); await E.setzen({}, B); E = W.neu(); E.bestaetigen(); W.env.WEBDAV_PASSWORD = 'pb2'; E = W.neu();
  ok('andere Cloud: neues Passwort in der .env gilt für den Zugang der App', W.ort(E) === 'https://b.example/dav|Neu|ub|pb2', W.ort(E));
  // neues Passwort, gleicher Ort
  W = welt(envA); E = W.neu(); await E.setzen({}, { WEBDAV_PASSWORD: 'p2' }); E = W.neu();
  ok('gleicher Ort, Störung: neues Passwort bleibt', E.verwerfen('HTTP 503') === '' && W.ort(W.neu()).endsWith('|p2'));
  // Anbieterwechsel: neuer kurz gestört, alter schon gekündigt
  W = welt(envA); E = W.neu(); await E.setzen({}, B); E = W.neu();
  ok('neuer Ort gestört → vorheriger mit Hinweis', !!E.verwerfen('HTTP 503') && W.ort(E = W.neu()).startsWith('https://a.example') && /b\.example.*a\.example/.test(E.hinweis()) && !/pb|p1/.test(E.hinweis()), E.hinweis());
  ok('vorheriger lehnt ab → neuer noch einmal', !!E.verwerfen('Anmeldung abgelehnt', 'auth') && W.ort(E = W.neu()).startsWith('https://b.example') && E.probe());
  E.bestaetigen(); ok('danach bestätigt, ohne Reste', !W.datei().verworfen && !W.datei().gruppen.speicher.probe && !E.hinweis());
  ok('bestätigt: weder Störung noch Ablehnung wechselt', E.verwerfen('x') === '' && E.verwerfen('x', 'auth') === '' && /EINST_APP=aus/.test(E.ausweg()) && !/pb|ub/.test(E.ausweg()));
  W = welt(envA); E = W.neu(); await E.setzen({}, B); E = W.neu(); E.verwerfen('HTTP 503'); E = W.neu(); E.bestaetigen();
  ok('vorheriger läuft → verworfener wird vergessen, Hinweis bleibt', !W.datei().verworfen && !!E.hinweis());
  W.env.WEBDAV_URL = 'https://c.example/dav'; E = W.neu(); ok('Hinweis endet, wenn der Speicherort auf dem Server geändert wird', !E.hinweis());
  // Bestätigung nicht schreibbar, dann neuer Wechsel: zurück geht es zum benutzten Ort
  W = welt(envA); E = W.neu(); await E.setzen({}, B); E = W.neu();
  const echt = fs.renameSync; const mit = async (test, f) => { fs.renameSync = (a, b) => { if (test(b)) throw Object.assign(new Error('voll'), { code: 'ENOSPC' }); return echt(a, b); }; try { return await f(); } finally { fs.renameSync = echt; } };
  await mit(() => true, () => E.bestaetigen()); ok('Bestätigung nicht schreibbar: bleibt auf Probe', W.datei().gruppen.speicher.probe === true);
  await E.setzen({}, { WEBDAV_DIR: 'Dritter' }); E = W.neu(); E.verwerfen('x'); E = W.neu();
  ok('zurück zum wirklich benutzten Ort, nicht zum älteren', W.ort(E) === 'https://b.example/dav|Neu|ub|pb', W.ort(E));
  // Schreibfehler: gemeldet = nichts geändert
  const w1 = await mit((z) => z.endsWith('einstellungen.json'), () => E.setzen({}, { WEBDAV_DIR: 'Vierter' }).then(() => 'ok', (x) => x.message));
  ok('Fehler gemeldet → nächster Start unverändert', /nicht speichern/.test(w1) && W.ort(W.neu()).includes('|Neu|') && !fs.readdirSync(W.ordner).some((n) => n.endsWith('.neu')), w1);
  const w2 = await mit((z) => z.endsWith('kopie.json'), () => E.setzen({}, { WEBDAV_DIR: 'Vierter' }).then(() => 'ok', (x) => x.message));
  ok('nur Kopie scheitert → gespeichert, keine veraltete Kopie', w2 === 'ok' && W.ort(W.neu()).includes('|Vierter|') && !fs.existsSync(path.join(W.ordner, 'einstellungen.kopie.json')), w2);
  fs.writeFileSync(path.join(W.ordner, 'einstellungen.json'), '{'); let m = ''; try { W.neu(); } catch (x) { m = x.message; }
  ok('beide Fassungen unlesbar → kein Start, Meldung mit Ausweg', /nicht lesbar.*EINST_APP=aus.*WEBDAV_DIR prüfen/.test(m), m);
  W.env.EINST_APP = 'aus'; ok('EINST_APP=aus: Hinweis nennt den gültigen Ort', /a\.example, Ordner BerTravelex/.test(W.neu().hinweis()));
  for (const x of [{ BT_DESKTOP: '1' }, { RENDER_SERVICE_ID: 'srv-x' }, { STATE_DIRECTORY: '' }]) { W = welt(Object.assign({}, envA, x)); E = W.neu(); ok('Datei aus bei ' + JSON.stringify(x), !E.an && !E.eigen && !E.hinweis()); }
}

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(path.join(TMP, 'state'), { recursive: true });
  const STATE = path.join(TMP, 'state'), DATEI = path.join(STATE, 'einstellungen.json');
  const A = await dav('a@firma.test', 'geheim-a'), B = await dav('b@firma.test', 'geheim-b');
  const ENVDATEI = { WEBDAV_URL: A.url, WEBDAV_USER: 'a@firma.test', WEBDAV_PASSWORD: 'geheim-a', WEBDAV_DIR: 'BerTravelex', RENAULT_EMAIL: 'alt@firma.test', RENAULT_PASSWORD: 'rn-geheim-123' };
  // ---- Dienst
  const D = { p: null, an: true, starts: 0, enden: [], out: '' };
  const start = () => {
    D.starts++;
    D.p = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({ PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(PORT), APP_PASSWORD: PW, NODE_ENV: 'test', BIND_HOST: '127.0.0.1', BT_TEST_HTTP: '1',
      STATE_DIRECTORY: STATE, DATA_DIR: STATE, RENAULT_GIGYA_URL: 'http://127.0.0.1:9', RENAULT_KAMEREON_URL: 'http://127.0.0.1:9' }, ENVDATEI), stdio: ['ignore', 'pipe', 'pipe'] });
    D.p.stdout.on('data', (d) => { D.out += d; }); D.p.stderr.on('data', (d) => { D.out += d; });
    D.p.on('exit', (code) => { D.enden.push(code); if (D.an) setTimeout(() => D.an && start(), 200); });
  };
  const da = async (ms = 20000) => { const ab = Date.now(); while (Date.now() - ab < ms) { try { if ((await fetch(URL0 + '/healthz')).ok) return true; } catch (_) { /* startet */ } await warte(100); } return false; };
  let cookie = '';
  const anmelden = async () => { const r = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' }); cookie = String(r.headers.get('set-cookie')).split(';')[0]; };
  const holen = async () => (await fetch(URL0 + '/api/einst', { headers: { Cookie: cookie } })).text();
  const post = async (p, body) => (await fetch(URL0 + p, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const neuDa = async (vorher, ms = 25000) => { const ab = Date.now(); while (Date.now() - ab < ms) { try { const e = JSON.parse(await holen()); if (e.gestartet !== vorher) return e; } catch (_) { /* startet */ } await warte(150); } return {}; };
  // Neustart von außen, wie nach „leober werte“
  const neustart = async () => { const v = JSON.parse(await holen()).gestartet; D.p.kill('SIGTERM'); return neuDa(v); };
  const renault = (x = {}) => ({ fahrzeug: Object.assign({ marke: 'renault', email: 'alt@firma.test', land: 'DE' }, x), geheim: {} });
  const spB = { url: B.url, benutzer: 'b@firma.test', passwort: 'geheim-b', unterordner: 'BerTravelex' };
  try {
    await regeln();
    start(); ok('Server startet', await da(), D.out); await anmelden();

    console.log('Fahrzeug speichern');
    let e = JSON.parse(await holen());
    ok('Speichern möglich, nicht bei Render', e.api === true && e.dienst === false && !e.hinweis, e);
    ok('noch keine Datei angelegt', !fs.existsSync(DATEI));
    let me = await (await fetch(URL0 + '/api/me', { headers: { Cookie: cookie } })).json();
    ok('eigener Server: keine Render-Stundengrenze in der Anzeige', me.wach === undefined && me.einstHinweis === undefined, me.wach);
    let r = await post('/api/einst/speichern', renault());
    ok('nur FAHRZEUG_* statt RENAULT_*: gespeichert', r.ok && r.neustart, r);
    e = await neuDa(e.gestartet);
    ok('Dienst sauber beendet (Code 0) und neu gestartet', D.enden[0] === 0 && D.starts === 2 && /Alles gespeichert/.test(D.out), D.enden);
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'renault', email: 'neu@firma.test', vin: 'VF1RFB00X12345678', land: 'AT' }, geheim: { passwort: 'rn-neu-456' } });
    ok('neuer Zugang gespeichert', r.ok && r.neustart && /unter 1 Minute/.test(r.text) && !JSON.stringify(r).includes('rn-neu'), r);
    e = await neuDa(r.gestartet);
    ok('nach dem Neustart gilt der neue Zugang', e.fahrzeug && e.fahrzeug.email === 'neu@firma.test' && e.fahrzeug.vin === 'VF1RFB00X12345678' && e.fahrzeug.land === 'AT' && e.gesetzt.passwort, e);
    ok('Speicherort unverändert', e.speicher.url === A.url && e.speicher.benutzer === 'a@firma.test');
    ok('Datei nur für den Dienst lesbar', (fs.statSync(DATEI).mode & 0o777) === 0o600 && (fs.statSync(path.join(STATE, 'einstellungen.kopie.json')).mode & 0o777) === 0o600);
    ok('keine Geheimnisse in Antwort und Protokoll', !/rn-neu|rn-geheim|geheim-a/.test(await holen()) && !/rn-neu|rn-geheim|geheim-a/.test(D.out));
    ok('keine Geheimnisse im Datenspeicher', ![...A.F.values()].some((f) => f.b.includes('rn-neu-456')) && ![...A.F.keys()].some((k) => /einstellungen/.test(k)));
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'renault', email: 'neu@firma.test', vin: 'VF1RFB00X12345678', land: 'AT' }, geheim: {} });
    ok('ohne Änderung kein Neustart', r.ok && r.neustart === false, r);

    console.log('Letzte Änderung gilt');
    e = await neustart();
    ok('Neustart ohne Änderung: App-Werte bleiben', e.fahrzeug.email === 'neu@firma.test');
    ENVDATEI.RENAULT_EMAIL = 'server@firma.test'; ENVDATEI.RENAULT_PASSWORD = 'rn-server-789';
    e = await neustart();
    ok('auf dem Server geändert → .env gilt für die ganze Gruppe', e.fahrzeug.email === 'server@firma.test' && e.fahrzeug.vin === '' && e.fahrzeug.land === 'DE', e.fahrzeug);
    ok('abgelöste Werte aus der Datei entfernt', !fs.readFileSync(DATEI, 'utf8').includes('rn-neu-456'));

    console.log('Speicherort');
    ok('Daten im bisherigen Speicher', !!(await post('/api/ops', { ops: [{ op: 'set', id: 'y2026-m12', data: { v: 1, ov: { C13: { v: 'Vorhanden' } } } }] })));
    r = await post('/api/einst/speichern', Object.assign({ speicher: spB }, renault({ email: 'server@firma.test' })));
    ok('leerer neuer Speicher: Rückfrage', r.ok === false && r.leer === true, r);
    // neuer Speicher fällt zwischen Prüfung und Neustart aus
    r = await post('/api/einst/speichern', Object.assign({ speicher: spB, leerOk: true }, renault({ email: 'server@firma.test' })));
    B.kaputt = true;
    ok('Wechsel gespeichert (auf Probe)', r.ok && r.neustart && JSON.parse(fs.readFileSync(DATEI, 'utf8')).gruppen.speicher.probe === true, r);
    e = await neuDa(r.gestartet, 70000);
    ok('neuer Speicher nicht nutzbar → vorheriger gilt wieder, mit Hinweis', e.speicher && e.speicher.url === A.url && /neuen Speicherort .*nicht starten/.test(e.hinweis || ''), e);
    me = await (await fetch(URL0 + '/api/me', { headers: { Cookie: cookie } })).json();
    ok('Hinweis auch für Verbindungsfenster und App-Start', me.einstHinweis === e.hinweis);
    ok('Hinweis ohne Geheimnisse', !/geheim-/.test(JSON.stringify(e)));
    ok('Fahrzeug-Zugang bleibt', e.fahrzeug.email === 'server@firma.test');
    B.kaputt = false;
    r = await post('/api/einst/speichern', Object.assign({ speicher: spB, leerOk: true }, renault({ email: 'server@firma.test' })));
    e = await neuDa(r.gestartet);
    let d = JSON.parse(fs.readFileSync(DATEI, 'utf8'));
    ok('Wechsel gelungen und bestätigt', e.speicher.url === B.url && e.speicher.benutzer === 'b@firma.test' && !e.hinweis && !d.gruppen.speicher.probe && !('vorher' in d.gruppen.speicher), e);
    ok('alte Daten bleiben im alten Speicher', [...A.F.keys()].some((k) => /db\/y2026\.json$/.test(k)));
    // bestätigter Speicher gestört → nie still zurück zum alten
    B.kaputt = true; const n = D.starts; D.p.kill('SIGTERM'); await warte(3500);
    d = JSON.parse(fs.readFileSync(DATEI, 'utf8'));
    ok('Störung am bestätigten Speicher: kein Wechsel zurück, Dienst versucht es weiter', D.starts > n && d.gruppen.speicher && d.gruppen.speicher.werte.WEBDAV_URL === B.url && !d.hinweis, [D.starts - n, D.enden]);
    B.kaputt = false; ok('danach wieder da', await da(30000)); await anmelden();
    ok('… mit dem neuen Speicher', JSON.parse(await holen()).speicher.url === B.url);
    // Passwort beim Anbieter geändert: in der App neu eingetragen, während des Neustarts ist die Cloud gestört
    B.pw = 'geheim-b2'; B.abgelehnt = 0;
    fetch(URL0 + '/api/ops', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: [{ op: 'set', id: 'y2026-m11', data: { v: 1, ov: { C13: { v: 'Offen' } } } }] }) }).catch(() => {}); // lässt sich nicht mehr speichern
    await warte(300);
    r = await post('/api/einst/speichern', Object.assign({ speicher: Object.assign({}, spB, { passwort: 'geheim-b2' }) }, renault({ email: 'server@firma.test' })));
    if (!r.ok && r.leer) r = await post('/api/einst/speichern', Object.assign({ speicher: Object.assign({}, spB, { passwort: 'geheim-b2' }), leerOk: true }, renault({ email: 'server@firma.test' })));
    ok('neues Passwort, gleicher Ort: gespeichert', r.ok && r.neustart, r);
    const n2 = D.starts; B.kaputt = 503; for (let i = 0; i < 100 && D.starts === n2; i++) await warte(100);
    ok('Beenden sendet nicht hunderte abgelehnte Anmeldungen', D.starts > n2 && B.abgelehnt > 0 && B.abgelehnt < 25, B.abgelehnt);
    await warte(2500); B.kaputt = false; e = await neuDa(r.gestartet, 60000);
    ok('nach der Störung läuft es mit dem neuen Passwort', e.speicher && e.speicher.url === B.url && !e.hinweis && !JSON.parse(fs.readFileSync(DATEI, 'utf8')).gruppen.speicher.probe, e);
    // Passwort noch einmal geändert, diesmal auf dem Server eingetragen: der Speicher der App bleibt
    B.pw = 'geheim-b3'; ENVDATEI.WEBDAV_PASSWORD = 'geheim-b3'; e = await neustart();
    ok('neues Passwort in der .env: Speicherort der App bleibt', e.speicher && e.speicher.url === B.url && e.speicher.benutzer === 'b@firma.test', e.speicher);
    ENVDATEI.WEBDAV_PASSWORD = 'geheim-a'; B.pw = 'geheim-a'; e = await neustart();
    r = await post('/api/einst/speichern', Object.assign({ speicher: { url: A.url, benutzer: 'a@firma.test', passwort: 'geheim-a', unterordner: 'BerTravelex' } }, renault({ email: 'server@firma.test' })));
    e = await neuDa(r.gestartet);
    ok('zurück auf den Speicher der .env: Datei hält keine Kopie davon', e.speicher.url === A.url && !JSON.parse(fs.readFileSync(DATEI, 'utf8')).gruppen.speicher, e);

    console.log('Notausgang und beschädigte Datei');
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'renault', email: 'app@firma.test', land: 'DE' }, geheim: { passwort: 'rn-app-1' } });
    e = await neuDa(r.gestartet); ok('App-Zugang aktiv', e.fahrzeug.email === 'app@firma.test');
    fs.writeFileSync(DATEI, '');
    e = await neustart(); ok('Datei leer → Kopie gilt', e.fahrzeug.email === 'app@firma.test');
    ENVDATEI.EINST_APP = 'aus'; e = await neustart();
    ok('EINST_APP=aus: nur .env, Speichern gesperrt, Datei bleibt', e.fahrzeug.email === 'server@firma.test' && e.api === false && fs.existsSync(path.join(STATE, 'einstellungen.kopie.json')), e);
    r = await post('/api/einst/speichern', renault({ email: 'server@firma.test' }));
    ok('Meldung ohne Render', r.ok === false && !/Render/.test(r.text), r);

    console.log('Fenster in der App');
    const { chromium } = require('playwright'); const browser = await chromium.launch();
    try {
      const ctx = await browser.newContext(); const [cn, cv] = cookie.split(/=(.*)/s);
      await ctx.addCookies([{ name: cn, value: cv, url: URL0 }]);
      const auf = async () => {
        const a = await ctx.newPage(); const err = []; a.on('pageerror', (x) => err.push(x.message)); a.fehler = err;
        await a.goto(URL0 + '/'); await a.waitForFunction(() => typeof window.btSrvEinst === 'function' && document.querySelector('#modal'), null, { timeout: 20000 });
        await a.evaluate(() => window.btSrvEinst());
        await a.waitForFunction(() => { const s = document.getElementById('seMarke'); return s && s.options.length > 5; }, null, { timeout: 15000 });
        return a;
      };
      let a = await auf();
      ok('ohne Ablage: Hinweis ohne Render, Speichern gesperrt', await a.isVisible('#seOhneAblage') && await a.isHidden('#seOhneApi') && await a.isDisabled('#seSpeichern'));
      await a.close();
      delete ENVDATEI.EINST_APP; await neustart();
      a = await auf(); a.on('dialog', (x) => x.accept());
      ok('mit Ablage: kein Hinweis, Speichern frei', await a.isHidden('#seOhneAblage') && await a.isHidden('#seOhneApi') && await a.isEnabled('#seSpeichern') && await a.inputValue('#seF_email') === 'app@firma.test');
      await a.fill('#seF_vin', 'VF1RFB00X12345678'); await a.click('#seSpeichern');
      await a.waitForFunction(() => /✓ Gespeichert|✗/.test(document.getElementById('seGMsg').textContent), null, { timeout: 40000 }).catch(() => {});
      ok('Speichern in der App: neu gestartet, Wert übernommen', /✓ Gespeichert/.test(await a.textContent('#seGMsg')) && await a.inputValue('#seF_vin') === 'VF1RFB00X12345678', await a.textContent('#seGMsg'));
      ok('keine Skriptfehler', a.fehler.length === 0, a.fehler);
      const s = await ctx.newPage(); await s.goto(URL0 + '/einstellungen'); await s.waitForFunction(() => document.getElementById('fMarke').options.length > 5);
      ok('Seite /einstellungen: Speichern frei, kein Hinweis', await s.isHidden('#ohneApi') && await s.isHidden('#ohneAblage') && await s.isEnabled('#gSpeichern'));
    } finally { await browser.close(); }
  } catch (x) { fehler++; console.log('  ✗ Abbruch: ' + (x && x.stack) + '\n' + D.out.slice(-1500)); }
  D.an = false; if (D.p.exitCode === null) { D.p.kill('SIGTERM'); await Promise.race([new Promise((r) => D.p.on('exit', r)), warte(8000)]); }
  A.zu(); B.zu(); fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fehler ? `\n${fehler} Fehler` : '\nAlles in Ordnung');
  process.exit(fehler ? 1 : 0);
})();
