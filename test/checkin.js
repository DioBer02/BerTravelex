'use strict';
// Test Check-in (ab v2.54.9, ab v2.55 ohne Server und ohne Netz): node test/checkin.js
// Ortsliste im Gerät (public/orte-<sha>.bin, src/orte.js), Server mit lokalem Ordner, Playwright mit freigegebenem Standort im Handy-Format.
// Positionen sind beliebig gewählte Punkte (Großstädte, Meer) – keine Orte des Nutzers; die erwarteten Namen rechnet der Test mit src/orte.js aus.
const { spawn } = require('child_process');
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'checkin-' + process.pid);
const PORT = 3978, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort';
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined && !cond ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const bis = async (f, ms = 15000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) return v; await warte(150); } };
const rx = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BILDER = process.env.BT_BILDER || ''; // Ordner für Bildschirmfotos (optional)

// frisches Modul (eigener Zustand je Aufruf)
const neuesOrte = () => { delete require.cache[require.resolve('../src/orte.js')]; return require('../src/orte.js'); };

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  console.log('1. Ortsliste (src/orte.js, public/orte-*.bin)');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const adr = (/<script type="text\/plain" id="rkOrteQ">(\/orte-[0-9a-f]{12}\.bin)<\/script>/.exec(html) || [])[1];
  ok('Adresse der Ortsliste im Kopf der Seite, Datei mit Prüfsumme im Namen vorhanden', !!adr && fs.existsSync(path.join(ROOT, 'public', adr.slice(1))), adr);
  const bin = fs.readFileSync(path.join(ROOT, 'public', adr.slice(1)));
  ok('Ortsliste nicht in die Seite eingebettet (Seite < 1,7 MB, Liste eigene Datei)', html.length < 1.7e6 && bin.length > 500000 && bin.length < 1.2e6, [html.length, bin.length]);
  const O = neuesOrte(); const info = await O.laden(bin);
  ok('Liste geladen: > 100 000 Orte, Quelle GeoNames CC BY 4.0', info.n > 100000 && /GeoNames/.test(info.quelle) && /CC BY 4\.0/.test(info.quelle), info);
  // beliebige Punkte (Stadtmitten großer Städte, Nordsee) – erwartete Namen aus der Liste selbst
  const P = { A: [53.5503, 9.9930], A2: [53.5512, 9.9945], B: [50.9375, 6.9603], C: [52.5200, 13.4050], D: [48.1372, 11.5755] };
  const N = {}; for (const [k, [la, lo]] of Object.entries(P)) N[k] = O.naechster(la, lo, { maxKm: 30, fernKm: 8 });
  ok('Punkte in Großstädten finden einen Ort (nah, nicht „fern“)', Object.values(N).every((x) => x && x.name && x.km < 3 && !x.fern), N);
  ok('verschiedene Städte → verschiedene Namen, Nachbarpunkt → gleicher Name', N.A.name !== N.B.name && N.B.name !== N.C.name && N.A2.name === N.A.name, N);
  ok('offenes Meer → kein Ort (null)', O.naechster(54.5, 6.0, { maxKm: 30, fernKm: 8 }) === null);
  // ein Punkt mit nächstem Ort 8–30 km entfernt (Nordsee vor der Küste) → „fern“
  let F = null;
  for (let la = 53.9; la <= 54.6 && !F; la += 0.02) for (let lo = 7.0; lo <= 8.6 && !F; lo += 0.02) { const x = O.naechster(la, lo, { maxKm: 30, fernKm: 8 }); if (x && x.fern && x.km > 9 && x.km < 25) F = { p: [+la.toFixed(3), +lo.toFixed(3)], x }; }
  ok('Punkt weit vom nächsten Ort → „fern“ mit Entfernung', !!F, F);
  ok('ungültige Position → null', [[NaN, 1], [91, 10], [10, 181], ['x', 10]].every(([a, b]) => O.naechster(a, b) === null));
  const O2 = neuesOrte(); let kaputt = '';
  const fremd = Buffer.from(bin); fremd[20] ^= 0xff; // gzip beschädigt
  try { await O2.laden(new Uint8Array(fremd)); } catch (e) { kaputt = e.message; }
  ok('beschädigte Datei → verständlicher Fehler, Liste gilt als nicht geladen', /beschädigt/.test(kaputt) && !O2.bereit(), kaputt);
  const t0 = Date.now(); for (let i = 0; i < 2000; i++) O.naechster(47.3 + (i % 50) * 0.1, 6 + (i % 80) * 0.11); const dt = (Date.now() - t0) / 2000;
  ok('Suche schnell (< 1 ms im Mittel in Node)', dt < 1, dt);

  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
    WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', KALENDER_ICS_URL: '', RENAULT_EMAIL: '', RENAULT_PASSWORD: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => { out += d; process.stderr.write('[server] ' + d); });
  for (let i = 0; i < 100 && !/läuft auf/.test(out); i++) await warte(100);
  let browser = null;
  const ende = async () => { if (browser) await browser.close().catch(() => {}); if (srv.exitCode === null && srv.signalCode === null) { srv.kill('SIGTERM'); await new Promise((f) => srv.on('exit', f)); } fs.rmSync(TMP, { recursive: true, force: true }); };
  try {
    console.log('2. Server');
    const lr = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(lr.headers.get('set-cookie')).split(';')[0];
    const serverZelle = async (docId, ref) => { const j = await (await fetch(URL0 + '/api/sync', { headers: { Cookie: cookie } })).json(); const d = j.docs.find((x) => x.id === docId); return d && d.data && d.data.ov && d.data.ov[ref] ? d.data.ov[ref].v : undefined; };
    const ueber = (a, b) => Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t)) * (Math.min(a.r, b.r) > Math.max(a.l, b.l) ? 1 : 0);
    const rechteck = (pg, sel) => pg.evaluate((q) => { const b = document.querySelector(q).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; }, sel);
    const MOBIL = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin' };
    const od = await fetch(URL0 + adr);
    ok('Ortsliste ohne Anmeldung abrufbar, lange zwischenspeicherbar (Name mit Prüfsumme)', od.status === 200 && /immutable/.test(od.headers.get('cache-control') || '') && Buffer.from(await od.arrayBuffer()).equals(bin), [od.status, od.headers.get('cache-control')]);
    const alt = await (await fetch(URL0 + '/api/ort', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{"lat":1,"lon":2}' })).json();
    ok('alte App-Fassung (POST /api/ort) bekommt Hinweis „neu laden“ statt Fehler', alt.ok === false && /neu laden/.test(alt.msg || ''), alt);

    console.log('3. App (Handy, Design „Leiste oben“)');
    browser = await chromium.launch();
    const ctx = await browser.newContext(Object.assign({ geolocation: { latitude: P.A[0], longitude: P.A[1] }, permissions: ['geolocation'] }, MOBIL));
    const p = await ctx.newPage(); const errs = [], anfragen = [];
    p.on('pageerror', (e) => errs.push(e.message));
    ctx.on('request', (rq) => anfragen.push(rq.url() + ' ' + (rq.postData() || '')));
    await p.goto(URL0 + '/'); await p.fill('#pw', PW); await Promise.all([p.waitForNavigation(), p.click('button[type=submit]')]);
    await p.waitForSelector('#app', { timeout: 20000 });
    // heutiges Abrechnungsjahr (21.12. gehört zum Folgejahr) und 2026/2027 für die Jahreswechsel-Prüfung anlegen
    const heute = await p.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
    const jT = +heute.slice(0, 4) + (heute.slice(5, 7) === '12' && +heute.slice(8, 10) >= 21 ? 1 : 0);
    const jahre = [...new Set([2026, 2027, jT])];
    await p.evaluate(async (js) => { const db = await window.claude.use('db'); const c = db.collection('data/users/owner'); for (const y of js) await c.doc(`y${y}-i`).set({ v: 1, info: { B15: { v: y } }, signature: null }); await c.doc('y2027-m01').set({ v: 1, ov: { C9: { v: 'Kundentermin' }, C11: { f: '"fest"' } } }); }, jahre);
    await p.reload(); await p.waitForSelector('#app');
    await bis(() => p.evaluate((js) => js.every((y) => !!RKApp.state.years[y]), jahre));
    // Service Worker übernimmt, Ortsliste wird im Hintergrund vorgeladen und dauerhaft gespeichert (bt-daten)
    const imSpeicher = () => p.evaluate(async (a) => { const c = await caches.open('bt-daten'); return !!(await c.match(a)); }, adr);
    let vorgeladen = await bis(imSpeicher, 25000);
    if (!vorgeladen) { await p.reload(); await p.waitForSelector('#app'); vorgeladen = await bis(imSpeicher, 25000); }
    ok('Ortsliste nach dem Start im Hintergrund vorgeladen (Service-Worker-Speicher bt-daten)', !!vorgeladen);
    ok('PDF-Leser ebenfalls vorgeladen (bt-daten)', await bis(() => p.evaluate(async () => { const a = document.getElementById('rkPdfQ').textContent.trim(); const c = await caches.open('bt-daten'); return !!(await c.match(a)); }), 20000));
    ok('Liste beim Start noch nicht aufbereitet (spart Zeit und Speicher)', await p.evaluate(() => !window.RKOrte.bereit()));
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
    const A = N.A.name, B = N.B.name, AB = A + ' - ' + B;
    // 1. Check-in
    await p.click('#fabOrt');
    let toast = await bis(async () => { const t = await p.textContent('#toast'); return /eingetragen|nicht|kein/i.test(t) ? t : ''; });
    ok(`Toast „📍 ${A} eingetragen (…)“`, new RegExp('📍 ' + rx(A) + ' eingetragen \\(\\w\\w \\d\\d\\.\\d\\d\\.\\d{4}\\)').test(toast), toast);
    ok('Quellenangabe „Orte: © GeoNames (CC BY 4.0)“ im Toast und am Knopf', /Orte: © GeoNames \(CC BY 4\.0\)/.test(toast) && /GeoNames/.test(await p.getAttribute('#fabOrt', 'title')) && !/OpenStreetMap/.test(toast), toast);
    ok('Ort im heutigen Tag', (await cWert()) === A, await cWert());
    ok('Karte von heute zeigt den Ort', await p.evaluate(([t, a]) => { const el = document.querySelector(`#tabbody .today .in[data-ref="C${t.row}"]`); return !!el && el.value === a; }, [tag, A]));
    ok('Ortsliste beim ersten Check-in aufbereitet', await p.evaluate(() => window.RKOrte.bereit()));
    // 2. Check-in, anderer Ort
    await p.waitForFunction(() => !document.querySelector('#fabOrt').dataset.busy);
    await p.evaluate(() => document.querySelector('#toast').classList.add('hidden'));
    await ctx.setGeolocation({ latitude: P.B[0], longitude: P.B[1] });
    await p.click('#fabOrt');
    toast = await bis(async () => { const t = await p.textContent('#toast'); return t.includes(B) ? t : ''; });
    ok(`zweiter Ort angehängt: „${AB}“`, (await cWert()) === AB && /eingetragen/.test(toast), [await cWert(), toast]);
    // 3. gleicher Ort → nicht doppelt
    await p.waitForFunction(() => !document.querySelector('#fabOrt').dataset.busy);
    await p.click('#fabOrt');
    toast = await bis(async () => { const t = await p.textContent('#toast'); return /schon/.test(t) ? t : ''; });
    ok('gleicher Ort → nicht doppelt, Hinweis', (await cWert()) === AB && new RegExp(rx(B) + ' steht schon als letzter Ort').test(toast), [await cWert(), toast]);
    // doppelter Klick: zweiter Aufruf während des ersten tut nichts
    await p.waitForFunction(() => !document.querySelector('#fabOrt').dataset.busy);
    const dk = await p.evaluate(async () => { const a = RKApp.checkin(); const busy = !!document.querySelector('#fabOrt').dataset.busy; const b = await RKApp.checkin(); return [await a, b, busy]; });
    ok('doppelter Klick tut nichts, Knopf zeigt Ladeanzeige', dk[1] === 'laeuft' && dk[2] === true && dk[0] === 'doppelt', dk);
    // Gespeichert auf dem Server
    await p.evaluate(() => window.BT_SHIM.syncNow());
    const mm = String(['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'].indexOf(tag.sheet) + 1).padStart(2, '0');
    const amServer = await bis(async () => (await serverZelle(`y${tag.y}-m${mm}`, 'C' + tag.row)) === AB);
    ok('auf dem Server gespeichert', !!amServer);
    const koord = anfragen.filter((x) => /\/api\//.test(x) && /53\.55|9\.99|50\.93|6\.96/.test(x.replace(/"(y\d{4}-[^"]*)"/g, '')));
    ok('Standort verlässt das Gerät nicht (keine Koordinaten in Anfragen, kein /api/ort)', koord.length === 0 && !anfragen.some((x) => /\/api\/ort|nominatim/.test(x)), koord.slice(0, 3));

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
    ok('Feld in Bearbeitung → nichts geändert', fk && !fk.ok && /bearbeitet/.test(fk.msg) && (await cWert()) === AB, fk);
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

    console.log('4b. Jahr fehlt, Tageswechsel während der Standortabfrage');
    const r20 = await p.evaluate(() => RKApp.findDay('2026-12-20').row);
    await bis(async () => { await p.evaluate(() => window.BT_SHIM.syncNow()); return (await serverZelle('y2026-m12', 'C' + r20)) === 'Musterdorf'; });
    const ctxU = await browser.newContext(Object.assign({ geolocation: { latitude: P.B[0], longitude: P.B[1] }, permissions: ['geolocation'] }, MOBIL));
    await ctxU.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    // Standortabfrage zählen und auf Wunsch anhalten (window.__geoHalt)
    await ctxU.addInitScript(() => { const o = Geolocation.prototype.getCurrentPosition; Geolocation.prototype.getCurrentPosition = function (ja, nein, opt) { window.__geoN = (window.__geoN || 0) + 1; const go = () => o.call(this, ja, nein, opt); if (window.__geoHalt) window.__geoHalt.then(go); else go(); }; });
    const pU = await ctxU.newPage(); pU.on('pageerror', (x) => errs.push(x.message));
    await pU.clock.setFixedTime(new Date('2030-03-03T10:00:00+01:00'));
    await pU.goto(URL0 + '/'); await pU.waitForSelector('#app', { timeout: 20000 });
    const t20 = await bis(() => pU.evaluate(async () => { await window.BT_SHIM.syncNow(); if (!RKApp.state.years['2026'] || !RKApp.state.years['2027']) return null; const t = RKApp.findDay('2026-12-20'); const v = ((RKApp.state.years[t.y].months[t.sheet] || {})['C' + t.row] || {}).v; return v === 'Musterdorf' ? { y: t.y, sheet: t.sheet, row: t.row } : null; }));
    await pU.evaluate(() => { RKApp.checkinMaxAlter = 0; });
    const rj = await pU.evaluate(() => RKApp.checkin());
    const tj = await pU.textContent('#toast');
    ok('Jahr fehlt → sofort Hinweis, ohne Standort', rj === 'jahr' && /📍 .*kein Abrechnungsjahr 2030/.test(tj) && !(await pU.evaluate(() => window.__geoN)), [rj, tj]);
    const c21 = (pg) => pg.evaluate(() => ((RKApp.state.years['2027'].months.Januar || {}).C5 || {}).v);
    const c21vor = await c21(pU);
    await pU.clock.setFixedTime(new Date('2026-12-20T23:59:50+01:00'));
    await pU.evaluate(() => { window.__geoHalt = new Promise((f) => { window.__geoFrei = f; }); });
    const lauf = pU.evaluate(() => RKApp.checkin());
    await warte(800);
    await pU.clock.setFixedTime(new Date('2026-12-21T00:00:04+01:00'));
    await pU.evaluate(() => window.__geoFrei());
    const rm = await lauf;
    const c20 = await pU.evaluate((t) => ((RKApp.state.years[t.y].months[t.sheet] || {})['C' + t.row] || {}).v, t20);
    ok('Tageswechsel während der Abfrage → Tag des Klicks (20.12.), 21.12. unverändert', rm === 'ok' && t20.y === '2026' && c20 === 'Musterdorf - ' + B && (await c21(pU)) === c21vor, [rm, c20, c21vor, await c21(pU), await pU.textContent('#toast')]);
    await ctxU.close();

    console.log('5. Ohne Netz');
    await p.evaluate(() => document.querySelector('#toast').classList.add('hidden'));
    await ctx.setOffline(true);
    await p.evaluate(() => window.dispatchEvent(new Event('offline')));
    await ctx.setGeolocation({ latitude: P.C[0], longitude: P.C[1] });
    const tOff = Date.now();
    await p.click('#fabOrt');
    toast = await bis(async () => { const t = await p.textContent('#toast'); return /eingetragen|nicht|kein/i.test(t) ? t : ''; });
    const msOff = Date.now() - tOff;
    ok(`ohne Netz: „${N.C.name}“ eingetragen, ohne Warten (${msOff} ms)`, (await cWert()) === AB + ' - ' + N.C.name && toast.includes(N.C.name + ' eingetragen') && msOff < 4000, [await cWert(), toast, msOff]);
    if (BILDER) { await p.waitForTimeout(250); await p.screenshot({ path: path.join(BILDER, 'checkin-offline.png') }); }
    ok('… Check-in auf dem Gerät vorgemerkt (nicht mit altem Zellwert in der Warteschlange)', await p.evaluate((r) => RKApp.ckOffenListe().length > 0 && !window.BT_SHIM.state.queue.some((o) => o.data && o.data.ov && o.data.ov[r]), 'C' + tag.row));
    // Neu laden ohne Netz: App startet aus dem Speicher, Check-in geht weiter (Liste aus bt-daten)
    await p.reload(); await p.waitForSelector('#fabOrt', { state: 'visible', timeout: 15000 });
    await p.evaluate(() => { RKApp.checkinMaxAlter = 0; });
    ok('ohne Netz neu gestartet: Ortsliste noch nicht aufbereitet', await p.evaluate(() => !window.RKOrte.bereit()));
    await ctx.setGeolocation({ latitude: P.D[0], longitude: P.D[1] });
    const rOff2 = await p.evaluate(() => RKApp.checkin());
    ok(`ohne Netz nach Neustart: „${N.D.name}“ eingetragen (Liste aus dem Gerätespeicher)`, rOff2 === 'ok' && (await cWert()) === AB + ' - ' + N.C.name + ' - ' + N.D.name, [rOff2, await cWert(), await p.textContent('#toast')]);
    // weit weg vom nächsten Ort → Rückfrage; Abbrechen = nichts eingetragen
    await ctx.setGeolocation({ latitude: F.p[0], longitude: F.p[1] });
    const fl = p.evaluate(() => RKApp.checkin());
    await p.waitForSelector('#dlg:not(.hidden) [data-y]', { timeout: 10000 });
    const frage = await p.textContent('#dlg');
    ok(`weit weg → Rückfrage mit nächstem Ort „${F.x.name}“ und Entfernung`, frage.includes(F.x.name) && /km entfernt/.test(frage) && /Trotzdem eintragen/.test(frage), frage);
    await p.click('#dlg [data-n]');
    ok('… Abbrechen → nichts eingetragen', (await fl) === 'fern' && (await cWert()) === AB + ' - ' + N.C.name + ' - ' + N.D.name, await cWert());
    await ctx.setGeolocation({ latitude: 54.5, longitude: 6.0 });
    const rMeer = await p.evaluate(() => RKApp.checkin());
    ok('offenes Meer → Hinweis „kein Ort“, nichts eingetragen', rMeer === 'ort' && /kein Ort der Ortsliste/.test(await p.textContent('#toast')), [rMeer, await p.textContent('#toast')]);
    await ctx.setOffline(false);
    await p.evaluate(() => { window.dispatchEvent(new Event('online')); return window.BT_SHIM.syncNow(); });
    const nachOff = await bis(async () => { await p.evaluate(() => window.BT_SHIM.syncNow()); return (await serverZelle(`y${tag.y}-m${mm}`, 'C' + tag.row)) === AB + ' - ' + N.C.name + ' - ' + N.D.name; }, 15000);
    ok('Netz zurück → ohne Netz eingetragene Orte auf dem Server', !!nachOff, await serverZelle(`y${tag.y}-m${mm}`, 'C' + tag.row));
    // Ortsliste noch nie geladen (erster Start ohne Netz): verständlicher Hinweis, kein Standort nötig
    const ctxL = await browser.newContext(Object.assign({ geolocation: { latitude: P.B[0], longitude: P.B[1] }, permissions: ['geolocation'], serviceWorkers: 'block' }, MOBIL));
    await ctxL.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    await ctxL.route('**/orte-*.bin', (r) => r.abort());
    const pL = await ctxL.newPage(); pL.on('pageerror', (x) => errs.push(x.message));
    await pL.goto(URL0 + '/'); await pL.waitForSelector('#fabOrt', { state: 'visible', timeout: 20000 });
    await bis(() => pL.evaluate((t) => !!RKApp.state.years[t.y], tag));
    await ctxL.setOffline(true); await pL.evaluate(() => { window.dispatchEvent(new Event('offline')); RKApp.checkinMaxAlter = 0; });
    const rL = await pL.evaluate(() => RKApp.checkin());
    const tL = await pL.textContent('#toast');
    ok('Ortsliste fehlt im Gerät (ohne Netz) → Hinweis „einmal mit Internet öffnen“', rL === 'liste' && /noch nicht gespeichert/.test(tL) && /mit Internet/.test(tL), [rL, tL]);
    await ctxL.close();

    console.log('6. Standort verweigert, Desktop, Fehler');
    const ctx2 = await browser.newContext(MOBIL);
    await ctx2.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const p2 = await ctx2.newPage(); p2.on('pageerror', (x) => errs.push(x.message));
    await p2.goto(URL0 + '/'); await p2.waitForSelector('#fabOrt', { state: 'visible', timeout: 20000 });
    const ende3 = AB + ' - ' + N.C.name + ' - ' + N.D.name;
    await bis(() => p2.evaluate(([t, v]) => { const o = RKApp.state.years[t.y] && RKApp.state.years[t.y].months[t.sheet]; return o && o['C' + t.row] && o['C' + t.row].v === v; }, [tag, ende3]));
    await p2.click('#fabOrt');
    toast = await bis(async () => { const t = await p2.textContent('#toast'); return /Standort/.test(t) ? t : ''; });
    ok('Standort verweigert → Hinweis (mit iPhone-Weg), nichts geändert', /Standort nicht erlaubt/.test(toast) && /iPhone/.test(toast) && (await p2.evaluate((t) => RKApp.state.years[t.y].months[t.sheet]['C' + t.row].v, tag)) === ende3, toast);
    ok('Fehler-Toast rot', await p2.evaluate(() => document.querySelector('#toast').classList.contains('err')));
    const tr2 = await rechteck(p2, '#toast');
    ok('langer Hinweis verdeckt die runden Knöpfe nicht (Design a)', ueber(tr2, await rechteck(p2, '#fabOrt')) === 0 && ueber(tr2, await rechteck(p2, '#fabScan')) === 0, [tr2, await rechteck(p2, '#fabOrt')]);
    await p2.evaluate(() => { RKApp.state.ui.view = 'info'; RKApp.render(); });
    const karte = await bis(async () => { const t = await p2.textContent('#orteKarte').catch(() => ''); return /✓|✗/.test(t) ? t : ''; }, 15000);
    ok('Stammdaten: Karte „Check-in ohne Netz“ mit Stand der Ortsliste und Namensnennung GeoNames (CC BY 4.0)', /Ortsliste/.test(karte) && /GeoNames/.test(karte) && /CC BY 4\.0/.test(karte) && /✓/.test(karte), karte);
    await p2.click('#orteLaden');
    ok('… „Ortsliste prüfen“ lädt sie und zeigt die Anzahl der Orte', !!(await bis(async () => /Geladen: [\d.]+ Orte/.test(await p2.textContent('#orteStand')), 15000)), await p2.textContent('#orteStand'));
    await ctx2.close();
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
    console.log('6b. Ortsliste im Gerätespeicher beschädigt (Fund der Prüfung v2.55)');
    {
      const ctxK = await browser.newContext(Object.assign({ geolocation: { latitude: P.D[0], longitude: P.D[1] }, permissions: ['geolocation'] }, MOBIL));
      await ctxK.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
      const pK = await ctxK.newPage(); pK.on('pageerror', (x) => errs.push(x.message));
      await pK.goto(URL0 + '/'); await pK.waitForSelector('#fabOrt', { state: 'visible', timeout: 20000 });
      await bis(() => pK.evaluate(async () => { const a = document.getElementById('rkOrteQ').textContent.trim(); const c = await caches.open('bt-daten'); return !!navigator.serviceWorker.controller && !!(await c.match(a)); }), 30000);
      await pK.evaluate(async () => { // gespeicherte Kopie um ein Byte verfälschen
        const a = document.getElementById('rkOrteQ').textContent.trim(), c = await caches.open('bt-daten');
        const b = new Uint8Array(await (await c.match(a)).arrayBuffer()); b[20] ^= 0xff;
        await c.put(a, new Response(b, { headers: { 'Content-Type': 'application/octet-stream' } }));
      });
      await pK.reload(); await pK.waitForSelector('#fabOrt', { state: 'visible', timeout: 15000 });
      await pK.evaluate(() => { const g = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation); navigator.geolocation.getCurrentPosition = (ja, nein, o) => setTimeout(() => g(ja, nein, o), 1000); RKApp.checkinMaxAlter = 0; });
      const rK = await pK.evaluate(() => RKApp.checkin()), tK = await pK.textContent('#toast');
      const weg = await pK.evaluate(async () => !(await (await caches.open('bt-daten')).match(document.getElementById('rkOrteQ').textContent.trim())));
      ok('beschädigte Ortsliste → Hinweis „beschädigt“ (nicht „Ortungsdienste“), Kopie aus dem Gerätespeicher entfernt', rK === 'liste' && /beschädigt/.test(tK) && !/Ortungsdienste/.test(tK) && weg, [rK, tK, weg]);
      const rK2 = await pK.evaluate(() => RKApp.checkin());
      ok('… nächster Versuch lädt die Liste neu (letzter Ort → „steht schon“, Zelle unverändert)', rK2 === 'doppelt', [rK2, await pK.textContent('#toast')]);
      await ctxK.close();
    }

    console.log('7. Zwei Geräte: PC tippt, Handy checkt mit altem Stand ein');
    const docId = `y${tag.y}-m${mm}`, refC = 'C' + tag.row;
    const ctxA = await browser.newContext({ viewport: { width: 1300, height: 860 }, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    await ctxA.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const pA = await ctxA.newPage(); pA.on('pageerror', (x) => errs.push(x.message));
    await pA.goto(URL0 + '/'); await pA.waitForSelector('#app', { timeout: 20000 });
    const ctxB = await browser.newContext(Object.assign({ geolocation: { latitude: P.B[0], longitude: P.B[1] }, permissions: ['geolocation'] }, MOBIL));
    await ctxB.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const pB = await ctxB.newPage(); pB.on('pageerror', (x) => errs.push(x.message));
    await pB.goto(URL0 + '/'); await pB.waitForSelector('#fabOrt', { state: 'visible', timeout: 20000 });
    await pB.evaluate(() => { RKApp.checkinMaxAlter = 0; return window.BT_SHIM.syncNow(); });
    const bWert = () => pB.evaluate((t) => ((RKApp.state.years[t.y].months[t.sheet] || {})['C' + t.row] || {}).v, tag);
    await bis(async () => (await bWert()) === ende3);
    const selC = `#tabbody .in[data-ref="${refC}"]`;
    await pA.waitForSelector(selC, { timeout: 10000 });
    await pA.fill(selC, 'Kundentermin Test'); await pA.press(selC, 'Tab');
    await pA.evaluate(() => window.BT_SHIM.syncNow());
    await bis(async () => (await serverZelle(docId, refC)) === 'Kundentermin Test', 8000);
    const bAlt = await bWert();
    await pB.click('#fabOrt');
    const tB = await bis(async () => { const t = await pB.textContent('#toast'); return /📍/.test(t) ? t : ''; });
    const soll = 'Kundentermin Test - ' + B;
    const endS = await bis(async () => { const v = await serverZelle(docId, refC); return v === soll ? v : ''; }, 10000);
    ok('Check-in gleicht vorher ab: Eingabe des anderen Geräts bleibt vorn', bAlt === ende3 && endS === soll && tB.includes(B + ' eingetragen'), [bAlt, await serverZelle(docId, refC), tB]);
    await ctxA.close(); await ctxB.close();

    console.log('7b. Handy ohne Netz checkt ein, PC tippt online in dieselbe Zelle (Fund der Prüfung v2.55)');
    const ctxA2 = await browser.newContext({ viewport: { width: 1300, height: 860 }, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    await ctxA2.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const pA2 = await ctxA2.newPage(); pA2.on('pageerror', (x) => errs.push(x.message));
    await pA2.goto(URL0 + '/'); await pA2.waitForSelector('#app', { timeout: 20000 });
    const ctxH = await browser.newContext(Object.assign({ geolocation: { latitude: P.C[0], longitude: P.C[1] }, permissions: ['geolocation'] }, MOBIL));
    await ctxH.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const pH = await ctxH.newPage(); pH.on('pageerror', (x) => errs.push(x.message));
    await pH.goto(URL0 + '/'); await pH.waitForSelector('#fabOrt', { state: 'visible', timeout: 20000 });
    await bis(() => pH.evaluate(async () => { const a = document.getElementById('rkOrteQ').textContent.trim(); const c = await caches.open('bt-daten'); return !!navigator.serviceWorker.controller && !!(await c.match(a)); }), 30000);
    const hWert = () => pH.evaluate((t) => ((RKApp.state.years[t.y].months[t.sheet] || {})['C' + t.row] || {}).v, tag);
    const aWert = () => pA2.evaluate((t) => ((RKApp.state.years[t.y].months[t.sheet] || {})['C' + t.row] || {}).v, tag);
    await bis(async () => (await hWert()) === soll);
    await ctxH.setOffline(true); await pH.evaluate(() => { window.dispatchEvent(new Event('offline')); RKApp.checkinMaxAlter = 0; });
    const h1 = await pH.evaluate(() => RKApp.checkin());
    await ctxH.setGeolocation({ latitude: P.D[0], longitude: P.D[1] });
    const h2 = await pH.evaluate(() => RKApp.checkin());
    const hOff = soll + ' - ' + N.C.name + ' - ' + N.D.name;
    ok('ohne Netz: zwei Check-ins am Handy sichtbar, vorgemerkt, nicht in der Warteschlange', h1 === 'ok' && h2 === 'ok' && (await hWert()) === hOff
      && await pH.evaluate((r) => RKApp.ckOffenListe().length === 2 && !window.BT_SHIM.state.queue.some((o) => o.data && o.data.ov && o.data.ov[r]), refC), [h1, h2, await hWert(), await pH.evaluate(() => RKApp.ckOffenListe())]);
    await pA2.evaluate((t) => { RKApp.state.current = t.y; RKApp.state.ui.month = t.sheet; RKApp.state.ui.tab = 'reise'; RKApp.state.ui.view = 'month'; RKApp.rebuild(); RKApp.render(); }, tag);
    await pA2.waitForSelector(selC, { timeout: 10000 });
    await pA2.fill(selC, 'Kundentermin Offline'); await pA2.press(selC, 'Tab');
    await pA2.evaluate(() => window.BT_SHIM.syncNow());
    await bis(async () => (await serverZelle(docId, refC)) === 'Kundentermin Offline', 8000);
    await pH.reload(); await pH.waitForSelector('#fabOrt', { state: 'visible', timeout: 15000 });
    ok('… Neustart ohne Netz: Check-ins weiter sichtbar', (await bis(async () => (await hWert()) === hOff, 8000)) && (await hWert()) === hOff, await hWert());
    await ctxH.setOffline(false);
    await pH.evaluate(() => { window.dispatchEvent(new Event('online')); return window.BT_SHIM.syncNow(); });
    const sollH = 'Kundentermin Offline - ' + N.C.name + ' - ' + N.D.name;
    const sH = await bis(async () => { await pH.evaluate(() => window.BT_SHIM.syncNow()); const v = await serverZelle(docId, refC); return v === sollH ? v : ''; }, 20000);
    await bis(async () => { await pA2.evaluate(() => window.BT_SHIM.syncNow()); return (await aWert()) === sollH; }, 8000);
    ok('Netz zurück: Eingabe des PCs bleibt vorn, Orte angehängt (Server, PC, Handy)', sH === sollH && (await aWert()) === sollH && (await hWert()) === sollH && (await pH.evaluate(() => RKApp.ckOffenListe().length)) === 0,
      [await serverZelle(docId, refC), await aWert(), await hWert()]);
    // von Hand geändert nach einem Check-in ohne Netz: die eigene Eingabe gilt (wie jede Eingabe), die Vormerkung entfällt
    await ctxH.setOffline(true); await pH.evaluate(() => { window.dispatchEvent(new Event('offline')); RKApp.checkinMaxAlter = 0; });
    await ctxH.setGeolocation({ latitude: P.C[0], longitude: P.C[1] });
    const h3 = await pH.evaluate(() => RKApp.checkin());
    await pH.evaluate((t) => { RKApp.state.years[t.y].months[t.sheet]['C' + t.row] = { v: 'Von Hand geändert' }; RKApp.rebuild(); RKApp.speichern(); }, tag);
    await ctxH.setOffline(false);
    await pH.evaluate(() => { window.dispatchEvent(new Event('online')); return window.BT_SHIM.syncNow(); });
    const sV = await bis(async () => { await pH.evaluate(() => window.BT_SHIM.syncNow()); const v = await serverZelle(docId, refC); return v === 'Von Hand geändert' ? v : ''; }, 20000);
    await bis(async () => (await pH.evaluate(() => RKApp.ckOffenListe().length)) === 0, 8000);
    ok('… danach von Hand geändert → diese Eingabe gilt, Vormerkung entfällt', h3 === 'ok' && sV === 'Von Hand geändert' && (await hWert()) === 'Von Hand geändert' && (await pH.evaluate(() => RKApp.ckOffenListe().length)) === 0,
      [h3, await serverZelle(docId, refC), await hWert(), await pH.evaluate(() => RKApp.ckOffenListe())]);
    await ctxA2.close(); await ctxH.close();
    ok('keine Fehler in der Seite', errs.length === 0, errs);
    ok('Server-Protokoll ohne Koordinaten und Ortsnamen', !new RegExp('53\\.55|50\\.93|' + [A, B, N.C.name, N.D.name].map(rx).join('|')).test(out), out.slice(-600));
  } catch (x) { fehler++; console.log('  ✗ Ausnahme: ' + (x && x.stack || x)); }
  await ende();
  console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen` : '\nAlle Check-in-Prüfungen bestanden');
  process.exit(fehler ? 1 : 0);
})();
