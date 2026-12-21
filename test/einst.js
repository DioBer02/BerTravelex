'use strict';
// Test der Einstellungsseite der Webversion (ab v2.43): node test/einst.js
// Startet den Server mit lokalem Ordner, nachgebauter Render-API, nachgebautem WebDAV und nachgebauter Ford-Schnittstelle
// und prüft /api/einst*, die Browser-Anmeldung über /fahrzeug/rueckruf, das Speichern (PUT/DELETE/Deploy) und die Seite.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs'); const path = require('path');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'einst-' + process.pid);
const PORT = 3970, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort';
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined && !cond ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));

function server(h) {
  const s = http.createServer((req, res) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => h(req, res, d)); });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => { s.url = 'http://127.0.0.1:' + s.address().port; r(s); }));
}

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  // ---- Render-API
  const RENDER = { log: [], status: 200, werte: { RENAULT_EMAIL: 'alt@firma.test', RENAULT_PASSWORD: 'rn-geheim-123', APP_PASSWORD: PW } };
  const RS = await server((req, res, d) => {
    RENDER.log.push({ m: req.method, p: req.url, auth: req.headers.authorization, body: d ? JSON.parse(d) : null });
    const st = req.headers.authorization !== 'Bearer rnd-schluessel' ? 401 : RENDER.status !== 200 ? RENDER.status : req.method === 'DELETE' ? 204 : req.method === 'POST' ? 201 : 200;
    const k = decodeURIComponent((/\/env-vars\/([^/?]+)$/.exec(req.url) || [])[1] || '');
    if (st < 300 && k && req.method === 'PUT') RENDER.werte[k] = JSON.parse(d).value;
    if (st < 300 && k && req.method === 'DELETE') delete RENDER.werte[k];
    res.writeHead(st, { 'Content-Type': 'application/json' });
    res.end(st === 200 && req.method === 'GET' ? JSON.stringify(Object.entries(RENDER.werte).map(([key, value], i) => ({ envVar: { key, value }, cursor: 'c' + i }))) : '{}');
  });
  // ---- WebDAV (im Speicher, Nextcloud-artig unter /remote.php/dav/files/<benutzer>)
  const DAVF = new Map();
  const DAVPFAD = '/remote.php/dav/files/nutzer%40firma.test';
  const DS = await server((req, res, d) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/+$/, '');
    if (!req.url.startsWith(DAVPFAD)) { res.writeHead(405); return res.end(); }
    if (req.headers.authorization !== 'Basic ' + Buffer.from('nutzer@firma.test:dav-geheim').toString('base64')) { res.writeHead(401); return res.end(); }
    if (req.method === 'PROPFIND') {
      const kinder = [...DAVF.keys()].filter((k) => k.startsWith(u + '/') && !k.slice(u.length + 1).includes('/'));
      res.writeHead(207, { 'Content-Type': 'application/xml' });
      return res.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>' + new URL(req.url, 'http://x').pathname.replace(/\/*$/, '/') + '</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' + kinder.map((k) => '<d:response><d:href>' + k.split('/').map(encodeURIComponent).join('/') + '</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>').join('') + '</d:multistatus>');
    }
    if (req.method === 'MKCOL') { res.writeHead(201); return res.end(); }
    if (req.method === 'PUT') { DAVF.set(u, d); res.writeHead(201, { ETag: '"' + d.length + '-' + DAVF.size + '"' }); return res.end(); }
    if (req.method === 'GET' || req.method === 'HEAD') { if (!DAVF.has(u)) { res.writeHead(404); return res.end(); } res.writeHead(200, { ETag: '"x"' }); return res.end(req.method === 'GET' ? DAVF.get(u) : undefined); }
    if (req.method === 'DELETE') { DAVF.delete(u); res.writeHead(204); return res.end(); }
    res.writeHead(405); res.end();
  });
  // ---- Ford
  const FORD = { tausch: 0, abrufe: 0 };
  const FS = await server((req, res, d) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/token' && req.method === 'POST') {
      const q = new URLSearchParams(d); FORD.tausch++;
      const gut = q.get('client_id') === 'ford-id' && q.get('client_secret') === 'ford-geheim' && (q.get('code') === 'ford-code' ? !!q.get('code_verifier') && q.get('redirect_uri') === URL0 + '/fahrzeug/rueckruf' : q.get('grant_type') === 'refresh_token');
      res.writeHead(gut ? 200 : 400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(gut ? { access_token: 'ford-at', refresh_token: 'ford-rt' + FORD.tausch, expires_in: 1800 } : { error: 'invalid_grant' }));
    }
    if (u.pathname === '/fcon-query/v1/telemetry' && req.headers.authorization === 'Bearer ford-at') { FORD.abrufe++; res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ metrics: { odometer: { value: 23456.7, updateTime: new Date().toISOString() } } })); }
    res.writeHead(404); res.end();
  });

  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
    WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', KALENDER_ICS_URL: '', BT_TEST_HTTP: '1',
    RENAULT_EMAIL: 'alt@firma.test', RENAULT_PASSWORD: 'rn-geheim-123', RENAULT_GIGYA_URL: 'http://127.0.0.1:9', RENAULT_KAMEREON_URL: 'http://127.0.0.1:9',
    RENDER_API_URL: RS.url, RENDER_API_KEY: 'rnd-schluessel', RENDER_SERVICE_ID: 'srv-test',
    FORD_API_URL: FS.url, FORD_TOKEN_URL: FS.url + '/token' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  for (let i = 0; i < 100 && !/läuft auf/.test(out); i++) await warte(100);
  const ende = async () => { srv.kill('SIGTERM'); await new Promise((r) => srv.on('exit', r)); for (const s of [RS, DS, FS]) s.close(); fs.rmSync(TMP, { recursive: true, force: true }); };
  try {
    const lr = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(lr.headers.get('set-cookie')).split(';')[0];
    const get = (p, c = cookie) => fetch(URL0 + p, { headers: c ? { Cookie: c } : {}, redirect: 'manual' });
    const post = async (p, body, typ = 'application/json') => { const r = await fetch(URL0 + p, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': typ }, body: typeof body === 'string' ? body : JSON.stringify(body) }); return Object.assign(await r.json().catch(() => ({})), { _st: r.status }); };

    console.log('Lesen und Seite');
    ok('ohne Anmeldung: /api/einst 401', (await get('/api/einst', null)).status === 401);
    const s0 = await get('/einstellungen', null);
    ok('ohne Anmeldung: /einstellungen → /login', s0.status === 303 && /\/login/.test(s0.headers.get('location')));
    ok('/einstellungen.html nicht direkt', (await get('/einstellungen.html')).status === 404);
    const s1 = await get('/einstellungen');
    ok('/einstellungen angemeldet', s1.status === 200 && /Server-Einstellungen/.test(await s1.text()));
    const e0txt = await (await get('/api/einst')).text(); const e0 = JSON.parse(e0txt);
    ok('/api/einst: Render-API bereit, Rückruf-Adresse', e0.api === true && e0.rueckruf === URL0 + '/fahrzeug/rueckruf', e0);
    ok('/api/einst: Zugang ohne Geheimnisse', e0.fahrzeug.marke === 'renault' && e0.fahrzeug.email === 'alt@firma.test' && e0.gesetzt.passwort === true && !e0txt.includes('rn-geheim') && !e0txt.includes('rnd-schluessel'));
    ok('/api/einst: Opel nur im Programm', e0.marken.find((m) => m.k === 'opel').nurProgramm === true && e0.marken.find((m) => m.k === 'ford').nurProgramm === false);
    ok('POST ohne JSON-Typ → 415', (await post('/api/einst/speichern', '{}', 'text/plain'))._st === 415);

    console.log('Speichern ohne Rückfrage');
    { // Fund der Prüfung v2.46.1: Werte bei Render = laufender Prozess → keine Rückfrage „wartet noch auf den Neustart“
      const vorher = JSON.parse(JSON.stringify(RENDER.werte)); RENDER.log = [];
      const r0 = await post('/api/einst/speichern', { fahrzeug: { marke: 'renault', email: 'alt@firma.test', vin: 'VF1RFB00X12345678', land: 'DE' }, geheim: {} });
      ok('Render = laufender Prozess: ohne ausstehendOk gespeichert', r0.ok === true && r0.neustart === true && !r0.ausstehend && RENDER.werte.FAHRZEUG_VIN === 'VF1RFB00X12345678' && RENDER.log.some((x) => x.m === 'POST'), r0);
      RENDER.werte = vorher; // Ausgangslage für die folgenden Fälle (der Server läuft ohne echten Neustart weiter)
    }

    console.log('Speicher');
    const davU = DS.url;
    let r = await post('/api/einst/speicherTest', { speicher: { url: davU, benutzer: 'nutzer@firma.test', passwort: 'falsch', unterordner: 'BerTravelex' } });
    ok('WebDAV falsches Passwort', r.ok === false && /Passwort falsch/.test(r.text), r);
    r = await post('/api/einst/speicherTest', { speicher: { url: davU, benutzer: 'nutzer@firma.test', passwort: 'dav-geheim', unterordner: 'BerTravelex' } });
    ok('WebDAV-Test: Adresse ergänzt, leer', r.ok === true && r.url === davU + DAVPFAD && r.vorhanden === false, r);
    ok('Schreibtest wieder gelöscht', ![...DAVF.keys()].some((k) => /schreibtest/.test(k)));
    r = await post('/api/einst/speicherTest', { speicher: { url: 'ftp://x', benutzer: 'a', passwort: 'b' } });
    ok('ungültige Adresse', r.ok === false && /ungültig|https/.test(r.text), r);

    ok('Daten im bisherigen Speicher', (await post('/api/ops', { ops: [{ op: 'set', id: 'y2026-m12', data: { v: 1, ov: { C13: { v: 'Vorhanden' } } } }] }))._st === 200);
    RENDER.log = [];
    const sp = { url: davU, benutzer: 'nutzer@firma.test', passwort: 'dav-geheim', unterordner: 'BerTravelex' };
    r = await post('/api/einst/speichern', { speicher: sp, fahrzeug: { marke: 'renault', email: 'alt@firma.test', land: 'DE' }, geheim: {} });
    ok('leerer neuer Speicher braucht Bestätigung', r.ok === false && r.leer === true && RENDER.log.length === 0, r);
    r = await post('/api/einst/speichern', { speicher: sp, fahrzeug: { marke: 'renault', email: 'alt@firma.test', land: 'DE' }, geheim: {}, leerOk: true });
    const put = (k) => RENDER.log.find((x) => x.m === 'PUT' && x.p === '/services/srv-test/env-vars/' + k);
    const del = (k) => RENDER.log.some((x) => x.m === 'DELETE' && x.p === '/services/srv-test/env-vars/' + k);
    ok('gespeichert + Neustart', r.ok === true && r.neustart === true, r);
    ok('WebDAV-Werte bei Render gesetzt', put('WEBDAV_URL') && put('WEBDAV_URL').body.value === davU + DAVPFAD && put('WEBDAV_PASSWORD').body.value === 'dav-geheim' && put('WEBDAV_USER') && put('WEBDAV_DIR').body.value === 'BerTravelex', RENDER.log.map((x) => x.m + ' ' + x.p));
    ok('Renault-Zugang übernommen (FAHRZEUG_*), RENAULT_* gelöscht', put('FAHRZEUG_PASSWORT') && put('FAHRZEUG_PASSWORT').body.value === 'rn-geheim-123' && put('FAHRZEUG_EMAIL').body.value === 'alt@firma.test' && del('RENAULT_PASSWORD') && del('RENAULT_EMAIL'));
    ok('Deploy ohne Neubau', RENDER.log.some((x) => x.m === 'POST' && x.p === '/services/srv-test/deploys' && x.body.deployMode === 'deploy_only'));
    ok('Antwort ohne Geheimnisse', !JSON.stringify(r).includes('geheim'));
    RENDER.log = [];
    r = await post('/api/einst/speichern', { speicher: sp, fahrzeug: { marke: 'renault', email: 'alt@firma.test', land: 'DE' }, geheim: {}, leerOk: true });
    ok('zweites Speichern: nichts mehr zu setzen, aber Neustart (Render ≠ laufende Instanz)', r.ok && r.neustart && !RENDER.log.some((x) => x.m === 'PUT' || x.m === 'DELETE') && RENDER.log.some((x) => x.m === 'POST'), RENDER.log.map((x) => x.m + ' ' + x.p));
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'renault', email: 'neu@firma.test', land: 'DE' }, geheim: {} });
    ok('E-Mail geändert ohne Passwort → abgelehnt (altes Passwort nicht übernehmen)', r.ok === false && /Passwort für die geänderte E-Mail/.test(r.text), r);
    RENDER.log = [];
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'renault', email: 'alt@firma.test', vin: 'VF1RFB00X12345678', land: 'AT' }, geheim: {} });
    ok('Neustart noch ausstehend: Rückfrage statt still zurückdrehen (Fund v2.44)', r.ok === false && r.ausstehend === true && !RENDER.log.some((x) => x.m !== 'GET') && RENDER.werte.WEBDAV_URL === davU + DAVPFAD, r);
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'renault', email: 'alt@firma.test', vin: 'VF1RFB00X12345678', land: 'AT' }, geheim: {}, ausstehendOk: true });
    ok('Antwort nennt die auslösende Instanz (gestartet, Fund v2.44)', r.ok && r.gestartet === e0.gestartet, r);
    ok('VIN und Land bei Renault gespeichert', r.ok && RENDER.werte.FAHRZEUG_VIN === 'VF1RFB00X12345678' && RENDER.werte.FAHRZEUG_LAND === 'AT', RENDER.werte);

    console.log('Fahrzeug');
    r = await post('/api/einst/fahrzeugTest', { fahrzeug: { marke: 'ford', clientId: 'ford-id' }, geheim: { secret: 'ford-geheim' } });
    ok('Ford ohne Anmeldung: Hinweis', r.ok === false && /Im Browser anmelden/.test(r.text), r);
    r = await post('/api/einst/anmelden', { fahrzeug: { marke: 'opel' } });
    ok('Opel: nur im Windows-Programm', r.ok === false && /Windows-Programm/.test(r.text), r);
    r = await post('/api/einst/anmelden', { fahrzeug: { marke: 'ford', clientId: 'ford-id' }, geheim: {} });
    ok('Ford ohne Secret: Hinweis', r.ok === false && /Client-Secret/.test(r.text), r);
    r = await post('/api/einst/anmelden', { fahrzeug: { marke: 'ford', clientId: 'ford-id' }, geheim: { secret: 'ford-geheim' } });
    ok('Ford-Anmeldung gestartet', r.ok === true && r.art === 'code' && /^[0-9a-f]{32}$/.test(r.id), r);
    const au = new URL(r.url);
    ok('Redirect-URL = Server-Rückruf', au.searchParams.get('redirect_uri') === URL0 + '/fahrzeug/rueckruf');
    const lid = r.id, state = au.searchParams.get('state');
    let st = await (await get('/api/einst/anmelden/' + lid)).json();
    ok('Status wartet', st.status === 'wartet');
    const rf = await get('/fahrzeug/rueckruf?code=x&state=unbekannt', null);
    ok('Rückruf mit fremdem state abgelehnt', rf.status === 400 && /unbekannt oder abgelaufen/.test(await rf.text()));
    const rr = await get('/fahrzeug/rueckruf?code=ford-code&state=' + encodeURIComponent(state), null);
    const rrt = await rr.text();
    ok('Rückruf ohne Anmeldung: angemeldet + km', rr.status === 200 && /Angemeldet bei Ford/.test(rrt) && /23\.457/.test(rrt) && !/ford-rt/.test(rrt), rrt.slice(0, 300));
    st = await (await get('/api/einst/anmelden/' + lid)).json();
    ok('Status ok', st.status === 'ok' && /23\.457/.test(st.text), st);
    ok('Rückruf noch einmal (Neuladen) stört nicht', (await get('/fahrzeug/rueckruf?code=ford-code&state=' + encodeURIComponent(state), null)).status === 400 && (await (await get('/api/einst/anmelden/' + lid)).json()).status === 'ok');
    r = await post('/api/einst/fahrzeugTest', { fahrzeug: { marke: 'ford', clientId: 'ford-id' }, geheim: { secret: 'ford-geheim' }, login: lid });
    ok('Verbindung prüfen nach Anmeldung', r.ok === true, r);

    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'ford', clientId: 'ford-id2' }, geheim: { secret: 'ford-geheim' }, login: lid, ausstehendOk: true });
    ok('Anmeldung zu anderer Client-ID: eigene Meldung, nicht „abgelaufen“ (Fund v2.46.1)', r.ok === false && r.loginAb === true && /anderen Marke\/Client-ID/.test(r.text) && !/abgelaufen/.test(r.text) && RENDER.werte.FAHRZEUG_MARKE !== 'ford', r);
    ok('… die Anmeldung selbst bleibt auf dem Server', (await (await get('/api/einst/anmelden/' + lid)).json()).status === 'ok');
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'ford', clientId: 'ford-id' }, geheim: { secret: 'ford-geheim' }, login: 'f'.repeat(32), ausstehendOk: true });
    ok('unbekannte (abgelaufene) Anmeldung: Fehler statt „Gespeichert“ (Fund v2.44)', r.ok === false && r.loginAb === true && /abgelaufen/.test(r.text) && RENDER.werte.FAHRZEUG_MARKE !== 'ford', r);
    RENDER.log = [];
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'ford', clientId: 'ford-id' }, geheim: { secret: 'ford-geheim' }, login: lid, ausstehendOk: true });
    ok('Ford gespeichert', r.ok === true && r.neustart === true, r);
    const tok = put('FAHRZEUG_TOKEN') && JSON.parse(put('FAHRZEUG_TOKEN').body.value);
    ok('Token = zuletzt erneuerter Refresh-Token', tok && tok.rt === 'ford-rt' + FORD.tausch, tok);
    ok('Marke, Client-ID, Secret gesetzt, Renault-Passwort weg', put('FAHRZEUG_MARKE').body.value === 'ford' && put('FAHRZEUG_CLIENT_ID').body.value === 'ford-id' && put('FAHRZEUG_CLIENT_SECRET').body.value === 'ford-geheim' && del('FAHRZEUG_PASSWORT') && !('RENAULT_PASSWORD' in RENDER.werte) && !('FAHRZEUG_VIN' in RENDER.werte));
    ok('ohne Speicheränderung gilt der laufende Speicher (nie aktivierter Wechsel bei Render zurückgesetzt)', !put('WEBDAV_URL') && !('WEBDAV_URL' in RENDER.werte) && !('WEBDAV_PASSWORD' in RENDER.werte));
    ok('Anmeldung nach dem Speichern verbraucht', (await (await get('/api/einst/anmelden/' + lid)).json()).status === 'fehler');

    RENDER.log = [];
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'skoda', vin: 'TMBZZZ1Z2Y3456789' }, geheim: { schluessel: 'sk-schluessel' }, ausstehendOk: true });
    ok('Škoda: VIN mit verbotenem Buchstaben? nein → gespeichert', r.ok === true && put('FAHRZEUG_SCHLUESSEL').body.value === 'sk-schluessel', r);
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'skoda', vin: 'IOQ' }, geheim: {} });
    ok('ungültige VIN abgelehnt', r.ok === false && /17 Zeichen/.test(r.text), r);
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'gibtsnicht' } });
    ok('unbekannte Marke abgelehnt', r.ok === false, r);
    RENDER.status = 500; RENDER.log = [];
    r = await post('/api/einst/speichern', { fahrzeug: { marke: 'toyota', email: 'neu@firma.test' }, geheim: { passwort: 'x' } });
    ok('Render-Fehler gemeldet', r.ok === false && /HTTP 500/.test(r.text), r);
    RENDER.status = 200;

    console.log('Belegbild löschen, wenn das Speichern scheitert (Fund v2.46.1)');
    {
      const bid = 'tstbild01', db = path.join(TMP, 'daten', 'db', 'bilder.json');
      const putB = await fetch(URL0 + '/api/beleg/' + bid, { method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'image/jpeg' }, body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
      const inDb = () => { try { return bid in JSON.parse(fs.readFileSync(db, 'utf8')).docs; } catch (_) { return null; } };
      ok('Bild gespeichert', putB.status === 200 && inDb() === true, putB.status);
      const sicher = fs.readFileSync(db); fs.rmSync(db); fs.mkdirSync(db); // Speichern scheitert (Datei ist ein Ordner)
      const d1 = await fetch(URL0 + '/api/beleg/' + bid, { method: 'DELETE', headers: { Cookie: cookie } });
      ok('erstes DELETE: Speicher scheitert → 503, Bild bleibt', d1.status === 503 && (await get('/api/beleg/' + bid)).status === 200, d1.status);
      fs.rmdirSync(db); fs.writeFileSync(db, sicher);
      const d2 = await fetch(URL0 + '/api/beleg/' + bid, { method: 'DELETE', headers: { Cookie: cookie } });
      ok('zweites DELETE: offene Löschung erst gespeichert, dann Bild gelöscht', d2.status === 200 && inDb() === false && (await get('/api/beleg/' + bid)).status === 404, { st: d2.status, inDb: inDb() });
    }

    console.log('Seite im Browser');
    const { chromium } = require('playwright');
    const browser = await chromium.launch();
    try {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
      await ctx.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
      const p = await ctx.newPage(); const errs = [];
      p.on('pageerror', (e) => errs.push(e.message));
      await p.goto(URL0 + '/einstellungen');
      await p.waitForFunction(() => document.getElementById('fMarke').options.length > 5);
      ok('Seite geladen, Marken gefüllt, kein Hinweis zum API-Schlüssel', await p.isHidden('#ohneApi') && await p.inputValue('#fMarke') === 'renault');
      ok('Renault-Felder, Passwort „gespeichert“', await p.isVisible('#f_email') && /gespeichert/.test(await p.textContent('label[for=f_passwort]')));
      ok('VIN-Feld auch bei Renault', await p.isVisible('#f_vin'));
      await p.fill('#f_email', 'anders@firma.test');
      ok('andere E-Mail: Passwort nicht mehr „gespeichert“', await p.isHidden('label[for=f_passwort] .gesetzt') && /neu eintragen/.test(await p.getAttribute('#f_passwort', 'placeholder')));
      await p.fill('#f_email', 'alt@firma.test');
      ok('gleiche E-Mail: wieder „gespeichert“', await p.isVisible('label[for=f_passwort] .gesetzt'));
      await p.selectOption('#fMarke', 'ford');
      ok('Ford: Redirect-URL sichtbar', await p.isVisible('#fRueck') && (await p.textContent('#fRueckUrl')) === URL0 + '/fahrzeug/rueckruf' && await p.isVisible('#f_clientSecret'));
      await p.selectOption('#fMarke', 'opel');
      ok('Opel: Anmeldeknopf aus, Hinweis', await p.isHidden('#fAnm') && /Windows-Programm/.test(await p.textContent('#fAnmStand')));
      await p.fill('#sPw', 'falsch'); await p.fill('#sUrl', davU); await p.fill('#sUser', 'nutzer@firma.test');
      await p.click('#sTest');
      await p.waitForFunction(() => /✗|✓/.test(document.getElementById('sMsg').textContent));
      ok('Speicher prüfen meldet Fehler', /Passwort falsch/.test(await p.textContent('#sMsg')));
      ok('keine Skriptfehler', errs.length === 0, errs);

      console.log('Fenster in der App (ab v2.44)');
      await post('/api/ops', { ops: [{ op: 'set', id: 'y2026-i', data: { v: 1, info: { B15: { v: 2026 } } } }] });
      const ctx2 = await browser.newContext({ viewport: { width: 1300, height: 900 } });
      await ctx2.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
      const a = await ctx2.newPage(); const aerr = [];
      a.on('pageerror', (e) => aerr.push(e.message));
      await a.goto(URL0 + '/');
      await a.waitForFunction(() => typeof window.btSrvEinst === 'function' && window.BT_SHIM && document.querySelector('#btnInfo'), null, { timeout: 30000 });
      await a.waitForTimeout(1500);
      let karte = false;
      try { await a.click('#btnInfo', { timeout: 5000 }); await a.waitForSelector('#srvEinstAuf', { timeout: 8000 }); karte = true; } catch (_) { /* Stammdaten nicht erreichbar */ }
      ok('Stammdaten-Karte mit Knopf', karte);
      if (karte) await a.click('#srvEinstAuf'); else await a.evaluate(() => window.btSrvEinst());
      await a.waitForFunction(() => { const s = document.getElementById('seMarke'); return s && s.options.length > 5; }, null, { timeout: 15000 });
      ok('Fenster offen, Hersteller geladen', await a.isVisible('.sebox') && await a.inputValue('#seMarke') === 'renault' && /gespeichert/.test(await a.textContent('label[for=seF_passwort]')));
      ok('Speicher-Felder gefüllt', (await a.inputValue('#seUrl')).startsWith('https://') && await a.isVisible('#seArt'));
      await a.selectOption('#seMarke', 'ford');
      ok('Browser-Marke: Redirect-URL', (await a.textContent('#seRueckUrl')) === URL0 + '/fahrzeug/rueckruf' && await a.isVisible('#seF_clientSecret') && await a.isVisible('#seAnm'));
      await a.selectOption('#seMarke', 'opel');
      ok('Opel: nur Windows-Programm', await a.isHidden('#seAnm') && /Windows-Programm/.test(await a.textContent('#seAnmStand')));
      await a.selectOption('#seMarke', 'renault');
      await a.fill('#sePw', 'falsch'); await a.fill('#seUrl', davU); await a.fill('#seUser', 'nutzer@firma.test');
      await a.click('#seSTest');
      await a.waitForFunction(() => /✗|✓/.test(document.getElementById('seSMsg').textContent), null, { timeout: 20000 });
      ok('Speicher prüfen im Fenster', /Passwort falsch/.test(await a.textContent('#seSMsg')));
      await a.fill('#sePw', 'dav-geheim'); await a.click('#seSTest');
      await a.waitForFunction(() => /✓/.test(document.getElementById('seSMsg').textContent), null, { timeout: 20000 }).catch(() => {});
      ok('Speicher prüfen klappt, Adresse ergänzt', /klappt/.test(await a.textContent('#seSMsg')) && (await a.inputValue('#seUrl')).endsWith(DAVPFAD));
      RENDER.log = [];
      const fragen = []; a.on('dialog', (d) => { fragen.push(d.message()); d.accept(); });
      await a.click('#seSpeichern');
      await a.waitForFunction(() => /startet neu|Keine|✗/.test(document.getElementById('seGMsg').textContent), null, { timeout: 30000 });
      ok('Speichern aus der App → Render + Neustart', /startet neu/.test(await a.textContent('#seGMsg')) && RENDER.log.some((x) => x.m === 'POST'), await a.textContent('#seGMsg'));
      ok('App fragt bei ausstehendem Neustart nach (Fund v2.44)', fragen.some((t) => /wartet noch auf den Neustart/.test(t)), fragen);
      await a.click('.sebox [data-x]');
      ok('Fenster während des Neustarts schließbar', await a.isHidden('.sebox'));
      ok('keine Skriptfehler in der App', aerr.length === 0, aerr);
      await a.close();
    } finally { await browser.close(); }
  } catch (e) { fehler++; console.log('  ✗ Abbruch: ' + (e && e.stack)); }
  await ende();
  console.log(fehler ? `\n${fehler} Fehler` : '\nAlles in Ordnung');
  process.exit(fehler ? 1 : 0);
})();
