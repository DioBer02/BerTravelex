'use strict';
// Test Check-in (ab v2.54.9): node test/checkin.js
// Nachgebauter Ortsdienst (wie OpenStreetMap Nominatim reverse) über ORT_URL, Server mit lokalem Ordner, Playwright mit
// freigegebenem Standort im Handy-Format. Nie gegen das echte Nominatim.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');
const { ortDienst, ortAus, zahl } = require('../lib/ort');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'checkin-' + process.pid);
const PORT = 3978, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort';
const VERSION = require('../package.json').version;
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined && !cond ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const bis = async (f, ms = 15000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) return v; await warte(150); } };

// ---- nachgebauter Ortsdienst: Antwort je gerundeter Breite (erfundene Orte)
const ORTE = {
  '47.100': { address: { village: 'Musterdorf', county: 'Landkreis Muster', state: 'Bayern' } },
  '47.200': { address: { town: 'Beispielstadt', county: 'Landkreis Muster' } },
  '47.300': { address: { city: 'Großstadt am See', suburb: 'Altstadt' } },
  '47.400': { address: { hamlet: 'Kleinweiler', county: 'Landkreis Muster' } },
  '47.500': { error: 'Unable to geocode' },
  '47.600': { address: { municipality: 'Gemeinde Ébene' } },
};
const D = { log: [], modus: 'ok' };
function dienst() {
  const s = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    D.log.push({ t: Date.now(), pfad: u.pathname, q: Object.fromEntries(u.searchParams), ua: req.headers['user-agent'] || '' });
    if (u.pathname === '/langsam') { setTimeout(() => { if (!res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); } }, 2000); return; }
    if (u.pathname === '/voll') { res.writeHead(429); return res.end('zu viele'); }
    const o = ORTE[u.searchParams.get('lat')];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(o || { error: 'Unable to geocode' }));
  });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => { s.url = 'http://127.0.0.1:' + s.address().port; r(s); }));
}

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  const DS = await dienst();

  console.log('1. Ortsdienst (lib/ort.js)');
  ok('Position streng geprüft', zahl('47.1', 90) === 47.1 && zahl(-11.5, 180) === -11.5 && [zahl('47,1', 90), zahl('1e1', 90), zahl('', 90), zahl(null, 90), zahl(NaN, 90), zahl(Infinity, 90), zahl('91', 90), zahl(181, 180), zahl(' 0x10', 90), zahl([47], 90)].every((v) => v === null));
  ok('Ortsname: Ortschaft vor Rückfall', ortAus({ address: { suburb: 'S', village: 'V', county: 'K' } }) === 'V' && ortAus({ address: { hamlet: 'H', county: 'K' } }) === 'H' && ortAus({ address: { county: 'K' } }) === 'K' && ortAus({ address: { road: 'R' } }) === '' && ortAus(null) === '');
  ok('Ortsname ohne unsichtbare Zeichen und Richtungssteuerung', ortAus({ address: { town: '\u202EOrt\u200B\uFEFF \u2066B\u2069\u00AD' } }) === 'Ort B');
  ok('Ortsname ohne Steuerzeichen, gekürzt', ortAus({ address: { town: ' A\u0000\nB ' } }) === 'A B' && Array.from(ortAus({ address: { city: 'x'.repeat(300) } })).length === 80);
  const lahm = ortDienst({ url: DS.url + '/langsam', zeitMs: 300, abstandMs: 10 });
  let r = await lahm.suchen(47.1, 11.5);
  ok('Zeitlimit → verständlicher Fehler', !r.ok && r.code === 'zeit' && /rechtzeitig/.test(r.msg), r);
  const weg = ortDienst({ url: 'http://127.0.0.1:9/reverse', abstandMs: 10 });
  r = await weg.suchen(47.1, 11.5);
  ok('kein Netz → verständlicher Fehler', !r.ok && r.code === 'offline', r);
  const voll = ortDienst({ url: DS.url + '/voll', abstandMs: 10 });
  r = await voll.suchen(47.1, 11.5);
  const n0 = D.log.length; const r2 = await voll.suchen(47.2, 11.5);
  ok('Dienst lehnt ab (429) → Hinweis und eine Minute Pause', !r.ok && r.code === 'abgelehnt' && !r2.ok && r2.code === 'abgelehnt' && D.log.length === n0, [r, r2]);
  r = await ortDienst({ url: DS.url + '/reverse', abstandMs: 10 }).suchen('x', 11);
  ok('ungültige Position → 400', !r.ok && r.status === 400 && r.code === 'bad_request', r);
  r = await ortDienst({ url: DS.url + '/reverse', abstandMs: 10 }).suchen(47.5, 11.5);
  ok('nichts gefunden → Hinweis', !r.ok && r.code === 'nichts', r);

  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
    WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', KALENDER_ICS_URL: '', RENAULT_EMAIL: '', RENAULT_PASSWORD: '', ORT_URL: DS.url + '/reverse' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => { out += d; process.stderr.write('[server] ' + d); });
  for (let i = 0; i < 100 && !/läuft auf/.test(out); i++) await warte(100);
  let browser = null;
  const ende = async () => { if (browser) await browser.close().catch(() => {}); srv.kill('SIGTERM'); await new Promise((f) => srv.on('exit', f)); DS.close(); fs.rmSync(TMP, { recursive: true, force: true }); };
  try {
    console.log('2. Server /api/ort');
    const lr = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(lr.headers.get('set-cookie')).split(';')[0];
    const serverZelle = async (docId, ref) => { const j = await (await fetch(URL0 + '/api/sync', { headers: { Cookie: cookie } })).json(); const d = j.docs.find((x) => x.id === docId); return d && d.data && d.data.ov && d.data.ov[ref] ? d.data.ov[ref].v : undefined; };
    const ueber = (a, b) => Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t)) * (Math.min(a.r, b.r) > Math.max(a.l, b.l) ? 1 : 0);
    const rechteck = (pg, sel) => pg.evaluate((q) => { const b = document.querySelector(q).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; }, sel);
    const MOBIL = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin' };
    const ort = async (body, c = cookie, typ = 'application/json') => { const x = await fetch(URL0 + '/api/ort', { method: 'POST', headers: Object.assign({ 'Content-Type': typ }, c ? { Cookie: c } : {}), body: typeof body === 'string' ? body : JSON.stringify(body) }); return Object.assign(await x.json().catch(() => ({})), { _st: x.status }); };
    r = await ort({ lat: 47.3001, lon: 11.5 }, '');
    ok('ohne Anmeldung → 401', r._st === 401 && r.code === 'unauthenticated', r);
    const nLog = D.log.length;
    r = await ort({ lat: 47.30012, lon: 11.50021 });
    ok('Ortsname „Großstadt am See“ (city vor suburb)', r._st === 200 && r.ok && r.ort === 'Großstadt am See', r);
    const q = D.log[D.log.length - 1];
    ok('Anfrage wie Nominatim verlangt (jsonv2, addressdetails, zoom, Deutsch, gerundete Position)', D.log.length === nLog + 1 && q.pfad === '/reverse' && q.q.format === 'jsonv2' && q.q.addressdetails === '1' && q.q.zoom === '14' && q.q['accept-language'] === 'de' && q.q.lat === '47.300' && q.q.lon === '11.500', q);
    ok('User-Agent mit App-Name und Version, ohne E-Mail', q.ua.includes('leoBerTravelex/' + VERSION) && !/@/.test(q.ua), q.ua);
    r = await ort({ lat: '47.30039', lon: '11.50044' });
    ok('gleicher Ort (≈ 100 m) aus dem Zwischenspeicher – Dienst nicht gefragt', r.ok && r.ort === 'Großstadt am See' && D.log.length === nLog + 1, [r, D.log.length - nLog]);
    const t0 = D.log.length;
    const [a, b] = await Promise.all([ort({ lat: 47.4, lon: 11.5 }), ort({ lat: 47.6, lon: 11.5 })]);
    const abst = D.log[t0 + 1] && D.log[t0] ? D.log[t0 + 1].t - D.log[t0].t : -1;
    ok('zwei verschiedene Orte gleichzeitig → höchstens 1 Anfrage/s an den Dienst', a.ok && b.ok && abst >= 1000, [a, b, abst]);
    ok('Rückfall auf hamlet bzw. municipality', a.ort === 'Kleinweiler' && b.ort === 'Gemeinde Ébene', [a, b]);
    r = await ort({ lat: 47.5, lon: 11.5 });
    ok('nichts gefunden → verständlicher Hinweis', r._st === 200 && !r.ok && r.code === 'nichts' && /kein Ortsname/.test(r.msg), r);
    r = await ort({ lat: 95, lon: 11.5 });
    ok('ungültige Position → 400', r._st === 400 && !r.ok, r);
    r = await ort({ lat: '47.1; DROP', lon: 11.5 });
    ok('Text statt Zahl → 400', r._st === 400, r);
    r = await ort('lat=47.1&lon=11.5', cookie, 'application/x-www-form-urlencoded');
    ok('nur JSON', r._st === 415, r);
    const gx = await fetch(URL0 + '/api/ort?lat=47.1&lon=11.5', { headers: { Cookie: cookie } });
    ok('keine Position in der Adresse (GET nicht angeboten)', gx.status === 404, gx.status);

    console.log('3. App (Handy, Design „Leiste oben“)');
    browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, geolocation: { latitude: 47.10003, longitude: 11.50004 }, permissions: ['geolocation'], locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    const p = await ctx.newPage(); const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(URL0 + '/'); await p.fill('#pw', PW); await Promise.all([p.waitForNavigation(), p.click('button[type=submit]')]);
    await p.waitForSelector('#app', { timeout: 20000 });
    // heutiges Abrechnungsjahr (21.12. gehört zum Folgejahr) und 2026/2027 für die Jahreswechsel-Prüfung anlegen
    const heute = await p.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
    const jT = +heute.slice(0, 4) + (heute.slice(5, 7) === '12' && +heute.slice(8, 10) >= 21 ? 1 : 0);
    const jahre = [...new Set([2026, 2027, jT])];
    await p.evaluate(async (js) => { const db = await window.claude.use('db'); const c = db.collection('data/users/owner'); for (const y of js) await c.doc(`y${y}-i`).set({ v: 1, info: { B15: { v: y } }, signature: null }); await c.doc('y2027-m01').set({ v: 1, ov: { C9: { v: 'Kundentermin' }, C11: { f: '"fest"' } } }); }, jahre);
    await p.reload(); await p.waitForSelector('#app');
    await bis(() => p.evaluate((js) => js.every((y) => !!RKApp.state.years[y]), jahre));
    await p.evaluate(() => RKApp.setDesign('b'));
    await p.evaluate(() => { RKApp.checkinMaxAlter = 0; }); // im Test springt der Standort sofort (sonst bis 60 s alter Standort)
    await p.waitForSelector('#fabOrt', { state: 'visible', timeout: 10000 });
    const tag = await p.evaluate((iso) => { const t = RKApp.findDay(iso); return { y: t.y, sheet: t.sheet, row: t.row }; }, heute);
    ok('heutige Zeile gefunden (Jahr ' + jT + ')', tag.y === String(jT) && tag.row >= 5, tag);
    const cWert = () => p.evaluate((t) => { const o = RKApp.state.years[t.y].months[t.sheet]; return o && o['C' + t.row] ? o['C' + t.row].v : undefined; }, tag);
    const lage = await p.evaluate(() => { const a = document.querySelector('#fabOrt').getBoundingClientRect(), b = document.querySelector('#fabScan').getBoundingClientRect(), l = document.querySelector('.tabs').getBoundingClientRect(); return { a: [a.left, a.top, a.right, a.bottom], b: [b.left, b.top, b.right, b.bottom], leiste: l.top, w: innerWidth }; });
    ok('Knopf rund direkt über der Kamera, über der Leiste, im Bild', lage.a[3] <= lage.b[1] - 6 && lage.b[1] - lage.a[3] <= 20 && Math.abs((lage.a[0] + lage.a[2]) / 2 - (lage.b[0] + lage.b[2]) / 2) < 1.5 && lage.b[3] <= lage.leiste && lage.a[2] <= lage.w, lage);
    const vor = await cWert();
    ok('heute noch leer', vor === undefined || vor === null || vor === '', vor);
    // 1. Check-in
    await p.click('#fabOrt');
    let toast = await bis(async () => { const t = await p.textContent('#toast'); return /eingetragen|nicht|kein/i.test(t) ? t : ''; });
    ok('Toast „📍 Musterdorf eingetragen (…)“', /📍 Musterdorf eingetragen \(\w\w \d\d\.\d\d\.\d{4}\)/.test(toast), toast);
    ok('Quellenangabe © OpenStreetMap im Toast und am Knopf', /© OpenStreetMap/.test(toast) && /© OpenStreetMap/.test(await p.getAttribute('#fabOrt', 'title')), toast);
    ok('Ort im heutigen Tag', (await cWert()) === 'Musterdorf', await cWert());
    ok('Karte von heute zeigt den Ort', await p.evaluate((t) => { const el = document.querySelector(`#tabbody .today .in[data-ref="C${t.row}"]`); return !!el && el.value === 'Musterdorf'; }, tag));
    // 2. Check-in, anderer Ort
    await p.waitForFunction(() => !document.querySelector('#fabOrt').dataset.busy);
    await p.evaluate(() => document.querySelector('#toast').classList.add('hidden'));
    await ctx.setGeolocation({ latitude: 47.2, longitude: 11.5 });
    await p.click('#fabOrt');
    toast = await bis(async () => { const t = await p.textContent('#toast'); return /Beispielstadt/.test(t) ? t : ''; });
    ok('zweiter Ort angehängt: „Musterdorf - Beispielstadt“', (await cWert()) === 'Musterdorf - Beispielstadt' && /eingetragen/.test(toast), [await cWert(), toast]);
    // 3. gleicher Ort → nicht doppelt
    await p.waitForFunction(() => !document.querySelector('#fabOrt').dataset.busy);
    const vorDienst = D.log.length;
    await p.click('#fabOrt');
    toast = await bis(async () => { const t = await p.textContent('#toast'); return /schon/.test(t) ? t : ''; });
    ok('gleicher Ort → nicht doppelt, Hinweis', (await cWert()) === 'Musterdorf - Beispielstadt' && /Beispielstadt steht schon als letzter Ort/.test(toast), [await cWert(), toast]);
    ok('… aus dem Zwischenspeicher (Dienst nicht gefragt)', D.log.length === vorDienst, D.log.length - vorDienst);
    // doppelter Klick: zweiter Aufruf während des ersten tut nichts
    await p.waitForFunction(() => !document.querySelector('#fabOrt').dataset.busy);
    const dk = await p.evaluate(async () => { const a = RKApp.checkin(); const busy = !!document.querySelector('#fabOrt').dataset.busy; const b = await RKApp.checkin(); return [await a, b, busy]; });
    ok('doppelter Klick tut nichts, Knopf zeigt Ladeanzeige', dk[1] === 'laeuft' && dk[2] === true && dk[0] === 'doppelt', dk);
    // Gespeichert auf dem Server
    await p.evaluate(() => window.BT_SHIM.syncNow());
    const mm = String(['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'].indexOf(tag.sheet) + 1).padStart(2, '0');
    const amServer = await bis(async () => { const j = await (await fetch(URL0 + '/api/sync', { headers: { Cookie: cookie } })).json(); const d = j.docs.find((x) => x.id === `y${tag.y}-m${mm}`); return d && d.data && d.data.ov && d.data.ov['C' + tag.row] && d.data.ov['C' + tag.row].v === 'Musterdorf - Beispielstadt'; });
    ok('auf dem Server gespeichert', !!amServer);

    console.log('4. Regeln beim Eintragen');
    const tx = await p.evaluate(() => [RKApp.checkinText('', 'A'), RKApp.checkinText('A', 'B'), RKApp.checkinText('A - B', 'b '), RKApp.checkinText('A - Éclair', 'ECLAIR'), RKApp.checkinText('A – Straße', 'strasse'), RKApp.checkinText('Büro -', 'C'), RKApp.checkinText('A - B', 'A'), RKApp.checkinText('Zeile 1\nB', 'b')]);
    ok('Text-Regeln (leer, anhängen, gleich ohne Groß/klein/Akzente, Trenner „ - “)', tx[0].text === 'A' && tx[1].text === 'A - B' && tx[2].doppelt && tx[3].doppelt && tx[4].doppelt && tx[5].text === 'Büro - C' && !tx[6].doppelt && tx[6].text === 'A - B - A' && tx[7].doppelt, tx);
    const tz = await p.evaluate(() => [RKApp.checkinText('Ixelles - Elsene', 'Ixelles - Elsene'), RKApp.checkinText('X - Ixelles - Elsene', 'ixelles – elsene'), RKApp.checkinText('Elsene', 'Ixelles - Elsene'), RKApp.checkinText('Ort', 'Ort\u200B'), RKApp.checkinText('Ort\u200E', 'ORT'), RKApp.checkinText('A - B', 'C - A')]);
    ok('Ortsname mit eigenem „ - “ und unsichtbaren Zeichen nicht doppelt', tz[0].doppelt && tz[1].doppelt && !tz[2].doppelt && tz[2].text === 'Elsene - Ixelles - Elsene' && tz[3].doppelt && tz[4].doppelt && !tz[5].doppelt && tz[5].text === 'A - B - C - A', tz);
    const th = await p.evaluate(() => [RKApp.checkinText('Musterdorf-Beispielstadt', 'Beispielstadt'), RKApp.checkinText('Musterdorf -Beispielstadt', 'Beispielstadt'), RKApp.checkinText('Musterdorf- Beispielstadt', 'beispielstadt'), RKApp.checkinText('Musterdorf-', 'Beispielstadt'), RKApp.checkinText('Musterdorf –', 'Beispielstadt'), RKApp.checkinText('Garmisch-Partenkirchen', 'Garmisch-Partenkirchen'), RKApp.checkinText('Musterdorf-Beispielstadt', 'Stadt'), RKApp.checkinText('Musterdorf -', 'Beispielstadt')]);
    ok('von Hand getippte Trenner ohne Leerzeichen („A-B“, „A -B“, „A- B“, „A-“)', th[0].doppelt && th[1].doppelt && th[2].doppelt && !th[3].doppelt && th[3].text === 'Musterdorf - Beispielstadt' && th[4].text === 'Musterdorf - Beispielstadt' && th[5].doppelt && !th[6].doppelt && th[6].text === 'Musterdorf-Beispielstadt - Stadt' && th[7].text === 'Musterdorf - Beispielstadt', th);
    let e = await p.evaluate(() => RKApp.checkinEintragen('Musterdorf', '2026-12-23'));
    ok('eigener Text bleibt vorn: „Kundentermin - Musterdorf“', e.ok && e.y === '2027' && e.sheet === 'Januar' && e.row === 9 && (await p.evaluate(() => RKApp.state.years['2027'].months.Januar.C9.v)) === 'Kundentermin - Musterdorf', e);
    e = await p.evaluate(() => RKApp.checkinEintragen('Musterdorf', '2026-12-24'));
    ok('eigene Formel → nichts geändert, Hinweis', !e.ok && /Formel/.test(e.msg) && (await p.evaluate(() => JSON.stringify(RKApp.state.years['2027'].months.Januar.C11))) === '{"f":"\\"fest\\""}', e);
    e = await p.evaluate(() => RKApp.checkinEintragen('Musterdorf', '2026-12-21'));
    ok('21.12. gehört zum Folgejahr (Januar 2027, erste Zeile)', e.ok && e.y === '2027' && e.sheet === 'Januar' && e.row === 5 && (await p.evaluate(() => RKApp.state.years['2027'].months.Januar.C5.v)) === 'Musterdorf', e);
    e = await p.evaluate(() => RKApp.checkinEintragen('Musterdorf', '2026-12-20'));
    ok('20.12. bleibt im Dezember 2026', e.ok && e.y === '2026' && e.sheet === 'Dezember', e);
    e = await p.evaluate(() => RKApp.checkinEintragen('Musterdorf', '2030-03-03'));
    ok('Abrechnungsjahr fehlt → Hinweis', !e.ok && /kein Abrechnungsjahr 2030/.test(e.msg), e);
    // Fokus im Reiseanlass von heute → nicht dazwischenschreiben
    const fk = await p.evaluate((t) => { const el = document.querySelector(`#tabbody .in[data-ref="C${t.row}"]`); if (!el) return null; el.focus(); const r = RKApp.checkinEintragen('Musterdorf'); el.blur(); return r; }, tag);
    ok('Feld in Bearbeitung → nichts geändert', fk && !fk.ok && /bearbeitet/.test(fk.msg) && (await cWert()) === 'Musterdorf - Beispielstadt', fk);
    // Reiseanlass kam von einem Beleg (ap.ort), Check-in am selben Ort bestätigt ihn → bleibt nach dem Löschen des Belegs
    const t22 = await p.evaluate(() => { const t = RKApp.findDay('2026-12-22'); return { y: t.y, sheet: t.sheet, row: t.row }; });
    const ov22 = {}; ov22['C' + t22.row] = { v: 'Musterdorf' };
    await p.evaluate(() => window.BT_SHIM.syncNow());
    await fetch(URL0 + '/api/ops', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ ops: [
      { op: 'update', id: 'y2027-m01', data: { ov: ov22 } },
      { op: 'set', id: 'y2027-b-rtest01', data: { v: 1, b: { id: 'rtest01', sheet: t22.sheet, row: t22.row, cat: 'sonst', amt: null, nr: 7, date: '2026-12-22', vendor: 'Testladen', ap: { ort: 'Musterdorf' }, at: '2026-12-22T10:00:00.000Z' } } }] }) });
    await p.evaluate(() => window.BT_SHIM.syncNow());
    await bis(() => p.evaluate((t) => !!(RKApp.state.years['2027'].receipts || {}).rtest01 && ((RKApp.state.years['2027'].months.Januar || {})['C' + t.row] || {}).v === 'Musterdorf', t22));
    e = await p.evaluate(() => RKApp.checkinEintragen('Musterdorf', '2026-12-22'));
    ok('Beleg-Ort per Check-in bestätigt (steht schon, ap.ortCk)', !e.ok && e.doppelt && (await p.evaluate(() => RKApp.state.years['2027'].receipts.rtest01.ap.ortCk)) === 1, e);
    await p.evaluate(() => { RKApp.state.current = '2027'; RKApp.state.ui.month = 'Januar'; RKApp.state.ui.tab = 'belege'; RKApp.rebuild(); });
    await p.waitForSelector('.rcard[data-rid="rtest01"] [data-del]', { timeout: 8000 });
    await p.click('.rcard[data-rid="rtest01"] [data-del]');
    await p.click('#dlg [data-y]');
    await bis(() => p.evaluate(() => !(RKApp.state.years['2027'].receipts || {}).rtest01));
    ok('… Beleg gelöscht, bestätigter Ort bleibt', (await p.evaluate((t) => ((RKApp.state.years['2027'].months.Januar || {})['C' + t.row] || {}).v, t22)) === 'Musterdorf');
    await p.evaluate((t) => { RKApp.state.current = t.y; RKApp.state.ui.month = t.sheet; RKApp.state.ui.tab = 'reise'; RKApp.rebuild(); }, tag);
    await p.waitForSelector('#fabOrt', { state: 'visible' });

    console.log('4b. Jahr fehlt, Tageswechsel während der Abfrage');
    const r20 = await p.evaluate(() => RKApp.findDay('2026-12-20').row);
    await bis(async () => { await p.evaluate(() => window.BT_SHIM.syncNow()); return (await serverZelle('y2026-m12', 'C' + r20)) === 'Musterdorf'; });
    const ctxU = await browser.newContext(Object.assign({ geolocation: { latitude: 47.2, longitude: 11.5 }, permissions: ['geolocation'] }, MOBIL));
    await ctxU.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    await ctxU.addInitScript(() => { const o = Geolocation.prototype.getCurrentPosition; Geolocation.prototype.getCurrentPosition = function (...a) { window.__geoN = (window.__geoN || 0) + 1; return o.apply(this, a); }; });
    const pU = await ctxU.newPage(); pU.on('pageerror', (x) => errs.push(x.message));
    await pU.clock.setFixedTime(new Date('2030-03-03T10:00:00+01:00'));
    await pU.goto(URL0 + '/'); await pU.waitForSelector('#app', { timeout: 20000 });
    const t20 = await bis(() => pU.evaluate(async () => { await window.BT_SHIM.syncNow(); if (!RKApp.state.years['2026'] || !RKApp.state.years['2027']) return null; const t = RKApp.findDay('2026-12-20'); const v = ((RKApp.state.years[t.y].months[t.sheet] || {})['C' + t.row] || {}).v; return v === 'Musterdorf' ? { y: t.y, sheet: t.sheet, row: t.row } : null; }));
    await pU.evaluate(() => { RKApp.checkinMaxAlter = 0; });
    let nD0 = D.log.length;
    const rj = await pU.evaluate(() => RKApp.checkin());
    const tj = await pU.textContent('#toast');
    ok('Jahr fehlt → sofort Hinweis, ohne Standort und Ortsdienst', rj === 'jahr' && /📍 .*kein Abrechnungsjahr 2030/.test(tj) && !(await pU.evaluate(() => window.__geoN)) && D.log.length === nD0, [rj, tj]);
    const c21 = (pg) => pg.evaluate(() => ((RKApp.state.years['2027'].months.Januar || {}).C5 || {}).v);
    const c21vor = await c21(pU);
    await pU.clock.setFixedTime(new Date('2026-12-20T23:59:50+01:00'));
    let frei; const tor = new Promise((f) => { frei = f; });
    await pU.route('**/api/ort', async (route) => { await tor; await route.continue(); });
    const lauf = pU.evaluate(() => RKApp.checkin());
    await warte(800);
    await pU.clock.setFixedTime(new Date('2026-12-21T00:00:04+01:00'));
    frei();
    const rm = await lauf;
    const c20 = await pU.evaluate((t) => ((RKApp.state.years[t.y].months[t.sheet] || {})['C' + t.row] || {}).v, t20);
    ok('Tageswechsel während der Abfrage → Tag des Klicks (20.12.), 21.12. unverändert', rm === 'ok' && t20.y === '2026' && c20 === 'Musterdorf - Beispielstadt' && (await c21(pU)) === c21vor, [rm, c20, c21vor, await c21(pU), await pU.textContent('#toast')]);
    await ctxU.close();

    console.log('5. Standort verweigert, Desktop, Fehler');
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    await ctx2.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const p2 = await ctx2.newPage(); p2.on('pageerror', (x) => errs.push(x.message));
    await p2.goto(URL0 + '/'); await p2.waitForSelector('#fabOrt', { state: 'visible', timeout: 20000 });
    await bis(() => p2.evaluate((t) => { const o = RKApp.state.years[t.y] && RKApp.state.years[t.y].months[t.sheet]; return o && o['C' + t.row] && o['C' + t.row].v === 'Musterdorf - Beispielstadt'; }, tag));
    const nD = D.log.length;
    await p2.click('#fabOrt');
    toast = await bis(async () => { const t = await p2.textContent('#toast'); return /Standort/.test(t) ? t : ''; });
    ok('Standort verweigert → Hinweis (mit iPhone-Weg), nichts geändert', /Standort nicht erlaubt/.test(toast) && /iPhone/.test(toast) && D.log.length === nD && (await p2.evaluate((t) => RKApp.state.years[t.y].months[t.sheet]['C' + t.row].v, tag)) === 'Musterdorf - Beispielstadt', toast);
    ok('Fehler-Toast rot', await p2.evaluate(() => document.querySelector('#toast').classList.contains('err')));
    const tr2 = await rechteck(p2, '#toast');
    ok('langer Hinweis verdeckt die runden Knöpfe nicht (Design a)', ueber(tr2, await rechteck(p2, '#fabOrt')) === 0 && ueber(tr2, await rechteck(p2, '#fabScan')) === 0, [tr2, await rechteck(p2, '#fabOrt')]);
    await ctx2.close();
    // kein Ort gefunden
    await p.evaluate(() => document.querySelector('#toast').classList.add('hidden'));
    await ctx.setGeolocation({ latitude: 47.5, longitude: 11.5 });
    await p.click('#fabOrt');
    toast = await bis(async () => { const t = await p.textContent('#toast'); return /kein Ortsname/.test(t) ? t : ''; });
    ok('kein Ort gefunden → Hinweis, nichts geändert', /kein Ortsname/.test(toast) && (await cWert()) === 'Musterdorf - Beispielstadt', toast);
    // langer Hinweis im Design b (Standort entzogen)
    await p.evaluate(() => document.querySelector('#toast').classList.add('hidden'));
    await ctx.clearPermissions();
    await p.click('#fabOrt');
    toast = await bis(async () => { const t = await p.textContent('#toast'); return /Standort nicht erlaubt/.test(t) ? t : ''; });
    const trb = await rechteck(p, '#toast');
    ok('langer Hinweis verdeckt die runden Knöpfe nicht (Design b)', !!toast && ueber(trb, await rechteck(p, '#fabOrt')) === 0 && ueber(trb, await rechteck(p, '#fabScan')) === 0, [toast, trb, await rechteck(p, '#fabOrt')]);
    await ctx.grantPermissions(['geolocation'], { origin: URL0 });
    // ganz unten: unter den runden Knöpfen liegt keine Kennzahl-Kachel
    for (const des of ['b', 'a']) {
      await p.evaluate((d) => RKApp.setDesign(d), des);
      await p.waitForSelector('#fabOrt', { state: 'visible' });
      await p.evaluate(() => window.scrollTo(0, 1e6)); await warte(400);
      const unter = await p.evaluate(() => { const r = []; for (const id of ['#fabOrt', '#fabScan']) { const b = document.querySelector(id).getBoundingClientRect(); for (const [fx, fy] of [[.5, .5], [.15, .5], [.85, .5], [.5, .15], [.5, .85]]) { const x = document.elementsFromPoint(b.left + b.width * fx, b.top + b.height * fy).filter((el) => !el.closest('.fab'))[0]; if (x && x.closest('#kpis')) r.push(id + ':' + x.className); } } return r; });
      ok(`am Seitenende keine Kachel unter den runden Knöpfen (Design ${des})`, unter.length === 0, unter);
    }
    await p.evaluate(() => RKApp.setDesign('b'));
    // Desktop: kein runder Knopf
    await p.setViewportSize({ width: 1300, height: 860 });
    ok('am Desktop kein runder Knopf', await p.evaluate(() => getComputedStyle(document.querySelector('#fabOrt')).display === 'none'));
    await p.setViewportSize({ width: 390, height: 844 });
    console.log('6. Zwei Geräte: PC tippt, Handy checkt mit altem Stand ein');
    const mm2 = String(['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'].indexOf(tag.sheet) + 1).padStart(2, '0');
    const docId = `y${tag.y}-m${mm2}`, refC = 'C' + tag.row;
    const ctxA = await browser.newContext({ viewport: { width: 1300, height: 860 }, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    await ctxA.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const pA = await ctxA.newPage(); pA.on('pageerror', (x) => errs.push(x.message));
    await pA.goto(URL0 + '/'); await pA.waitForSelector('#app', { timeout: 20000 });
    const ctxB = await browser.newContext(Object.assign({ geolocation: { latitude: 47.3, longitude: 11.5 }, permissions: ['geolocation'] }, MOBIL));
    await ctxB.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const pB = await ctxB.newPage(); pB.on('pageerror', (x) => errs.push(x.message));
    await pB.goto(URL0 + '/'); await pB.waitForSelector('#fabOrt', { state: 'visible', timeout: 20000 });
    await pB.evaluate(() => { RKApp.checkinMaxAlter = 0; return window.BT_SHIM.syncNow(); });
    const bWert = () => pB.evaluate((t) => ((RKApp.state.years[t.y].months[t.sheet] || {})['C' + t.row] || {}).v, tag);
    await bis(async () => (await bWert()) === 'Musterdorf - Beispielstadt');
    const selC = `#tabbody .in[data-ref="${refC}"]`;
    await pA.waitForSelector(selC, { timeout: 10000 });
    await pA.fill(selC, 'Kundentermin Test'); await pA.press(selC, 'Tab');
    await pA.evaluate(() => window.BT_SHIM.syncNow());
    await bis(async () => (await serverZelle(docId, refC)) === 'Kundentermin Test', 8000);
    const bAlt = await bWert();
    await pB.click('#fabOrt');
    const tB = await bis(async () => { const t = await pB.textContent('#toast'); return /📍/.test(t) ? t : ''; });
    const endS = await bis(async () => { const v = await serverZelle(docId, refC); return v === 'Kundentermin Test - Großstadt am See' ? v : ''; }, 10000);
    ok('Check-in gleicht vorher ab: Eingabe des anderen Geräts bleibt vorn', bAlt === 'Musterdorf - Beispielstadt' && endS === 'Kundentermin Test - Großstadt am See' && /Großstadt am See eingetragen/.test(tB), [bAlt, await serverZelle(docId, refC), tB]);
    await ctxA.close(); await ctxB.close();
    ok('keine Fehler in der Seite', errs.length === 0, errs);
    ok('Server-Protokoll ohne Koordinaten und Ortsnamen', !/47\.\d|11\.5|Musterdorf|Beispielstadt|Großstadt|Kleinweiler|Ébene/.test(out), out.slice(-600));
  } catch (x) { fehler++; console.log('  ✗ Ausnahme: ' + (x && x.stack || x)); }
  await ende();
  console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen` : '\nAlle Check-in-Prüfungen bestanden');
  process.exit(fehler ? 1 : 0);
})();
