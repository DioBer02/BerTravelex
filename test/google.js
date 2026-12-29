'use strict';
// Test „Urlaub → Google-Kalender“ (ab v2.49, ab v2.50 über ein Google-Skript): node test/google.js
// Nachgebauter Apps-Script-Dienst: führt den echten Skript-Code aus der App (/api/google/skript) mit nachgebautem CalendarApp aus.
const { spawn } = require('child_process');
const http = require('http');
const vm = require('vm');
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');

// Zwei unabhängige Hälften, ohne Angabe gleichzeitig (halbe Wartezeit): node test/google.js [basis|beide]
const TEIL = process.argv[2] || '';
if (!TEIL) {
  Promise.all(['basis', 'beide'].map((x) => new Promise((f) => { const c = spawn(process.execPath, [__filename, x], { env: process.env }); let o = ''; for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { o += d; }); c.on('close', (code) => { console.log('== ' + x + '\n' + o); f(code); }); })))
    .then((l) => process.exit(l.some((c) => c !== 0) ? 1 : 0));
  return;
}
const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'google-' + process.pid);
const PORT = TEIL === 'beide' ? 3975 : 3974, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort';
const DEP = 'AKfycbTestBereitstellung0123456789', DEP2 = 'AKfycbAnderesSkript9876543210abc';
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined && !cond ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const bis = async (f, ms = 15000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) return v; await warte(250); } };
function server(h) {
  const s = http.createServer((req, res) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => h(req, res, d)); });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => { s.url = 'http://127.0.0.1:' + s.address().port; r(s); }));
}
// ---- nachgebautes Google (Kalender + Apps Script)
const G = { events: [], n: 0, modus: 'ok', aufrufe: 0, skripte: {}, ausgaben: new Map() };
const iso = (d) => d.toISOString().slice(0, 10);
function termin(e) {
  return { getStartTime: () => new Date(e.start + 'T' + (e.von || '00:00') + ':00Z'), getEndTime: () => new Date((e.von ? e.bisTag || e.start : e.ende) + 'T' + (e.bis || '00:00') + ':00Z'), getId: () => e.id, getTag: (k) => (e.tags || {})[k] === undefined ? null : e.tags[k], setTag: (k, v) => { e.tags = Object.assign({}, e.tags, { [k]: String(v) }); },
    isAllDayEvent: () => !e.von, isRecurringEvent: () => !!e.serie, setAllDayDates: (a, b) => { e.start = iso(a); e.ende = iso(b); }, getAllDayStartDate: () => new Date(e.start + 'T00:00:00Z'), getAllDayEndDate: () => new Date(e.ende + 'T00:00:00Z'),
    getTitle: () => e.titel, setTitle: (t) => { e.titel = t; }, deleteEvent: () => { G.events = G.events.filter((x) => x !== e); }, removeAllReminders: () => { e.ohneErinnerung = true; } };
}
function kal(name, eigen) {
  return { getName: () => name, getId: () => 'kal-' + name, isOwnedByMe: () => eigen,
    getEvents: (a, b) => G.events.filter((e) => e.kal === name && e.start < iso(b) && e.ende > iso(a)).map(termin),
    getEventById: (id) => { const e = G.events.find((x) => x.kal === name && x.id === id); return e ? termin(e) : null; },
    createAllDayEvent: (titel, a, b, o) => { const e = { id: 'ev' + (++G.n) + '@google.com', kal: name, titel, start: iso(a), ende: iso(b), beschreibung: o && o.description, tags: {} }; G.events.push(e); return termin(e); } };
}
const KALS = [kal('Privat', true), kal('Familie', false)];
function bereitstellen(id, code) {
  new Function(code); // Syntax wie in Apps Script (V8)
  const ctx = vm.createContext({
    CalendarApp: { getCalendarsByName: (n) => KALS.filter((c) => c.getName().toLowerCase() === String(n).toLowerCase()), getAllCalendars: () => KALS },
    Utilities: { sleep: () => {}, parseDate: (s) => new Date(s + 'T00:00:00Z'), formatDate: (d) => iso(d) },
    Session: { getScriptTimeZone: () => 'Europe/Berlin' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ t, typ: 'text', setMimeType(m) { this.typ = m; return this; } }) },
  });
  vm.runInContext(code, ctx);
  G.skripte[id] = ctx;
}
const eigene = () => G.events.filter((e) => e.tags && e.tags.bertravelex === 'urlaub').map((e) => e.start + '…' + e.ende + ':' + e.titel).sort();

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  G.events.push({ id: 'fremd1', kal: 'Familie', titel: 'Geburtstag', start: '2026-12-28', ende: '2026-12-29', tags: {} }); // fremder Termin
  G.events.push({ id: 'fremd2', kal: 'Familie', titel: 'Urlaub', start: '2027-01-05', ende: '2027-01-06', tags: {} }); // fremder „Urlaub“ ohne Marke
  G.events.push({ id: 'alt1', kal: 'Familie', titel: 'Urlaub', start: '2026-12-10', ende: '2026-12-11', tags: { bertravelex: 'urlaub' } }); // vor „ab“
  const GS = await server(async (req, res, d) => {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && u.pathname === '/echo') { const o = G.ausgaben.get(u.searchParams.get('k')); G.ausgaben.delete(u.searchParams.get('k')); if (!o) { res.writeHead(404); return res.end('weg'); } res.writeHead(200, { 'Content-Type': o.typ === 'json' ? 'application/json' : 'text/plain' }); return res.end(o.t); }
    const m = /^\/macros\/s\/([^/]+)\/exec$/.exec(u.pathname);
    if (!m || req.method !== 'POST') { res.writeHead(404); return res.end('nicht gefunden'); }
    G.aufrufe++;
    if (G.modus === 'login') { res.writeHead(302, { Location: 'https://accounts.google.com/ServiceLogin?passive=1209600&continue=' + encodeURIComponent(GS.url + req.url) }); return res.end(); } // wie Google
    if (G.modus === 'login200') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html><a href="https://accounts.google.com/ServiceLogin?x=1">Anmelden</a></html>'); }
    if (G.modus === 'drive401') { res.writeHead(401, { 'Content-Type': 'text/html' }); return res.end('<html><title>Seite nicht gefunden</title>Drive Datei kann derzeit nicht geöffnet werden.</html>'); } // so antwortet Google bei „Jeder mit Google-Konto“
    if (G.modus === 'stoerung') { res.writeHead(503, { 'Content-Type': 'text/html' }); return res.end('<html>Fehler <a href="https://accounts.google.com/ServiceLogin">Konto</a></html>'); }
    if (G.modus === 'langsam') await new Promise((f) => setTimeout(f, 1500));
    const ctx = G.skripte[m[1]];
    if (!ctx || G.modus === 'weg') { res.writeHead(404, { 'Content-Type': 'text/html' }); return res.end('<html>Seite nicht gefunden</html>'); }
    let o; try { o = ctx.doPost({ postData: { contents: d } }); } catch (x) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>Fehler: ' + x.message + '</html>'); }
    const k = String(Math.random()).slice(2); G.ausgaben.set(k, o);
    res.writeHead(302, { Location: GS.url + '/echo?k=' + k }); res.end();
  });
  // geheime iCal-Adresse des Kalenders (liest der Server für Skripte der Fassung 1 und für den Import)
  const ICS = await server((req, res) => {
    const t = (d) => d.replace(/-/g, '');
    res.writeHead(200, { 'Content-Type': 'text/calendar' });
    res.end(['BEGIN:VCALENDAR', ...G.events.filter((e) => e.kal === 'Familie').flatMap((e) => ['BEGIN:VEVENT', 'UID:' + e.id, 'SUMMARY:' + e.titel, ...(e.beschreibung ? ['DESCRIPTION:' + e.beschreibung.replace(/,/g, '\\,')] : []),
      ...(e.von ? ['DTSTART:' + t(e.start) + 'T' + e.von.replace(':', '') + '00Z', 'DTEND:' + t(e.start) + 'T' + e.bis.replace(':', '') + '00Z'] : ['DTSTART;VALUE=DATE:' + t(e.start), 'DTEND;VALUE=DATE:' + t(e.ende)]), 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n'));
  });
  const SURL = GS.url + '/macros/s/' + DEP + '/exec', SURL2 = GS.url + '/macros/s/' + DEP2 + '/exec';

  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
    WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', KALENDER_ICS_URL: ICS.url + '/basic.ics', KAL_TEST_MS: '50', RENAULT_EMAIL: '', RENAULT_PASSWORD: '', GKAL_TEST: '1' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  for (let i = 0; i < 100 && !/läuft auf/.test(out); i++) await warte(100);
  let browser = null;
  const ende = async () => { if (browser) await browser.close().catch(() => {}); srv.kill('SIGTERM'); await new Promise((r) => srv.on('exit', r)); GS.close(); ICS.close(); fs.rmSync(TMP, { recursive: true, force: true }); };
  let token = '';
  const warteIcal = () => warte(80);
  try {
    const lr = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(lr.headers.get('set-cookie')).split(';')[0];
    const get = async (p) => (await fetch(URL0 + p, { headers: { Cookie: cookie } })).json();
    const post = async (p, body) => { const r = await fetch(URL0 + p, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return Object.assign(await r.json(), { status: r.status }); };

    console.log('1. Skript und Verbinden');
    let s = await get('/api/google');
    ok('Status: noch nicht verbunden', s.moeglich && !s.verbunden && s.name === 'Familie' && !s.abgelaufen, s);
    ok('/api/me meldet google', (await get('/api/me')).google.verbunden === false);
    let r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: [] });
    ok('Abgleich ohne Verbindung → nicht_verbunden', !r.ok && r.code === 'nicht_verbunden', r);
    ok('ohne Anmeldung gesperrt', (await fetch(URL0 + '/api/google')).status === 401 && (await fetch(URL0 + '/api/google/skript', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status === 401);
    r = await post('/api/google/verbinden', { url: SURL });
    ok('Verbinden vor dem Skript → Hinweis Schritt 1', !r.ok && /Skript kopieren/.test(r.text), r);
    r = await post('/api/google/skript', {});
    token = (/var SCHLUESSEL = "([^"]+)"/.exec(r.code || '') || [])[1] || '';
    ok('Skript-Code mit Schlüssel und Kalender „Familie“', r.ok && token.length >= 30 && /var KALENDER = "Familie"/.test(r.code) && /function doPost/.test(r.code), r);
    const r2 = await post('/api/google/skript', {});
    ok('Schlüssel bleibt beim zweiten Abruf gleich', r2.code === r.code);
    const c3 = r.code, alsV2 = (c) => c.replace('var FASSUNG = 3;', 'var FASSUNG = 2;').replace(', hand: hand', ''); // Abschnitte 2–4 mit dem bisherigen Skript, 3b mit Fassung 3
    bereitstellen(DEP, alsV2(c3));
    bereitstellen(DEP2, r.code.replace(token, 'x'.repeat(token.length))); // Skript mit anderem Schlüssel
    r = await post('/api/google/verbinden', { url: 'https://example.com/macros/s/' + DEP + '/exec' });
    ok('fremde Adresse abgelehnt (keine Anfrage)', !r.ok && /Web-App-URL/.test(r.text) && G.aufrufe === 0, r);
    r = await post('/api/google/verbinden', { url: SURL2 });
    ok('Skript mit anderem Schlüssel → verständlicher Fehler', !r.ok && /anderen Schlüssel/.test(r.text), r);
    G.modus = 'login';
    r = await post('/api/google/verbinden', { url: SURL });
    ok('Bereitstellung ohne „Zugriff: Jeder“ (Umleitung zur Anmeldung) → Hinweis', !r.ok && /Zugriff: Jeder/.test(r.text) && r.art === 'zugriff', r);
    G.modus = 'login200';
    r = await post('/api/google/verbinden', { url: SURL });
    ok('… auch als Anmeldeseite', !r.ok && r.art === 'zugriff', r);
    G.modus = 'drive401';
    r = await post('/api/google/verbinden', { url: SURL });
    ok('… auch als 401 „Drive-Datei kann nicht geöffnet werden“', !r.ok && r.art === 'zugriff' && /nicht „Jeder mit Google-Konto“/.test(r.text), r);
    G.modus = 'ok';
    r = await post('/api/google/verbinden', { url: GS.url + '/macros/s/AKfycbGibtEsNicht000000000000/exec' });
    ok('unbekannte Bereitstellung → nicht gefunden', !r.ok && /nicht \(mehr\) bereitgestellt/.test(r.text), r);
    ok('noch nicht verbunden', !(await get('/api/google')).verbunden);
    r = await post('/api/google/verbinden', { url: SURL + '?usp=sharing' });
    ok('Verbinden: verbunden mit „Familie“', r.ok && r.verbunden && r.kalender === 'Familie', r);
    s = await get('/api/google');
    ok('Status: verbunden, Kalender Familie', s.verbunden && s.kalender === 'Familie', s);
    ok('Schlüssel und Adresse nie im Status', !JSON.stringify(s).includes(token) && !JSON.stringify(s).includes(DEP));

    if (TEIL !== 'beide') {
    console.log('2. Abgleich');
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-01', '2026-12-28', '2026-12-29', '2026-12-30', '2027-01-05'], titel: 'Urlaub' });
    ok('zwei Blöcke angelegt', r.ok && r.neu === 2 && r.weg === 0, r);
    ok('Termine: 28.–30.12. als ein Termin, 5.1. einzeln; fremde und alter Termin unberührt', JSON.stringify(eigene()) === JSON.stringify(['2026-12-10…2026-12-11:Urlaub', '2026-12-28…2026-12-31:Urlaub', '2027-01-05…2027-01-06:Urlaub']) && ['fremd1', 'fremd2'].every((id) => G.events.some((e) => e.id === id)), eigene());
    ok('neue Termine: im Kalender Familie, ohne Erinnerung, mit Beschreibung', G.events.filter((e) => /^ev/.test(e.id)).every((e) => e.kal === 'Familie' && e.ohneErinnerung && /leoBerTravelex/.test(e.beschreibung)));
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29', '2026-12-30', '2027-01-05'], titel: 'Urlaub' });
    ok('gleicher Stand → nichts geändert', r.ok && r.neu === 0 && r.weg === 0 && r.geaendert === 0, r);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'], titel: 'Urlaub Papa' });
    ok('Urlaub verkürzt/gelöscht → angepasst', r.ok && r.neu === 1 && r.weg === 2, r);
    ok('Termine danach (fremder „Urlaub“ am 5.1. bleibt)', JSON.stringify(eigene()) === JSON.stringify(['2026-12-10…2026-12-11:Urlaub', '2026-12-28…2026-12-30:Urlaub Papa']) && G.events.some((e) => e.id === 'fremd2'), eigene());
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    ok('nur Titel geändert → Termin umbenannt', r.ok && r.geaendert === 1 && r.neu === 0 && r.weg === 0, r);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    ok('Block über „ab“ hinweg angelegt', r.ok && r.neu === 1 && r.weg === 0 && eigene().includes('2026-12-19…2026-12-23:Urlaub'), [r, eigene()]);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    ok('… und beim nächsten Mal nicht gelöscht', r.ok && r.neu === 0 && r.weg === 0, r);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    ok('… entfernt, wenn der Urlaub weg ist', r.ok && r.weg === 1 && !eigene().some((x) => x.startsWith('2026-12-19')), [r, eigene()]);
  
    console.log('2b. Samstags-Bereitschaft (ab v2.56)');
    // eigene Bibliotheks-Aufrufe: jede Skript-Fassung und Quelle ohne Zwischenspeicher
    const gk = require('../lib/gkal'); process.env.GKAL_TEST = '1';
    const U = ['2026-12-28', '2026-12-29'], Z = { ab: '2026-12-21', bis: '2027-12-20', tage: U, titel: 'Urlaub' }, conf = { url: SURL, token };
    const bsT = () => G.events.filter((e) => /bereitschaft/i.test(e.titel)).map((e) => e.start + ':' + ((e.tags || {}).bertravelex ? 'app' : 'hand')).sort();
    const nurU = () => eigene().filter((x) => !/Bereitschaft/.test(x));
    const vorherU = JSON.stringify(nurU());
    G.events.push({ id: 'handbs', kal: 'Familie', titel: 'Bereitschaft Papa', start: '2027-01-16', ende: '2027-01-17', von: '06:15', bis: '11:15', tags: {} });
    const c2 = alsV2(r2.code);
    const c1 = c2.replace('var FASSUNG = 2;', 'var FASSUNG = 1;').replace(', fremd: fremd', '').replace(/if \(!t\.isAllDayEvent\(\)\) \{[\s\S]*?continue;\n\s*\}/, 'if (!t.isAllDayEvent()) continue;'); // wie die schon eingerichtete Fassung 1
    ok('Nachbau der Fassung 1 gelungen', c1 !== c2 && !/fremd: fremd|bisT/.test(c1));
    for (const [name, code, fremdeTage] of [['neues Skript', c2, null], ['altes Skript + iCal', c1, async () => new Set(['2027-01-16'])]]) {
      bereitstellen(DEP, code);
      let x = await gk.abgleich(conf, { ...Z, bereitschaft: ['2027-01-09', '2027-01-16', '2027-01-23'], fremdeTage });
      ok(name + ': zwei Samstage eingetragen, der von Hand eingetragene nicht doppelt', x.bs && x.bs.neu === 2 && x.neu === 0 && x.weg === 0 && JSON.stringify(bsT()) === JSON.stringify(['2027-01-09:app', '2027-01-16:hand', '2027-01-23:app']), [x, bsT()]);
      const e1 = G.events.find((e) => e.start === '2027-01-09');
      ok(name + ': ganztägig „Bereitschaft“ nur an diesem Tag', e1 && e1.titel === 'Bereitschaft' && e1.ende === '2027-01-10' && !e1.von, e1);
      ok(name + ': Urlaub unverändert', JSON.stringify(nurU()) === vorherU, nurU());
      x = await gk.abgleich(conf, { ...Z, bereitschaft: ['2027-01-09', '2027-01-16', '2027-01-23'], fremdeTage });
      ok(name + ': gleicher Stand → nichts geändert', x.bs.neu === 0 && x.bs.weg === 0 && x.neu === 0 && x.weg === 0, x);
      x = await gk.abgleich(conf, Z);
      ok(name + ': ohne Angabe (alte App) bleibt die Bereitschaft stehen', !x.bs && x.weg === 0 && bsT().length === 3, [x, bsT()]);
      x = await gk.abgleich(conf, { ...Z, titel: 'Urlaub Papa', bereitschaft: ['2027-01-23'], fremdeTage });
      ok(name + ': gelöschter Samstag entfernt, fremder bleibt; neuer Urlaubstitel lässt Bereitschaft in Ruhe', x.bs.weg === 1 && x.geaendert === 1 && x.bs.geaendert === 0 && JSON.stringify(bsT()) === JSON.stringify(['2027-01-16:hand', '2027-01-23:app']), [x, bsT()]);
      x = await gk.abgleich(conf, { ...Z, bereitschaft: [], fremdeTage });
      ok(name + ': alle weg → nur der fremde bleibt', JSON.stringify(bsT()) === JSON.stringify(['2027-01-16:hand']) && JSON.stringify(nurU()) === vorherU, [x, bsT()]);
    }
    let y = await gk.abgleich(conf, { ...Z, bereitschaft: [], fremdeTage: async () => null });
    ok('altes Skript ohne iCal, keine Bereitschaft → keine Meldung', y.bs && !y.bsFehler, y);
    y = await gk.abgleich(conf, { ...Z, bereitschaft: ['2027-01-09'], fremdeTage: async () => { throw Object.assign(new Error('Kalender-Adresse ungültig'), { code: 'adresse' }); } });
    ok('altes Skript, iCal-Adresse ungültig → dauerhafter Fehler', y.bsArt === 'ical' && !y.bs, y);
    y = await gk.abgleich(conf, { ...Z, bereitschaft: ['2027-01-09'], fremdeTage: async () => null });
    ok('altes Skript ohne iCal → nichts Doppeltes, Hinweis „Skript erneuern“, Urlaub gilt', !y.bs && y.bsArt === 'skript' && /Skript erneuern/.test(y.bsFehler) && y.termine === 1 && bsT().length === 1, y);
    y = await gk.abgleich(conf, { ...Z, tage: [...U, '2027-01-07'], bereitschaft: ['2027-01-09'], fremdeTage: async () => { throw new Error('Kalender nicht erreichbar'); } });
    ok('iCal gestört → Urlaub trotzdem eingetragen', y.neu === 1 && y.bsArt === 'fehler' && bsT().length === 1, y);
    await gk.abgleich(conf, Z);
    // über den Server (altes Skript, iCal)
    r = await post('/api/google/urlaub', { ...Z, bereitschaft: ['2027-01-09', '2027-01-16'] });
    ok('Server: Bereitschaft eingetragen, vorhandene aus dem iCal-Kalender erkannt', r.ok && r.bs && r.bs.neu === 1 && r.bs.termine === 2 && JSON.stringify(bsT()) === JSON.stringify(['2027-01-09:app', '2027-01-16:hand']), [r, bsT()]);
    // eigener Termin: Beschreibung in Google geändert bzw. Uhrzeit gegeben
    const ei = G.events.find((e) => e.start === '2027-01-09');
    ei.beschreibung = 'Notiz'; await warteIcal();
    r = await post('/api/google/urlaub', { ...Z, bereitschaft: ['2027-01-09', '2027-01-16'] });
    ok('altes Skript: geänderte Beschreibung → eigener Termin bleibt', r.ok && r.bs.neu === 0 && r.bs.weg === 0 && G.events.includes(ei), [r, bsT()]);
    ei.beschreibung = 'Eingetragen von leoBerTravelex (x)'; ei.von = '07:15'; ei.bis = '12:15'; await warteIcal();
    r = await post('/api/google/urlaub', { ...Z, bereitschaft: ['2027-01-09', '2027-01-16'] });
    ok('altes Skript: eigener Termin mit Uhrzeit → kein zweiter', r.ok && r.bs.neu === 0 && bsT().length === 2, [r, bsT()]);
    bereitstellen(DEP, c2);
    r = await post('/api/google/urlaub', { ...Z, bereitschaft: ['2027-01-09', '2027-01-16'] });
    ok('neues Skript: eigener Termin mit Uhrzeit → kein zweiter', r.ok && r.bs.neu === 0 && r.bs.weg === 0 && bsT().length === 2, [r, bsT()]);
    Object.assign(ei, { von: '18:00', bis: '08:00', bisTag: '2027-01-10' });
    r = await post('/api/google/urlaub', { ...Z, bereitschaft: ['2027-01-09', '2027-01-16'] });
    ok('neues Skript: Uhrzeit über Mitternacht → bleibt', r.ok && r.bs.neu === 0 && r.bs.weg === 0 && G.events.includes(ei), [r, bsT()]);
    r = await post('/api/google/urlaub', { ...Z, ab: '2027-01-10', bereitschaft: ['2027-01-16'] });
    ok('… auch wenn der neue Abrechnungsmonat am Folgetag beginnt', r.ok && r.bs.weg === 0 && G.events.includes(ei), [r, bsT()]);
    // Bereitschafts-Samstag teilt einen Urlaub über „ab“ hinweg: der ältere Teil bleibt im Kalender
    const vorTeil = JSON.stringify(nurU()), tU = ['2027-03-15', '2027-03-16', '2027-03-17', '2027-03-18', '2027-03-19'], tU2 = ['2027-03-22', '2027-03-23'];
    await gk.abgleich(conf, { ...Z, ab: '2027-02-21', tage: [...tU, '2027-03-20', '2027-03-21', ...tU2] });
    let te = await gk.abgleich(conf, { ...Z, ab: '2027-03-21', tage: [...tU, ...tU2], bereitschaft: [] });
    ok('geteilter Urlaub: beide Teile stehen im Kalender', te.neu === 2 && te.weg === 1 && nurU().includes('2027-03-15…2027-03-20:Urlaub') && nurU().includes('2027-03-22…2027-03-24:Urlaub'), [te, nurU()]);
    te = await gk.abgleich(conf, { ...Z, ab: '2027-03-21', tage: [...tU, ...tU2], bereitschaft: [] });
    ok('… und danach ändert sich nichts mehr', te.neu === 0 && te.weg === 0, te);
    // verlängern und zurücknehmen: der ältere Teil bleibt genau einmal
    for (let i = 0; i < 3; i++) { await gk.abgleich(conf, { ...Z, ab: '2027-03-21', tage: [...tU, '2027-03-20', '2027-03-21', ...tU2] }); await gk.abgleich(conf, { ...Z, ab: '2027-03-21', tage: tU }); }
    ok('dreimal verlängert und zurückgenommen → genau ein Termin', nurU().filter((x) => x.startsWith('2027-03')).join() === '2027-03-15…2027-03-20:Urlaub', nurU());
    // Löschen bzw. Anlegen scheitert in Google einmal → nach dem nächsten Versuch stimmt es
    const F = KALS[1], echtG = F.getEventById, echtA = F.createAllDayEvent, voll = [...tU, '2027-03-20', '2027-03-21', ...tU2], maerz = () => nurU().filter((x) => x.startsWith('2027-03')).join();
    for (const art of ['Löschen', 'Anlegen']) {
      await gk.abgleich(conf, { ...Z, ab: '2027-03-21', tage: voll });
      if (art === 'Löschen') F.getEventById = (id) => { const x = echtG(id); return x && Object.assign(x, { deleteEvent: () => { throw new Error('belegt'); } }); };
      else F.createAllDayEvent = () => { throw new Error('zu viele Termine'); };
      for (let i = 0; i < 3; i++) await gk.abgleich(conf, { ...Z, ab: '2027-03-21', tage: [...tU, ...tU2] }).catch(() => {});
      F.getEventById = echtG; F.createAllDayEvent = echtA;
      await gk.abgleich(conf, { ...Z, ab: '2027-03-21', tage: [...tU, ...tU2] });
      ok(art + ' scheitert dreimal → danach beide Teile je einmal', maerz() === '2027-03-15…2027-03-20:Urlaub,2027-03-22…2027-03-24:Urlaub', nurU());
    }
    await gk.abgleich(conf, { ...Z, ab: '2027-02-21', tage: [] });
    ok('Aufgeräumt', JSON.stringify(nurU()) === vorTeil, nurU());
    r = await post('/api/google/urlaub', { ...Z, bereitschaft: ['2027-01-16'] });
    ok('… und wird mit dem Samstag entfernt', r.ok && r.bs.weg === 1 && !G.events.includes(ei), [r, bsT()]);
    await post('/api/google/urlaub', { ...Z, bereitschaft: ['2027-01-09', '2027-01-16'] });
    await warteIcal();
    const kt = (await get('/api/kalender/bereitschaft?von=2026-12-21&bis=2027-12-20')).termine;
    ok('Import erkennt den eigenen Termin (eigen) und den fremden', kt.length === 2 && kt[0].iso === '2027-01-09' && kt[0].eigen === true && !kt[1].eigen, kt);
    r = await post('/api/google/urlaub', { ...Z, bereitschaft: ['2027-01-08'] });
    ok('kein Samstag → 400', r.status === 400);
    r = await post('/api/google/urlaub', { ...Z, bereitschaft: 'x' });
    ok('keine Liste → 400', r.status === 400);
    bereitstellen(DEP, c2);
    r = await post('/api/google/urlaub', { ...Z, bereitschaft: [] });
    ok('Server: entfernt', r.ok && r.bs.weg === 1 && bsT().length === 1, r);
    G.events = G.events.filter((e) => e.id !== 'handbs');
    // Skript direkt: fremde Termine lassen sich auch mit gültigem Schlüssel nicht löschen
    const roh = G.skripte[DEP].doPost({ postData: { contents: JSON.stringify({ schluessel: token, aktion: 'aendern', loeschen: ['fremd1', 'fremd2'], titel: ['fremd1'], titelText: 'X' }) } });
    ok('Skript fasst fremde Termine nie an', JSON.parse(roh.t).weg === 0 && JSON.parse(roh.t).geaendert === 0 && G.events.find((e) => e.id === 'fremd1').titel === 'Geburtstag');
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2030-12-20', tage: [] });
    ok('zu großer Zeitraum → 400', r.status === 400);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2028-01-01'] });
    ok('Tag außerhalb → 400', r.status === 400);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-02-30'] });
    ok('ungültiges Datum → 400', r.status === 400);
    r = await fetch(URL0 + '/api/google/urlaub', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'text/plain' }, body: '{}' });
    ok('nur JSON', r.status === 415);
    G.modus = 'stoerung';
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    s = await get('/api/google');
    ok('Google-Störung (503) → vorübergehend, Verbindung bleibt', !r.ok && r.art === 'fehler' && s.verbunden, [r, s]);
    G.modus = 'langsam';
    const pa = post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    await warte(300);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    ok('zweiter Abgleich während des ersten → „läuft schon“', !r.ok && r.laeuft, r);
    ok('… der erste klappt', (await pa).ok);
    G.modus = 'ok';
    const kalWeg = KALS[1].getEvents; KALS[1].getEvents = () => { throw new Error('Service invoked too many times for one day: calendar.'); };
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    KALS[1].getEvents = kalWeg;
    s = await get('/api/google');
    ok('Ausnahme im Skript → echte Meldung, Verbindung bleibt', !r.ok && /too many times/.test(r.text) && s.verbunden, [r, s]);

    }
    console.log('3. App');
    browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const p = await ctx.newPage(); const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(URL0 + '/'); await p.fill('#pw', PW); await Promise.all([p.waitForNavigation(), p.click('button[type=submit]')]);
    await p.waitForSelector('#app', { timeout: 20000 });
    // Jahr 2027 (21.12.2026 – 20.12.2027) mit Urlaub am 28./29.12.2026 (Januar-Abrechnung, Zeilen 19 und 21)
    await p.evaluate(async () => { const db = await window.claude.use('db'); const c = db.collection('data/users/owner'); await c.doc('y2027-i').set({ v: 1, info: { B15: { v: 2027 } }, signature: null }); await c.doc('y2027-m01').set({ v: 1, ov: { C19: { v: 'Urlaub' }, C21: { v: 'Urlaub' }, C23: { v: 'Büro' } } }); });
    await p.reload(); await p.waitForSelector('#app');
    await bis(() => p.evaluate(() => !!RKApp.state.years['2027']));
    const tage = await p.evaluate(() => RKApp.gkTage('2026-12-21', '2027-12-20'));
    ok('App findet die Urlaubstage', JSON.stringify(tage) === JSON.stringify(['2026-12-28', '2026-12-29']), tage);
    if (TEIL !== 'beide') {
    const lauf = await p.evaluate(async () => { await window.BT_SHIM.syncNow(); let r; for (let i = 0; i < 20; i++) { r = await RKApp.gkLauf(true, '2026-12-21'); if (r !== 'warten' && r !== 'laeuft') break; await new Promise((f) => setTimeout(f, 500)); } return r; }); // direkt nach dem Neuladen kann der erste Datenabgleich noch laufen
    ok('App gleicht ab (nichts zu tun)', lauf && lauf.ok && lauf.neu === 0 && lauf.weg === 0, lauf);
    // Urlaub am 30.12. dazu (Zeile 23 statt „Büro“) → Termin wird verlängert
    await p.evaluate(() => { RKApp.state.years['2027'].months.Januar.C23 = { v: 'Urlaub' }; RKApp.speichern(); });
    const l2 = await p.evaluate(async () => { await new Promise((r) => setTimeout(r, 1500)); await window.BT_SHIM.syncNow(); return RKApp.gkLauf(true, '2026-12-21'); });
    // Samstags-Bereitschaft aus der App (Sa 9.1.2027 = Zeile 43; Fr 8.1. zählt nicht), automatisch über den 20-s-Zeitgeber nach save()
    const bsE = () => G.events.filter((e) => e.titel === 'Bereitschaft').map((e) => e.start);
    ok('App findet nur Samstage mit Bereitschaft', JSON.stringify(await p.evaluate(() => { const mo = RKApp.state.years['2027'].months.Januar; mo.C41 = { v: 'Bereitschaft' }; mo.C43 = { v: 'Bereitschaft' }; RKApp.rebuild(); return RKApp.gkBsTage('2026-12-21', '2027-12-20'); })) === JSON.stringify(['2027-01-09']));
    const txte = await p.evaluate(() => { const mo = RKApp.state.years['2027'].months.Januar, alt = mo.C43, u = {}; for (const t of ['Rufbereitschaft', 'Keine Bereitschaft (getauscht)', 'Urlaub statt Bereitschaft']) { mo.C43 = { v: t }; RKApp.rebuild(); u[t] = RKApp.gkBsTage('2026-12-21', '2027-12-20').length; }
      mo.C43 = alt; mo.C41 = { v: 'Urlaub' }; mo.C47 = { v: 'Urlaub' }; RKApp.rebuild(); u.br = RKApp.gkTage('2027-01-05', '2027-01-15'); mo.C41 = { v: 'Bereitschaft' }; delete mo.C47; RKApp.rebuild(); return u; });
    ok('„Rufbereitschaft“ ja, „Keine …“/„Urlaub statt …“ nein; Bereitschaft unterbricht den Urlaubsblock', txte.Rufbereitschaft === 1 && txte['Keine Bereitschaft (getauscht)'] === 0 && txte['Urlaub statt Bereitschaft'] === 0 && JSON.stringify(txte.br) === JSON.stringify(['2027-01-08', '2027-01-11']), txte);
    await p.evaluate(() => RKApp.speichern());
    const l3 = await p.evaluate(async () => { await new Promise((r) => setTimeout(r, 1500)); await window.BT_SHIM.syncNow(); return RKApp.gkLauf(true, '2026-12-21'); });
    ok('App trägt die Bereitschaft in Google ein', l3 && l3.ok && l3.bs && l3.bs.neu === 1 && JSON.stringify(bsE()) === JSON.stringify(['2027-01-09']), [l3, bsE()]);
    await warte(80);
    await p.click('#btnData'); await p.click('#bsSync'); await p.waitForSelector('.bstab', { timeout: 10000 });
    const vz = await p.evaluate(() => { const r = [...document.querySelectorAll('.bstab tr')].map((x) => [x.className, x.textContent, !!x.querySelector('input:checked')]); document.querySelector('#modal [data-x]').click(); return r; });
    ok('Vorschau: nur in der Abrechnung stehender Samstag bleibt entfernbar, nicht vorab angehakt', vz.some((x) => x[0] === 'bs-weg' && /09\.01\.|9\.1\./.test(x[1]) && /nur in der Abrechnung/.test(x[1]) && !x[2]) && !vz.some((x) => x[0] === 'bs-done'), vz);
    await p.evaluate(() => { const mo = RKApp.state.years['2027'].months.Januar; delete mo.C41; delete mo.C43; RKApp.rebuild(); RKApp.speichern(); });
    await warte(1500);
    const zur = await p.evaluate(async () => { await window.BT_SHIM.syncNow(); const n = await RKApp.bsAutoLauf(true, '2026-12-21'); return [n, (RKApp.state.years['2027'].months.Januar.C43 || {}).v || null]; });
    ok('gelöschter Samstag kommt nicht aus dem eigenen Termin zurück', zur[0] === 0 && zur[1] === null, zur);
    const l4 = await p.evaluate(async () => { await window.BT_SHIM.syncNow(); return RKApp.gkLauf(true, '2026-12-21'); });
    ok('… und verschwindet aus dem Kalender', l4 && l4.bs && l4.bs.weg === 1 && bsE().length === 0, [l4, bsE()]);
    ok('neuer Urlaubstag → Termin verlängert', l2 && l2.ok && l2.neu === 1 && l2.weg === 1 && JSON.stringify(eigene()) === JSON.stringify(['2026-12-10…2026-12-11:Urlaub', '2026-12-28…2026-12-31:Urlaub']), [l2, eigene()]);
    // Wochenende/Feiertage zwischen Urlaubstagen werden überbrückt (Do 31.12. + Mo 4.1. → 31.12.–4.1.)
    const br = await p.evaluate(() => { const mo = RKApp.state.years['2027'].months.Januar; mo.C25 = { v: 'Urlaub' }; mo.C33 = { v: 'Urlaub' }; RKApp.rebuild(); const t = RKApp.gkTage('2026-12-21', '2027-12-20'); delete mo.C25; delete mo.C33; RKApp.rebuild(); return t; });
    ok('Wochenende/Feiertag zwischen Urlaubstagen überbrückt', ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'].every((d) => br.includes(d)), br);
    // Knopf der rechten Leiste: ohne Netz nur ein Hinweis, bei altem Skript öffnet er das Fenster
    await p.evaluate(() => { const u = RKApp.state.ui; u.reiter = 'rechts'; u.tab = 'reise'; RKApp.render(); }); await p.waitForSelector('#btnGk');
    await p.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }); return RKApp.gkKnopf(); });
    ok('Knopf ohne Netz: Hinweis, kein Fenster', /Ohne Netz/.test(await p.textContent('#toast')) && !(await p.$('#gkJetzt'))); await p.evaluate(() => { delete navigator.onLine; });
    await p.click('#btnGk'); ok('Knopf bei altem Skript: Fenster zum Erneuern', await p.waitForSelector('#gkJetzt', { timeout: 20000 }).then(() => true, () => false) && /Skript erneuern/.test(await p.textContent('#toast'))); await p.evaluate(() => { delete RKApp.state.ui.reiter; RKApp.render(); });
    // Fenster
    await p.evaluate(() => RKApp.openGkal());
    await p.waitForSelector('#gkJetzt', { timeout: 10000 });
    ok('Fenster zeigt „Verbunden“ und Kalender', /Familie/.test(await p.textContent('.gkbox')));
    await p.click('#gkJetzt');
    const msg = await bis(async () => { const t = await p.textContent('#gkMsg').catch(() => ''); return /Abgeglichen/.test(t) ? t : ''; }, 15000);
    ok('„Jetzt abgleichen“ meldet das Ergebnis', /Abgeglichen: 1 Urlaubstermin/.test(msg), msg);
    ok('… und sagt deutlich, dass noch das alte Skript läuft (nur eine Richtung)', /alte Skript \(Fassung 2/.test(msg) && (await p.evaluate(() => document.querySelector('#gkMsg').classList.contains('no') && document.querySelector('#gkErneu').open)), msg);
    ok('… im Fenster sichtbar', await p.evaluate(() => { const m = document.querySelector('#gkMsg').getBoundingClientRect(), b = document.querySelector('.gkbox').getBoundingClientRect(); return m.height > 10 && m.top >= b.top && m.bottom <= Math.min(b.bottom, innerHeight); })); if (process.env.BILD) { await p.screenshot({ path: process.env.BILD + '/alt.png' }); await p.setViewportSize({ width: 390, height: 844 }); await p.screenshot({ path: process.env.BILD + '/alt-handy.png' }); await p.setViewportSize({ width: 1400, height: 900 }); }
    // neue Web-App-URL („Neue Bereitstellung“ statt „Neue Version“) ohne Trennen übernehmen
    await p.fill('#gkUrl', 'https://example.org/x'); await p.click('#gkVerb'); ok('falsche neue URL abgelehnt, Verbindung bleibt', /Web-App-URL einfügen/.test(await p.textContent('#gkMsg')) && (await p.evaluate(() => RKApp.gkStatus(true))).verbunden);
    await p.route('**/api/google/verbinden', (x) => x.abort()); await p.fill('#gkUrl', SURL2); await p.click('#gkVerb'); await bis(async () => (await p.evaluate(() => document.querySelector('#gkMsg').classList.contains('no') && !document.querySelector('#gkVerb').disabled)), 15000);
    ok('Funkloch beim Übernehmen → keine Erfolgsmeldung, URL bleibt stehen', (await p.inputValue('#gkUrl')) === SURL2 && !/Web-App-URL einfügen/.test(await p.textContent('#gkMsg')), await p.textContent('#gkMsg')); await p.unroute('**/api/google/verbinden');
    await p.fill('#gkUrl', SURL); await p.click('#gkVerb'); ok('neue URL übernommen', await bis(async () => /Verbunden/.test(await p.textContent('#toast')) && (await p.$('#gkJetzt')), 15000));
    await bis(() => p.evaluate(() => /Zuletzt abgeglichen/.test((document.querySelector('#gkInfo') || {}).textContent || '')), 15000);
    // Automatik aus: kein Abgleich ohne „sofort“
    await p.evaluate(() => { RKApp.state.einst.gkAuto = 'aus'; });
    ok('Automatik aus → läuft nicht', await bis(async () => (await p.evaluate(() => RKApp.gkLauf(false, '2026-12-21'))) === 'aus', 15000)); // „laeuft“, solange der Abgleich nach der neuen URL noch läuft
    await p.evaluate(() => { delete RKApp.state.einst.gkAuto; });
    // ganz ohne Knopf: Eingabe → 8 s später steht es in Google; kurze Störung → von selbst noch einmal
    G.modus = 'stoerung';
    await p.evaluate(() => { document.querySelector('#modal').classList.add('hidden'); RKApp.state.years['2027'].months.Januar.C43 = { v: 'Bereitschaft' }; RKApp.rebuild(); RKApp.speichern();
      const S = window.BT_SHIM.state; let echt = S.zuletztOk; const bis = Date.now() + 9500; Object.defineProperty(S, 'zuletztOk', { configurable: true, get: () => (Date.now() < bis ? 1 : echt), set: (v) => { echt = v; } }); }); // erster Versuch: noch kein frischer Abgleich („warten“) – darf die Wiederholungen nach einem Fehler nicht hinauszögern
    ok('Eingabe während einer Störung → Fehler gemerkt', await bis(() => p.evaluate(() => /HTTP 503/.test(RKApp.state.ui.gkFehler || '')), 40000));
    G.modus = 'ok';
    // jetzt klappt der Urlaub, aber nur die Bereitschaft scheitert noch einmal: auch das wird wiederholt
    let nEin = 0; const echtC = KALS[1].createAllDayEvent; KALS[1].createAllDayEvent = (t, ...a) => { if (t === 'Bereitschaft' && !nEin++) throw new Error('kurz gestört'); return echtC(t, ...a); };
    ok('… und ohne Zutun nachgeholt', await bis(() => G.events.some((e) => e.titel === 'Bereitschaft' && e.start === '2027-01-09'), 100000) && nEin === 2, nEin);
    await p.evaluate(() => { delete RKApp.state.years['2027'].months.Januar.C43; RKApp.rebuild(); RKApp.speichern(); });
    ok('gelöscht → von selbst binnen 20 s aus dem Kalender', await bis(() => !G.events.some((e) => e.titel === 'Bereitschaft'), 20000));
    // den selbst gestarteten Abgleich der App zu Ende laufen lassen und weitere abschalten (sonst „läuft schon“ in Abschnitt 4)
    await p.evaluate(() => { RKApp.state.einst.gkAuto = 'aus'; });
    await bis(async () => !(await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'] })).laeuft, 20000);
    ok('keine Fehler in der Seite', errs.length === 0, errs);

    }
    if (TEIL !== 'basis') {
    if (TEIL === 'beide') await p.evaluate(() => { RKApp.state.years['2027'].months.Januar.C23 = { v: 'Urlaub' }; RKApp.rebuild(); RKApp.speichern(); });
    console.log('3b. Beide Richtungen (ab v2.57)');
    // nur dieser Abschnitt mit Skript-Fassung 3; vorher Zustand sichern
    const evVor = G.events.slice();
    G.events = [
      { id: 'geb', kal: 'Familie', titel: 'Geburtstag', start: '2026-12-28', ende: '2026-12-29', tags: {} },
      { id: 'mama', kal: 'Familie', titel: 'Urlaub Mama', start: '2027-02-08', ende: '2027-02-13', tags: {} },
      { id: 'papau', kal: 'Familie', titel: 'Urlaub', start: '2027-01-25', ende: '2027-01-30', tags: {} },
      { id: 'papab', kal: 'Familie', titel: 'Bereitschaft', start: '2027-01-16', ende: '2027-01-17', tags: {} },
      { id: 'eigenu', kal: 'Familie', titel: 'Urlaub', start: '2026-12-28', ende: '2026-12-31', tags: { bertravelex: 'urlaub' } }];
    // Automatik des Zeitgebers aus dem Weg: jeder Lauf hier ausdrücklich
    await p.evaluate(async () => { document.querySelector('#modal').classList.add('hidden'); if (document.activeElement) document.activeElement.blur(); const e = RKApp.state.einst; for (const k of Object.keys(e)) if (k.startsWith('bsa_')) delete e[k]; e.gkAuto = 'aus'; delete RKApp.state.ui.gkAlt3; RKApp.speichern(); await RKApp.gkStatus(true); });
    const lf = (vorher) => p.evaluate(async (v) => { if (v) { new Function('mo', 'st', v)(RKApp.state.years['2027'].months, RKApp.state); RKApp.rebuild(); RKApp.speichern(); } await new Promise((r) => setTimeout(r, 1000)); for (let i = 0; i < 40; i++) { await window.BT_SHIM.syncNow(); const r = await RKApp.gkLauf(true, '2026-12-21'); if (r !== 'warten' && r !== 'laeuft') { await new Promise((q) => setTimeout(q, 500)); return JSON.parse(JSON.stringify(r)); } await new Promise((q) => setTimeout(q, 250)); } return 'nie'; }, vorher || '');
    const rk = () => p.evaluate(() => ({ u: RKApp.gkSuche('2026-12-21', '2027-12-20', /^urlaub/i), b: RKApp.gkBsTage('2026-12-21', '2027-12-20') }));
    const gT = (id) => { const e = G.events.find((x) => x.id === id); return e ? e.start + '…' + e.ende : null; };
    let z = await lf();
    ok('altes Skript: weiter nur Abrechnung → Google, nichts übernommen', z.ok && !z.beide && (await rk()).u.length === 3, [z, await rk()]);
    ok('… mit einmaligem Hinweis „Skript erneuern“', /beide Richtungen/.test(await p.textContent('#toast')) && (await p.evaluate(() => RKApp.state.ui.gkAlt3)) === 1);
    bereitstellen(DEP, c3);
    z = await lf(); let R = await rk();
    ok('erster Lauf: Urlaub und Bereitschaft aus Google stehen in der Abrechnung', z.beide && ['2027-01-25', '2027-01-26', '2027-01-27', '2027-01-28', '2027-01-29'].every((d) => R.u.includes(d)) && R.u.length === 8 && JSON.stringify(R.b) === '["2027-01-16"]', [z, R]);
    ok('… Bereitschaft mit Beginn 7:15 und Ende 12:15', JSON.stringify(await p.evaluate(() => { const m = RKApp.state.years['2027'].months.Januar; return [m.B57, m.B58].map((x) => Math.round(((x || {}).v || 0) * 1440)); })) === '[435,735]');
    ok('… „Urlaub Mama“ nicht, nichts gelöscht, nichts doppelt', !R.u.some((d) => d >= '2027-02-01') && G.events.length === 5, [R, G.events]);
    z = await lf();
    ok('zweiter Lauf: beide Seiten gleich', z.beide && !z.neu && !z.weg && !z.hand && !z.lauf && !z.bs.neu, z);
    ok('Status: beide Richtungen', (await get('/api/google')).beide === true && !JSON.stringify(await get('/api/google')).includes('2027-01-25'));
    // Google: Urlaub verschoben, Bereitschaft gelöscht
    Object.assign(G.events.find((e) => e.id === 'papau'), { start: '2027-01-26', ende: '2027-02-02' });
    G.events = G.events.filter((e) => e.id !== 'papab');
    z = await lf(); R = await rk();
    ok('in Google verschoben/gelöscht → Abrechnung folgt', z.beide && !R.u.includes('2027-01-25') && R.u.includes('2027-02-01') && R.b.length === 0, [z, R]);
    ok('… Zeiten der Bereitschaft auch weg', await p.evaluate(() => { const m = RKApp.state.years['2027'].months.Januar; return !['B57', 'B58', 'C57'].some((k) => m[k] && m[k].v); }));
    ok('… Meldung', /Aus Google in die Abrechnung übernommen/.test(await p.textContent('#toast')), await p.textContent('#toast'));
    z = await lf();
    ok('… danach Ruhe, nichts kommt zurück', z.beide && !z.neu && !z.weg && !z.hand && !z.lauf && G.events.length === 4, [z, G.events]);
    // Abrechnung: ein Tag weg → selbst eingetragener Google-Termin wird gekürzt; ganz weg → gelöscht
    z = await lf("delete mo.Februar.C17"); // Mi 27.1.2027
    ok('Tag in der Abrechnung gelöscht → eigener Google-Termin geteilt, Rest bleibt', z.hand === 1 && z.neu === 1 && gT('papau') === '2027-01-28…2027-02-02' && G.events.some((e) => e.start === '2027-01-26' && e.ende === '2027-01-27' && e.titel === 'Urlaub'), [z, G.events, await rk()]);
    // Tag mit weiteren Angaben: Rückfrage
    await lf("mo.Januar.C71 = { v: 'x' }; delete mo.Januar.C71; mo.Februar.C27 = { v: 'Urlaub' }; mo.Februar.AH27 = { v: 'Notiz' }"); // Mo 1.2. steht schon; Notiz dazu
    G.events = G.events.filter((e) => e.id !== 'papau' && !(e.start <= '2027-02-01' && e.ende > '2027-02-01'));
    z = await lf(); R = await rk();
    ok('in Google gelöscht, Tag hat eine Bemerkung → bleibt und fragt nach', R.u.includes('2027-02-01') && !R.u.includes('2027-01-28') && await p.isVisible('#dlg [data-art=gkfrage]') && /01\.02\.2027.*weitere Angaben/.test(await p.textContent('#dlg')), [z, R, await p.textContent('#dlg')]);
    await p.click('#dlg [data-n]');
    z = await lf(); await p.click('#dlg [data-y]'); await warte(300); R = await rk();
    ok('… „Hier auch löschen“: Eintrag weg, Bemerkung bleibt', !R.u.includes('2027-02-01') && (await p.evaluate(() => (RKApp.state.years['2027'].months.Februar.AH27 || {}).v)) === 'Notiz', R);
    // behalten
    await lf("mo.Februar.C27 = { v: 'Urlaub' }");
    G.events = G.events.filter((e) => !(e.start <= '2027-02-01' && e.ende > '2027-02-01'));
    await lf(); await p.click('#dlg [data-b]'); await lf(); await lf(); R = await rk();
    ok('… „Behalten“: wieder in Google eingetragen', R.u.includes('2027-02-01') && G.events.some((e) => e.start <= '2027-02-01' && e.ende > '2027-02-01' && e.titel === 'Urlaub'), [R, G.events]);
    // Belegter Tag wird nie überschrieben
    G.events.push({ id: 'konf', kal: 'Familie', titel: 'Urlaub', start: '2027-02-03', ende: '2027-02-05', tags: {} });
    z = await lf("mo.Februar.C31 = { v: 'Kunde' }"); R = await rk(); // Mi 3.2.
    ok('Google-Urlaub auf belegtem Tag → nicht überschrieben, gemeldet; freier Tag übernommen', !R.u.includes('2027-02-03') && R.u.includes('2027-02-04') && (await p.evaluate(() => RKApp.state.years['2027'].months.Februar.C31.v)) === 'Kunde' && /03\.02\.2027.*Kunde/.test(await p.evaluate(() => RKApp.state.ui.gkKonflikt || '')) && gT('konf') === '2027-02-03…2027-02-05', [z, R]);
    // viele Tage auf einmal
    G.events.push({ id: 'lang', kal: 'Familie', titel: 'Urlaub', start: '2027-03-01', ende: '2027-03-20', tags: {} });
    await lf(); await lf();
    ok('drei Wochen aus Google übernommen', (await rk()).u.filter((d) => d >= '2027-03-01' && d <= '2027-03-19').length === 15);
    z = await lf("for (const m of ['März']) for (const k of Object.keys(mo[m])) if (mo[m][k].v === 'Urlaub') delete mo[m][k]");
    ok('15 Tage in der Abrechnung weg → Google erst nach Rückfrage', z.frage && gT('lang') === '2027-03-01…2027-03-20' && /15 Tage/.test(await p.textContent('#dlg')), [z, await p.textContent('#dlg')]);
    await p.click('#dlg [data-y]'); z = await lf();
    ok('… nach „In Google auch löschen“ entfernt', gT('lang') === null, [z, G.events]);
    G.events.push({ id: 'lang2', kal: 'Familie', titel: 'Urlaub', start: '2027-03-01', ende: '2027-03-20', tags: {} });
    await lf(); await lf(); G.events = G.events.filter((e) => e.id !== 'lang2');
    z = await lf(); R = await rk();
    ok('15 Tage in Google weg → Abrechnung erst nach Rückfrage', R.u.filter((d) => d >= '2027-03-01' && d <= '2027-03-19').length === 15 && /15 Tage/.test(await p.textContent('#dlg')), [z, R]);
    await p.setViewportSize({ width: 390, height: 844 }); if (process.env.BILD) await p.screenshot({ path: process.env.BILD + '/frage-handy.png' }); await p.setViewportSize({ width: 1400, height: 900 }); if (process.env.BILD) { await p.screenshot({ path: process.env.BILD + '/frage-pc.png' }); await p.evaluate(() => { document.documentElement.dataset.theme = 'dark'; }); await warte(600); await p.screenshot({ path: process.env.BILD + '/frage-dunkel.png' }); await p.evaluate(() => { delete document.documentElement.dataset.theme; }); }
    await p.click('#dlg [data-y]'); await lf(); R = await rk();
    ok('… nach „Hier auch löschen“ leer', !R.u.some((d) => d >= '2027-03-01'), R);
    ok('andere Termine unberührt', gT('geb') === '2026-12-28…2026-12-29' && gT('mama') === '2027-02-08…2027-02-13');
    // ---- Funde der Prüfung v2.57
    // anderes Gerät trägt am selben Tag etwas ein, während Google antwortet → nicht überschreiben
    G.events.push({ id: 'zg', kal: 'Familie', titel: 'Urlaub', start: '2027-04-06', ende: '2027-04-07', tags: {} });
    await p.evaluate(() => { const s = window.BT_SHIM, g = s.google; s.google = async (pf, b) => { const x = await g(pf, b); if (pf === '/urlaub') { s.google = g; await fetch('/api/ops', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: [{ op: 'set', id: 'y2027-m04', data: { v: 1, ov: { C37: { v: 'Kunde Zwei' } } } }] }) }); } return x; }; });
    z = await lf(); let c37 = await p.evaluate(() => (RKApp.state.years['2027'].months.April.C37 || {}).v);
    ok('Eintrag eines zweiten Geräts während des Abgleichs bleibt', c37 === 'Kunde Zwei' && z.rkNeu.u.includes('2027-04-06') && /06\.04\.2027.*Kunde Zwei/.test(await p.evaluate(() => RKApp.state.ui.gkKonflikt || '')), [z, c37]);
    G.events = G.events.filter((e) => e.id !== 'zg');
    // eigene Formel im Reiseanlass wird weder überschrieben noch still gelöscht
    G.events.push({ id: 'fo', kal: 'Familie', titel: 'Urlaub', start: '2027-04-07', ende: '2027-04-08', tags: {} });
    z = await lf("mo.April.C39 = { f: '\"\"' }");
    ok('eigene Formel bleibt stehen', (await p.evaluate(() => (RKApp.state.years['2027'].months.April.C39 || {}).f)) === '""' && /eigene Formel/.test(await p.evaluate(() => RKApp.state.ui.gkKonflikt || '')), z);
    G.events = G.events.filter((e) => e.id !== 'fo'); await lf('delete mo.April.C39; delete mo.April.C37');
    // in Google nur umbenannt → bleibt; danach wirklich gelöscht → weg
    G.events.push({ id: 'umb', kal: 'Familie', titel: 'Urlaub', start: '2027-04-12', ende: '2027-04-15', tags: {} });
    await lf(); await lf(); G.events.find((e) => e.id === 'umb').titel = 'Urlaub Kroatien'; await lf(); z = await lf(); R = await rk();
    ok('Google-Termin umbenannt → Urlaub bleibt, kein zweiter Termin', R.u.filter((d) => d.startsWith('2027-04')).length === 3 && G.events.filter((e) => e.start.startsWith('2027-04')).length === 1, [R, G.events]);
    G.events = G.events.filter((e) => e.id !== 'umb'); await lf(); R = await rk();
    ok('… danach gelöscht → auch hier weg', !R.u.some((d) => d.startsWith('2027-04')), R);
    // noch offene Seite der vorigen Fassung (ohne „beide“)
    { const vorE = JSON.stringify(G.events), a0 = G.aufrufe, x = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2027-04-20'], bereitschaft: [] });
      ok('ältere App-Seite: Hinweis statt Abgleich in eine Richtung', x.ok === false && x.art === 'neuladen' && /neue App-Fassung/.test(x.msg) && JSON.stringify(G.events) === vorE && G.aufrufe === a0 && !(await get('/api/google')).fehler, x); }
    // Cursor in einem Feld vergessen: nach 1 min ohne Tippen wird übernommen, auch in genau diesem Feld
    await p.evaluate(() => { RKApp.state.ui.month = 'Februar'; RKApp.state.ui.tab = 'reise'; RKApp.rebuild(); });
    G.events.push({ id: 'cur', kal: 'Familie', titel: 'Urlaub', start: '2027-02-10', ende: '2027-02-11', tags: {} });
    await p.focus('.in[data-ref=C45]'); z = await lf();
    ok('Cursor im Feld → wartet', z.spaeter === true && !(await rk()).u.includes('2027-02-10'), z);
    await p.evaluate(() => { RKApp.gkFeld.t -= 61000; }); z = await lf();
    ok('… nach 1 min ohne Eingabe übernommen, Feld zeigt es', !z.spaeter && (await rk()).u.includes('2027-02-10') && (await p.inputValue('.in[data-ref=C45]')) === 'Urlaub', [z, await p.inputValue('.in[data-ref=C45]')]);
    await p.evaluate(() => document.activeElement.blur()); await lf();
    ok('… und bleibt nach dem Verlassen des Feldes', (await rk()).u.includes('2027-02-10') && gT('cur') === '2027-02-10…2027-02-11');
    // ---- Funde der Nachprüfung v2.57: anderes Fenster davor (Feld bleibt das aktive), danach App verdeckt
    const weg = () => p.evaluate(() => { document.activeElement.dispatchEvent(new FocusEvent('blur')); RKApp.gkFeld.t -= 61000; }), zu = () => p.evaluate(() => { window.dispatchEvent(new Event('pagehide')); }), feld = () => p.inputValue('.in[data-ref=C47]');
    await p.focus('.in[data-ref=C47]'); await weg(); G.events.push({ id: 'fen', kal: 'Familie', titel: 'Urlaub', start: '2027-02-11', ende: '2027-02-12', tags: {} });
    await lf(); const fw = await feld(); await zu(); await lf(); R = await rk();
    ok('Fenster gewechselt: Urlaub aus Google bleibt, wenn die App danach verdeckt wird', fw === 'Urlaub' && R.u.includes('2027-02-11') && gT('fen') === '2027-02-11…2027-02-12', [fw, R.u, gT('fen')]);
    await p.evaluate(() => document.activeElement.blur()); await p.focus('.in[data-ref=C47]'); await weg(); G.events = G.events.filter((e) => e.id !== 'fen');
    await lf(); const fw2 = await feld(); await zu(); await lf(); R = await rk();
    ok('… ebenso umgekehrt: in Google Gelöschtes kommt nicht zurück', fw2 === '' && !R.u.includes('2027-02-11') && !G.events.some((e) => e.start <= '2027-02-11' && e.ende > '2027-02-11' && e.titel === 'Urlaub'), [fw2, R.u]);
    // anderes Gerät ändert die Zelle, während das Feld im Hintergrund steht
    await p.evaluate(async () => { await fetch('/api/ops', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: [{ op: 'update', id: 'y2027-m02', data: { ov: { C47: { v: 'Kunde Drei' } } } }] }) }); await window.BT_SHIM.syncNow(); });
    const fw3 = await bis(async () => (await feld()) === 'Kunde Drei', 8000); await zu();
    ok('… Änderung eines anderen Geräts erscheint im Feld und bleibt', fw3 && (await p.evaluate(() => (RKApp.state.years['2027'].months.Februar.C47 || {}).v)) === 'Kunde Drei', await feld());
    // nach Enter ist der Inhalt markiert: kommt dann eine fremde Änderung, ersetzt Tippen weiter alles
    await p.evaluate(() => document.activeElement.blur()); await p.focus('.in[data-ref=C45]'); await p.keyboard.press('Enter');
    await p.evaluate(async () => { await fetch('/api/ops', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: [{ op: 'update', id: 'y2027-m02', data: { ov: { C47: { v: 'Kunde Fuenf' } } } }] }) }); await window.BT_SHIM.syncNow(); });
    const fw4 = await bis(async () => (await feld()) === 'Kunde Fuenf', 8000); await p.keyboard.type('Neu'); const fw5 = await feld(); await p.evaluate(() => document.activeElement.blur());
    ok('… markiertes Feld bleibt markiert (Tippen ersetzt)', fw4 && fw5 === 'Neu', [fw4, fw5]);
    // getippt, dann Fenster gewechselt: gespeichert, zählt danach als vergessen; weiter tippen geht nicht verloren
    await p.fill('.in[data-ref=C47]', 'Kunde Vier'); await weg(); G.events.push({ id: 'fen2', kal: 'Familie', titel: 'Urlaub', start: '2027-02-12', ende: '2027-02-13', tags: {} });
    z = await lf(); await p.keyboard.type(' A'); await zu();
    ok('getippt und Fenster gewechselt → Übernahme läuft weiter, Weitertippen bleibt', !z.spaeter && (await rk()).u.includes('2027-02-12') && /Kunde Vier A|A/.test(await p.evaluate(() => (RKApp.state.years['2027'].months.Februar.C47 || {}).v)), [z, await feld()]);
    await p.evaluate(() => document.activeElement.blur()); G.events = G.events.filter((e) => e.id !== 'fen2'); await lf('delete mo.Februar.C47');
    // Auswahlfeld: gespeichert ist gespeichert
    const sel = await p.evaluate(() => { const e = document.querySelector('#tabbody select.in[data-ref]'); if (!e) return null; e.focus(); e.selectedIndex = e.options.length - 1; e.dispatchEvent(new Event('change', { bubbles: true })); RKApp.gkFeld.t -= 61000; return document.activeElement === e ? e.dataset.ref : 'x'; });
    G.events.push({ id: 'sel', kal: 'Familie', titel: 'Urlaub', start: '2027-02-12', ende: '2027-02-13', tags: {} }); z = await lf();
    ok('Cursor nach einer Auswahl im Auswahlfeld hält nichts auf', sel && sel !== 'x' && !z.spaeter && (await rk()).u.includes('2027-02-12'), [sel, z]);
    await p.evaluate(() => document.activeElement.blur()); G.events = G.events.filter((e) => e.id !== 'sel'); await lf(sel ? `delete mo.Februar['${sel}']` : '');
    // zwei Rückfragen: „Später“ bei der ersten hält die zweite nicht auf
    G.events.push({ id: 'zwei', kal: 'Familie', titel: 'Urlaub', start: '2027-03-01', ende: '2027-03-20', tags: {} }, { id: 'zwei2', kal: 'Familie', titel: 'Urlaub', start: '2027-04-12', ende: '2027-04-13', tags: {} });
    await lf(); await lf("mo.April.AH49 = { v: 'Notiz' }"); G.events = G.events.filter((e) => e.id !== 'zwei2');
    await lf("for (const k of Object.keys(mo['März'])) if (mo['März'][k].v === 'Urlaub') delete mo['März'][k]");
    const t1 = await p.textContent('#dlg'); await p.click('#dlg [data-n]'); await warte(200); const t2 = await p.textContent('#dlg');
    ok('„Später“ bei der ersten Rückfrage → die zweite kommt trotzdem', /fehlt ein Tag/.test(t1) && /12\.04\.2027/.test(t1) && /übrigen Angaben/.test(t1) && /In der Abrechnung fehlen 15 Tage/.test(t2), [t1, t2]);
    await p.click('#dlg [data-y]'); await lf(); await p.evaluate(() => { const b = document.querySelector('#dlg [data-n]'); if (b) b.click(); });
    ok('… und wird ausgeführt', gT('zwei') === null && (await rk()).u.includes('2027-04-12'), G.events);
    await p.evaluate(() => { delete RKApp.state.ui.gkGefragt; }); await lf(); await p.click('#dlg [data-y]'); await warte(300); await lf('delete mo.April.AH49');
    // älterer Import mischt sich nicht mehr ein
    ok('alter Bereitschafts-Import ruht', (await p.evaluate(async () => { delete RKApp.state.einst.gkAuto; const r = await RKApp.bsAutoLauf(true, '2026-12-21'); RKApp.state.einst.gkAuto = 'aus'; return r; })) === 'beide');
    // ganz von selbst (Zeitgeber), nicht während einer Eingabe
    G.events.push({ id: 'selbst', kal: 'Familie', titel: 'Bereitschaft', start: '2027-02-06', ende: '2027-02-07', tags: {} });
    await p.evaluate(() => { document.querySelector('#modal').classList.add('hidden'); delete RKApp.state.einst.gkAuto; const i = document.querySelector('#app input:not([type=hidden])'); if (i) i.focus(); delete RKApp.state.ui.gkHash; window.gkZ0 = RKApp.state.ui.gkZuletzt; RKApp.speichern(); });
    ok('Abgleich läuft auch während einer Eingabe', await bis(() => p.evaluate(() => RKApp.state.ui.gkZuletzt !== window.gkZ0), 25000)); await warte(1000);
    const tipp = await p.evaluate(() => !!(document.activeElement && document.activeElement.matches('input')));
    if (tipp) ok('während einer Eingabe wird nichts eingetragen', !(await rk()).b.includes('2027-02-06'));
    await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); RKApp.speichern(); });
    ok('danach ohne Zutun übernommen', await bis(async () => (await rk()).b.includes('2027-02-06'), 25000), await rk());
    await p.evaluate(() => RKApp.openGkal()); await p.waitForSelector('#gkJetzt'); if (process.env.BILD) { await p.screenshot({ path: process.env.BILD + '/fenster.png' }); await p.evaluate(() => { document.documentElement.dataset.theme = 'dark'; }); await warte(600); await p.screenshot({ path: process.env.BILD + '/fenster-dunkel.png' }); await p.evaluate(() => { delete document.documentElement.dataset.theme; }); }
    await p.click('#gkJetzt'); const m3 = await bis(async () => { const t = await p.textContent('#gkMsg').catch(() => ''); return /beide Richtungen/.test(t) ? t : ''; }, 20000);
    ok('Fenster meldet beide Richtungen', /Abgeglichen in beide Richtungen/.test(m3), m3);
    // App und Google nebeneinander: Klick zurück in die App sieht gleich in Google nach
    await p.evaluate(() => { document.querySelector('#modal').classList.add('hidden'); RKApp.state.ui.gkZuletzt = new Date(Date.now() - 40e3).toISOString(); });
    G.events.push({ id: 'fokus', kal: 'Familie', titel: 'Bereitschaft', start: '2027-02-20', ende: '2027-02-21', tags: {} });
    await p.evaluate(() => window.dispatchEvent(new Event('focus')));
    ok('beim Zurückklicken gleich übernommen', await bis(async () => (await rk()).b.includes('2027-02-20'), 20000), await rk());
    // Knopf „Abgleich“ in der rechten Leiste (ab v2.57.2)
    await p.evaluate(() => { const u = RKApp.state.ui; u.reiter = 'rechts'; u.tab = 'reise'; RKApp.render(); }); await p.waitForSelector('#btnGk');
    ok('Leiste: „Abgleich“ steht unter E-Mail', await p.evaluate(() => { const k = [...document.querySelectorAll('.tabs-r>button')].map((b) => b.id || b.dataset.tab); return k.indexOf('btnGk') > k.indexOf('btnMail') && /Abgleich/.test(document.querySelector('#btnGk').textContent); }));
    G.events.push({ id: 'knopf', kal: 'Familie', titel: 'Bereitschaft', start: '2027-02-27', ende: '2027-02-28', tags: {} });
    await p.click('#btnGk'); const dr = await p.evaluate(() => document.querySelector('#btnGk').classList.contains('dreht')); if (process.env.BILD) await p.screenshot({ path: process.env.BILD + '/knopf.png' });
    ok('… Klick gleicht ab, Symbol dreht sich solange', dr && await bis(async () => (await rk()).b.includes('2027-02-27') && !(await p.evaluate(() => document.querySelector('#btnGk').classList.contains('dreht'))), 20000), [dr, await rk()]);
    await p.click('#btnGk'); ok('… nichts zu tun → „beide Seiten sind gleich“', await bis(async () => /beide Seiten sind gleich/.test(await p.textContent('#toast')), 20000), await p.textContent('#toast'));
    // Anfrage prüfen
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: [], bereitschaft: [], beide: true });
    ok('beide Richtungen ohne Zeitraum → 400', r.status === 400, r);
    // zurück zum bisherigen Skript für Abschnitt 4
    await p.evaluate(() => { RKApp.state.einst.gkAuto = 'aus'; document.querySelector('#modal').classList.add('hidden'); });
    await bis(async () => !(await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29', '2026-12-30'] })).laeuft, 20000);
    G.events = evVor; bereitstellen(DEP, alsV2(c3));
    ok('keine Fehler in der Seite', errs.length === 0, errs);

    }
    if (TEIL !== 'beide') {
    console.log('4. Fehler, Erneut prüfen, Trennen');
    G.modus = 'weg';
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28'] });
    ok('Bereitstellung gelöscht → Fehler „weg“', !r.ok && r.art === 'weg', r);
    s = await get('/api/google');
    ok('… Status: nicht verbunden, gestört mit Grund', !s.verbunden && s.abgelaufen && /bereitgestellt/.test(s.abGrund), s);
    G.modus = 'ok';
    r = await post('/api/google/verbinden', { erneut: true });
    ok('„Erneut prüfen“ verbindet wieder', r.ok && r.verbunden, r);
    // Fenster im gestörten Zustand
    G.modus = 'weg';
    await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28'] });
    G.modus = 'ok';
    await p.evaluate(() => RKApp.openGkal());
    await p.waitForSelector('#gkNeu', { timeout: 10000 });
    ok('Fenster zeigt die Störung und „Erneut prüfen“', /Verbindung gestört/.test(await p.textContent('.gkbox')));
    await p.click('#gkNeu');
    await p.waitForSelector('#gkJetzt', { timeout: 15000 });
    ok('nach „Erneut prüfen“ wieder verbunden', /Verbunden/.test(await p.textContent('.gkbox')));
    r = await post('/api/google/trennen', {});
    ok('Trennen', r.ok, r);
    s = await get('/api/google');
    ok('danach nicht verbunden; Termine bleiben', !s.verbunden && !s.abgelaufen && eigene().length >= 2, s);
    // nicht verbunden (z. B. nach Umzug des Servers): einmal melden statt still nichts zu tun
    await p.evaluate(() => { delete RKApp.state.einst.gkAuto; });
    const vs = await p.evaluate(async () => { document.querySelector('#modal').classList.add('hidden'); delete RKApp.state.ui.gkGestoert; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); await RKApp.gkStatus(true); await window.BT_SHIM.syncNow(); await RKApp.gkLauf(false, '2026-12-21'); delete document.visibilityState; return RKApp.state.ui.gkGestoert || null; });
    ok('im Hintergrund wird nicht gemeldet (kommt beim Zurückkehren)', vs === null, vs);
    const nv = await p.evaluate(async () => { document.querySelector('#modal').classList.add('hidden'); delete RKApp.state.ui.gkGestoert; await RKApp.gkStatus(true); await window.BT_SHIM.syncNow(); const a = await RKApp.gkLauf(false, '2026-12-21'), t = document.querySelector('#toast').textContent; document.querySelector('#toast').textContent = ''; await RKApp.gkLauf(false, '2026-12-21'); return [a, t, document.querySelector('#toast').textContent]; });
    ok('nicht verbunden → genau eine Meldung', nv[0] === 'ohne' && /nicht verbunden/.test(nv[1]) && nv[2] === '', nv);
    await p.click('#btnData'); await p.waitForSelector('#gkAuf');
    ok('Import/Export zeigt „nicht verbunden“', !!(await bis(async () => /nicht verbunden/.test(await p.textContent('#gkStand')), 5000)));
    r = await post('/api/google/skript', {});
    ok('nach dem Trennen neuer Schlüssel', r.ok && !r.code.includes(token), r);
    // Fenster: Einrichten über die Oberfläche
    bereitstellen(DEP, r.code);
    await p.evaluate(() => RKApp.openGkal());
    await p.waitForSelector('#gkVerb', { timeout: 10000 });
    await bis(() => p.evaluate(() => (document.querySelector('#gkCode') || {}).value || ''), 5000);
    ok('Fenster: Code liegt bereit', /function doPost/.test(await p.evaluate(() => document.querySelector('#gkCode').value)));
    await p.fill('#gkUrl', 'https://falsch.example/x');
    await p.click('#gkVerb');
    ok('Fenster: falsche URL → Hinweis', /Web-App-URL/.test(await p.textContent('#gkMsg')));
    await p.fill('#gkUrl', SURL);
    await p.click('#gkVerb');
    await p.waitForSelector('#gkJetzt', { timeout: 15000 });
    ok('Fenster: verbunden über die eingefügte URL', /Familie/.test(await p.textContent('.gkbox')));
    ok('keine Fehler in der Seite', errs.length === 0, errs);
    ok('Server-Protokoll ohne Schlüssel und Adresse', !out.includes(token) && !out.includes(DEP) && !out.includes(r.code.match(/var SCHLUESSEL = "([^"]+)"/)[1]));
    }
  } catch (e) { fehler++; console.log('  ✗ Ausnahme: ' + (e && e.stack || e)); }
  await ende();
  console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen` : '\nAlle Google-Kalender-Prüfungen bestanden');
  process.exit(fehler ? 1 : 0);
})();
