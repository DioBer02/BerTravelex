'use strict';
// Gesamttest: node test/run.js   (braucht Playwright mit Chromium)
// Startet einen nachgebauten Renault-Server und leoBerTravelex mit lokalem Speicher, dann zwei „Geräte“ im Browser.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');
const mock = require('./renault-mock');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'lauf-' + process.pid);
const PORT = 3960, RPORT = 3961, KPORT = 3962, URL0 = 'http://127.0.0.1:' + PORT;
const PW = 'test-passwort';
let fehler = 0;
const o2 = (o, r) => (o && o[r] ? o[r].v : undefined);
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
async function bis(fn, ms = 15000, step = 200) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await warte(step); } }

let srv = null;
function serverStart(extra = {}) {
  return new Promise((resolve, reject) => {
    srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
      RENAULT_EMAIL: 'a@b.de', RENAULT_PASSWORD: 'rn-pw', RENAULT_GIGYA_URL: 'http://127.0.0.1:' + RPORT, RENAULT_KAMEREON_URL: 'http://127.0.0.1:' + RPORT, RENAULT_TAKT_MS: '400',
      WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', KALENDER_ICS_URL: 'http://127.0.0.1:' + KPORT + '/familie.ics' }, extra), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    srv.stdout.on('data', (d) => { out += d; if (/läuft auf/.test(out)) resolve(); });
    srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
    srv.on('exit', (c) => { if (!/läuft auf/.test(out)) reject(new Error('Server beendet: ' + c + ' ' + out)); });
  });
}
async function serverStop() { if (!srv) return; const s = srv; srv = null; s.kill('SIGTERM'); await new Promise((r) => s.on('exit', r)); }
const dbDatei = (n) => { try { return JSON.parse(fs.readFileSync(path.join(TMP, 'daten', 'db', n + '.json'), 'utf8')).docs; } catch (_) { return null; } };

async function geraet(browser, name) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, serviceWorkers: 'allow' });
  const p = await ctx.newPage(); p.errs = [];
  p.on('pageerror', (e) => p.errs.push(name + ': ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_INTERNET_DISCONNECTED|net::/.test(m.text())) p.errs.push(name + ' console: ' + m.text()); });
  return { ctx, p };
}
async function anmelden(p) {
  await p.goto(URL0 + '/');
  if (!(await p.$('#pw'))) { await p.waitForSelector('#app', { timeout: 20000 }); return; } // noch angemeldet
  await p.fill('#pw', PW); await Promise.all([p.waitForNavigation(), p.click('button[type=submit]')]);
  await p.waitForSelector('#app', { timeout: 20000 });
}
const zelle = (p, sheet, ref) => p.evaluate(([s, r]) => { const y = RKApp.state.years[RKApp.state.current]; return ((y && y.months[s]) || {})[r]; }, [sheet, ref]);
async function tippe(p, ref, text) { await p.click(`.in[data-ref="${ref}"]`); await p.keyboard.press('Control+A'); await p.keyboard.type(text); await p.keyboard.press('Tab'); }

(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  const R = await mock.start(RPORT);
  // nachgebauter Google-Kalender „Familie“ (geheime iCal-Adresse)
  const KAL = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n' + [['k1', '20261219', 'Bereitschaft'], ['k2', '20261218', 'Bereitschaft'], ['k3', '20261212', 'Weihnachtsmarkt']].map(([u, d, t]) => `BEGIN:VEVENT\r\nUID:${u}\r\nDTSTART;VALUE=DATE:${d}\r\nDTEND;VALUE=DATE:${+d + 1}\r\nSUMMARY:${t}\r\nEND:VEVENT\r\n`).join('') + 'END:VCALENDAR\r\n';
  const kalSrv = http.createServer((q, s) => { if (q.url === '/familie.ics') { s.writeHead(200, { 'Content-Type': 'text/calendar' }); s.end(KAL); } else { s.writeHead(404); s.end(); } }).listen(KPORT);
  // ---------- 1. Server, Anmeldung ----------
  console.log('1. Anmeldung und Start');
  await serverStart({ BT_JETZT: '2026-12-15T12:00:00Z' });
  let r = await fetch(URL0 + '/healthz'); ok('healthz', r.ok, await r.json());
  r = await fetch(URL0 + '/api/me'); ok('API ohne Anmeldung gesperrt', r.status === 401);
  r = await fetch(URL0 + '/', { redirect: 'manual' }); ok('Startseite → Anmeldung', r.status === 303 && /login/.test(r.headers.get('location')));
  r = await fetch(URL0 + '/login', { method: 'POST', body: 'password=falsch', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
  ok('falsches Passwort abgelehnt', /err=1/.test(r.headers.get('location') || ''));
  r = await fetch(URL0 + '/api/ops', { method: 'POST' }); ok('Schreiben ohne Anmeldung gesperrt', r.status === 401);

  const browser = await chromium.launch();
  const A = await geraet(browser, 'A'), B = await geraet(browser, 'B');
  await anmelden(A.p);
  ok('App geladen (Logo mit Version)', /v\d+\.\d+/.test(await A.p.textContent('.brand .ver')));
  // Jahr 2026 anlegen wie in der App (über die Brücke)
  await A.p.evaluate(async () => { const db = await window.claude.use('db'); await db.collection('data/users/owner').doc('y2026-i').set({ v: 1, info: { B15: { v: 2026 } }, signature: null }); });
  await A.p.reload(); await A.p.waitForSelector('#app');
  await bis(() => A.p.evaluate(() => RKApp.state.current === '2026'));
  ok('Jahr 2026 da', await A.p.evaluate(() => RKApp.state.current === '2026'));
  await A.p.evaluate(() => { RKApp.state.ui.month = 'Dezember'; }); await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  await A.p.waitForSelector('.in[data-ref="C13"]');

  // ---------- 2. Speichern und zweites Gerät ----------
  console.log('2. Speichern und Abgleich');
  await tippe(A.p, 'C13', 'München - Augsburg');
  const gespeichert = await bis(() => { const d = dbDatei('y2026'); return d && d['y2026-m12'] && d['y2026-m12'].ov && d['y2026-m12'].ov.C13; }, 10000);
  ok('auf dem Server gespeichert (db/y2026.json)', gespeichert && gespeichert.v === 'München - Augsburg', gespeichert);
  await anmelden(B.p); await B.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  const inB = await bis(async () => (await zelle(B.p, 'Dezember', 'C13') || {}).v, 15000);
  ok('Gerät B sieht den Eintrag', inB === 'München - Augsburg', inB);

  // ---------- 3. Offline ----------
  console.log('3. Offline arbeiten');
  ok('Service Worker aktiv', await bis(() => A.p.evaluate(() => !!(navigator.serviceWorker && navigator.serviceWorker.controller)), 10000) || (await A.p.reload(), await A.p.evaluate(() => !!navigator.serviceWorker.controller)));
  await A.ctx.setOffline(true);
  await A.p.reload(); await A.p.waitForSelector('#app', { timeout: 20000 });
  await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  await A.p.waitForSelector('.in[data-ref="C15"]', { timeout: 20000 });
  ok('App startet ohne Netz mit den Daten', (await zelle(A.p, 'Dezember', 'C13') || {}).v === 'München - Augsburg');
  await tippe(A.p, 'C15', 'Offline-Eintrag Kempten');
  if (process.env.DBG) { await warte(1500); console.log('DBG', await A.p.evaluate(() => JSON.stringify({ m: RKApp.state.ui.month, q: BT_SHIM.state.queue, on: BT_SHIM.state.online, saved: document.getElementById('saved').textContent, c15: (RKApp.state.years['2026'].months.Dezember || {}).C15 }))); }
  const pill = await bis(async () => { const t = await A.p.textContent('#btPill').catch(() => ''); return /warten/.test(t) ? t : ''; }, 25000);
  ok('Anzeige „Offline · Änderungen warten“', /warten/.test(pill), pill);
  await A.p.reload(); await A.p.waitForSelector('#app'); await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  await A.p.waitForSelector('.in[data-ref="C15"]');
  ok('Offline-Änderung übersteht Neuladen', (await zelle(A.p, 'Dezember', 'C15') || {}).v === 'Offline-Eintrag Kempten');
  // sofort nach dem Tippen neu laden (wie App wegwischen am iPhone)
  await tippe(A.p, 'C19', 'Sofort weg');
  await A.p.reload(); await A.p.waitForSelector('#app'); await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  await A.p.waitForSelector('.in[data-ref="C19"]');
  const c19 = await bis(async () => ((await zelle(A.p, 'Dezember', 'C19')) || {}).v === 'Sofort weg', 5000);
  ok('Eingabe direkt vor dem Schließen bleibt erhalten', c19, c19 ? undefined : await A.p.evaluate(() => JSON.stringify({ c19: (RKApp.state.years['2026'].months.Dezember || {}).C19, q: BT_SHIM.state.queue.map((o) => [o.n, o.op, o.id, Object.keys((o.data && o.data.ov) || {})]), ls: (localStorage.getItem('bt-warteschlange') || '').slice(0, 400) })));
  // mehrmals hintereinander: tippen und sofort schließen (Änderungen am selben Monat werden zusammengefasst)
  let mehrmals = true;
  for (let i = 0; i < 5; i++) {
    const ref = 'C' + (21 + 2 * i);
    await tippe(A.p, ref, 'Schnell ' + i);
    await A.p.reload(); await A.p.waitForSelector('#app'); await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
    await A.p.waitForSelector(`.in[data-ref="${ref}"]`);
    const da = await bis(async () => ((await zelle(A.p, 'Dezember', ref)) || {}).v === 'Schnell ' + i, 5000);
    if (!da) { mehrmals = false; console.log('    fehlt nach Runde ' + i + ': ' + ref); }
  }
  ok('5× tippen und sofort schließen: nichts verloren', mehrmals);
  // währenddessen Gerät B online
  await tippe(B.p, 'C17', 'Von Gerät B');
  await bis(() => { const d = dbDatei('y2026'); return d && d['y2026-m12'].ov.C17; }, 10000);
  await A.ctx.setOffline(false);
  await A.p.evaluate(() => window.dispatchEvent(new Event('online')));
  const erwartet = { C13: 'München - Augsburg', C15: 'Offline-Eintrag Kempten', C17: 'Von Gerät B', C19: 'Sofort weg', C21: 'Schnell 0', C23: 'Schnell 1', C25: 'Schnell 2', C27: 'Schnell 3', C29: 'Schnell 4' };
  const serverOv = () => { const d = dbDatei('y2026'); return (d && d['y2026-m12'] && d['y2026-m12'].ov) || {}; };
  const beide = await bis(() => Object.entries(erwartet).every(([r, v]) => o2(serverOv(), r) === v), 30000);
  ok('nach dem Wiederverbinden: Offline-Einträge hochgeladen, nichts verloren', beide, beide ? undefined : { server: Object.fromEntries(Object.keys(erwartet).map((r) => [r, o2(serverOv(), r)])), q: await A.p.evaluate(() => BT_SHIM.state.queue.map((o) => [o.n, o.op, o.id, !!o.sending, Object.keys((o.data && o.data.ov) || {})])), pill: await A.p.textContent('#btPill').catch(() => '') });
  ok('Gerät A sieht den Eintrag von B', await bis(async () => (await zelle(A.p, 'Dezember', 'C17') || {}).v === 'Von Gerät B', 20000));
  ok('Gerät B sieht den Offline-Eintrag von A', await bis(async () => (await zelle(B.p, 'Dezember', 'C15') || {}).v === 'Offline-Eintrag Kempten', 25000));

  // ---------- 4. Belegbilder ----------
  console.log('4. Belegbilder');
  const bild = await A.p.evaluate(() => { const c = document.createElement('canvas'); c.width = 900; c.height = 1400; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 900, 1400); g.fillStyle = '#000'; g.font = '60px sans-serif'; g.fillText('Beleg 42,50 EUR', 60, 200); return c.toDataURL('image/jpeg', 0.9); });
  await A.p.evaluate(async (u) => { const db = await window.claude.use('db'); await db.collection('data/users/owner/lists/belege').doc('bel0001').set({ v: 1, img: u }); }, bild);
  ok('Bild auf dem Server (belege/bel0001)', await bis(() => fs.existsSync(path.join(TMP, 'daten', 'belege', 'bel0001')), 10000));
  const imgB = await bis(() => B.p.evaluate(() => new Promise((res) => { const r = indexedDB.open('bertravelex'); r.onsuccess = () => { const q = r.result.transaction('img').objectStore('img').get('bel0001'); q.onsuccess = () => res(q.result ? q.result.length : 0); q.onerror = () => res(0); }; r.onerror = () => res(0); })), 30000, 500);
  ok('Gerät B hat das Bild selbst geholt (für offline)', imgB > 1000 && Math.abs(imgB - bild.length) < 10, imgB + ' Zeichen');
  await B.ctx.setOffline(true);
  const offBild = await B.p.evaluate(async () => { const db = await window.claude.use('db'); const s = await db.collection('data/users/owner/lists/belege').doc('bel0001').get(); return s.exists ? s.data().img.length : 0; });
  ok('Bild auf Gerät B auch offline lesbar', offBild === imgB);
  await B.ctx.setOffline(false);
  // gescannte Belege werden beim Drucken und im PDF mit ausgegeben (ab v2.2)
  await A.p.evaluate(() => { const ys = RKApp.state.years['2026']; ys.receipts = ys.receipts || {}; ys.receipts.bel0001 = { id: 'bel0001', y: '2026', sheet: 'Dezember', row: 20, date: '2026-12-03', cat: 'sonst', amt: 42.5, nr: 7, mm: [80, 125], px: [900, 1400], paper: null }; });
  const seiten = await A.p.evaluate(async () => { const n = async (r) => (new TextDecoder('latin1').decode(await r.blob.arrayBuffer()).match(/\/Type\s*\/Page[^s]/g) || []).length; return [await n(await RKApp.makePdf(['Dezember'], [0, 1], false)), await n(await RKApp.makePdf(['Dezember'], [0, 1], true))]; });
  ok('PDF: Beleg als eigene Seite angehängt', seiten[1] === seiten[0] + 1, seiten.join(' → '));
  await A.p.evaluate(() => { RKApp.render(); document.getElementById('btnPrint').click(); });
  ok('Druckdialog: Belege anhängen ist an, Drucken-Knopf da', await A.p.evaluate(() => document.getElementById('pgB').checked && !!document.querySelector('#modal [data-go]')));
  await A.p.evaluate(() => { document.querySelector('#modal [data-x]').click(); window.__gedruckt = null; window.print = () => { window.__gedruckt = document.getElementById('print-root').innerHTML; }; });
  await A.p.keyboard.press('Control+p');
  const sp = await bis(() => A.p.evaluate(() => window.__gedruckt), 8000, 200);
  ok('Strg+P druckt Monat + Beleg', !!sp && /rpage/.test(sp) && /<img/.test(sp));
  await A.p.evaluate(() => { window.dispatchEvent(new Event('afterprint')); delete RKApp.state.years['2026'].receipts.bel0001; RKApp.render(); });
  // offline aufgenommenes Bild wird nachgeladen
  await A.ctx.setOffline(true);
  await A.p.evaluate(async (u) => { const db = await window.claude.use('db'); await db.collection('data/users/owner/lists/belege').doc('bel0002').set({ v: 1, img: u }); }, bild);
  await warte(800);
  ok('offline: Bild noch nicht auf dem Server', !fs.existsSync(path.join(TMP, 'daten', 'belege', 'bel0002')));
  await A.ctx.setOffline(false); await A.p.evaluate(() => window.dispatchEvent(new Event('online')));
  ok('nach dem Wiederverbinden hochgeladen', await bis(() => fs.existsSync(path.join(TMP, 'daten', 'belege', 'bel0002')), 30000));
  await A.p.evaluate(async () => { const db = await window.claude.use('db'); await db.collection('data/users/owner/lists/belege').doc('bel0002').delete(); });
  ok('Bild löschen löscht auf dem Server', await bis(() => !fs.existsSync(path.join(TMP, 'daten', 'belege', 'bel0002')), 15000));
  // Fund der Prüfung: DELETE speichert die gelöschte Bildangabe, bevor die Datei weg ist (keine Bildangabe ohne Datei)
  ok('Bild löschen: Bildangabe schon gespeichert gelöscht', !((dbDatei('bilder') || {}).bel0002));
  // Fund der Prüfung: eine Bildangabe ohne Datei (404) stoppt das Vorladen der folgenden Bilder nicht
  const vorgeladen = await bis(() => B.p.evaluate(async () => {
    const S = BT_SHIM.state;
    await new Promise((res) => { const r = indexedDB.open('bertravelex'); r.onsuccess = () => { const t = r.result.transaction('img', 'readwrite'); t.objectStore('img').delete('bel0001'); t.oncomplete = () => { r.result.close(); res(); }; }; });
    const alt = S.imgMeta; S.imgMeta = Object.assign({ bel0009: { t: 'image/jpeg' } }, alt); // fehlendes Bild zuerst
    S.online = true; await BT_SHIM.prefetchImages(); S.imgMeta = alt;
    return new Promise((res) => { const r = indexedDB.open('bertravelex'); r.onsuccess = () => { const q = r.result.transaction('img').objectStore('img').get('bel0001'); q.onsuccess = () => { r.result.close(); res(q.result ? q.result.length : 0); }; }; r.onerror = () => res(0); });
  }), 20000, 1000);
  ok('Vorladen läuft nach einem fehlenden Bild weiter', vorgeladen > 1000, vorgeladen + ' Zeichen');

  // ---------- 4b. Sonderfälle der Warteschlange ----------
  console.log('4b. Zwei Fenster, Jahr neu anlegen, Schließen direkt nach dem Hochladen');
  // zweites Fenster desselben Browsers
  const A2 = await A.ctx.newPage(); A2.errs = []; A2.on('pageerror', (e) => A2.errs.push('A2: ' + e.message));
  await A2.goto(A.p.url());
  const h1 = await bis(async () => (await A2.textContent('#btFenster').catch(() => '')) || '', 10000);
  ok('zweites Fenster: Hinweis „schon in einem anderen Fenster geöffnet“', /anderen Fenster/.test(h1), h1);
  await A2.click('#btFenster button'); await A2.waitForSelector('#app'); await A2.click('.mbtn[data-m="Dezember"]').catch(() => {});
  await A2.waitForSelector('.in[data-ref="C33"]', { timeout: 20000 });
  const h2 = await bis(async () => (await A.p.textContent('#btFenster').catch(() => '')) || '', 10000);
  ok('erstes Fenster ruht nach der Übernahme', /anderen Fenster/.test(h2), h2);
  await tippe(A2, 'C33', 'Aus Fenster 2');
  ok('Eingabe im übernommenen Fenster kommt an', !!(await bis(() => o2(serverOv(), 'C33') === 'Aus Fenster 2', 15000)));
  await A.p.click('#btFenster button'); await A.p.waitForSelector('#app'); await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  ok('erstes Fenster zurückgeholt, sieht die Eingabe', await bis(async () => ((await zelle(A.p, 'Dezember', 'C33')) || {}).v === 'Aus Fenster 2', 15000));
  ok('zweites Fenster ruht jetzt', /anderen Fenster/.test(await bis(async () => (await A2.textContent('#btFenster').catch(() => '')) || '', 10000)));
  A.p.errs.push(...A2.errs); await A2.close();
  await A.p.waitForSelector('.in[data-ref="C35"]');
  await tippe(A.p, 'C35', 'Wieder Fenster 1');
  ok('erstes Fenster speichert wieder', !!(await bis(() => o2(serverOv(), 'C35') === 'Wieder Fenster 1', 15000)));
  // Jahr löschen und in derselben Sitzung neu anlegen
  const jahrNeu = async (text) => {
    A.p.evaluate(() => RKApp.newYear(2028)); await A.p.click('.mact [data-y]');
    await A.p.waitForSelector('.in[data-ref="C13"]'); await tippe(A.p, 'C13', text);
    return bis(() => { const d = dbDatei('y2028'); return d && d['y2028-m01'] && d['y2028-m01'].ov && d['y2028-m01'].ov.C13 && d['y2028-m01'].ov.C13.v === text; }, 15000);
  };
  ok('Jahr 2028 angelegt und gespeichert', !!(await jahrNeu('Erster Versuch')));
  A.p.evaluate(() => RKApp.deleteYear('2028')); await A.p.click('.mact [data-y]');
  ok('Jahr 2028 gelöscht (auch auf dem Server)', !!(await bis(() => { const d = dbDatei('y2028'); return !(d && d['y2028-m01']); }, 15000)));
  ok('Jahr 2028 neu angelegt: Eingaben werden wieder gespeichert', !!(await jahrNeu('Zweiter Versuch')));
  await A.p.evaluate(() => { RKApp.state.current = '2026'; RKApp.render(); });
  // hochgeladen, aber der Abruf danach scheitert – dann sofort ohne Netz neu öffnen
  await B.p.route('**/api/sync**', (r) => r.abort());
  await tippe(B.p, 'C31', 'Ohne Abruf');
  ok('B: Eingabe auf dem Server', !!(await bis(() => o2(serverOv(), 'C31') === 'Ohne Abruf', 15000)));
  await bis(() => B.p.evaluate(() => BT_SHIM.state.queue.length === 0), 10000);
  await B.p.unroute('**/api/sync**'); await B.ctx.setOffline(true);
  await B.p.reload(); await B.p.waitForSelector('#app', { timeout: 20000 }); await B.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  await B.p.waitForSelector('.in[data-ref="C31"]', { timeout: 20000 });
  ok('B: nach Hochladen ohne Abruf bleibt die Eingabe auch offline sichtbar', await bis(async () => ((await zelle(B.p, 'Dezember', 'C31')) || {}).v === 'Ohne Abruf', 5000));
  await B.ctx.setOffline(false); await B.p.evaluate(() => window.dispatchEvent(new Event('online')));

  // ---------- 5. km-Stand ----------
  console.log('5. km-Stand vom Renault');
  await serverStop();
  await serverStart({ BT_JETZT: '2026-12-15T04:03:00Z' }); // 05:03 deutsche Zeit
  let odo = await bis(() => { const d = dbDatei('odo'); return d && d['odo-2026-12'] && d['odo-2026-12'].d['15'] && d['odo-2026-12'].d['15'].s; }, 15000);
  ok('05:00 → Tacho Anfang 15.12. gelesen', odo && odo.km === 12345 && odo.src === 'renault', odo);
  const st = (dbDatei('odo') || {})['odo-status'];
  ok('Status für die App', st && st.ok && /12\.345 km/.test(st.msg), st && st.msg);
  // tagsüber: kein automatischer Abruf von Tacho Ende – nur per Knopf „km-Stand“ (vorläufig); 05:00 am Folgetag ersetzt es endgültig
  const odoE = (dd) => { const d = dbDatei('odo'); return d && d['odo-2026-12'] && d['odo-2026-12'].d[dd] && d['odo-2026-12'].d[dd].e; };
  await serverStop(); R.st.km = 12400;
  await serverStart({ BT_JETZT: '2026-12-15T13:00:00Z' }); // 14:00 deutsche Zeit
  await warte(2500);
  ok('tagsüber kein automatischer Abruf von Tacho Ende', !odoE('15'), odoE('15'));
  let kr = await A.p.evaluate(() => window.BT_SHIM.kmJetzt());
  ok('Knopf km-Stand: Antwort mit Meldung', kr && kr.ok && kr.km === 12400 && /vorläufiges Tacho Ende vom 15\.12\./.test(kr.msg), kr);
  let zw = await bis(() => { const e = odoE('15'); return e && e.km === 12400 ? e : null; }, 10000);
  ok('Knopf km-Stand: vorläufiges Tacho Ende eingetragen', zw && zw.vorl === true && zw.src === 'renault', zw);
  R.st.km = 12420; kr = await A.p.evaluate(() => window.BT_SHIM.kmJetzt());
  zw = await bis(() => { const e = odoE('15'); return e && e.km === 12420 ? e : null; }, 10000);
  ok('Knopf erneut: vorläufigen Stand aktualisiert', zw && zw.vorl === true, zw || odoE('15'));
  ok('Tacho Anfang bleibt', (dbDatei('odo')['odo-2026-12'].d['15'].s || {}).km === 12345);
  const logins1 = R.st.logins;
  await serverStop(); R.st.km = 12460;
  await serverStart({ BT_JETZT: '2026-12-16T04:02:00Z' }); // 05:02 deutsche Zeit am Folgetag
  odo = await bis(() => { const e = odoE('15'); return e && !e.vorl ? e : null; }, 15000);
  ok('05:00 am Folgetag → Tacho Ende 15.12. endgültig (ersetzt den vorläufigen)', odo && odo.km === 12460 && !odo.vorl, odo || odoE('15'));
  const s16 = (dbDatei('odo')['odo-2026-12'].d['16'] || {}).s;
  ok('derselbe Stand ist Tacho Anfang 16.12.', s16 && s16.km === 12460 && s16.src === 'renault', s16);
  const st16 = (dbDatei('odo') || {})['odo-status'];
  ok('Status nennt Ende Vortag und Anfang', st16 && /Tacho Ende vom 15\.12\. und Tacho Anfang vom 16\.12\./.test(st16.msg), st16 && st16.msg);
  ok('abends kein automatischer Abruf mehr', require('../lib/zeitplan').faellig(new Date('2026-12-16T22:59:30Z')) === null);
  const ck = R.st.cockpit; await warte(2000);
  ok('nach der Morgen-Ablesung keine weiteren Abrufe', R.st.cockpit === ck, (R.st.cockpit - ck) + ' Abrufe');
  ok('gemerkte Anmeldung wiederverwendet (keine neue Anmeldung)', R.st.logins === logins1, R.st.logins + ' Anmeldungen');
  ok('Anfang blieb erhalten', (dbDatei('odo')['odo-2026-12'].d['15'].s || {}).km === 12345);
  // App übernimmt: 115 km am 15.12.
  await anmelden(A.p); await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  const km = await bis(async () => A.p.evaluate(() => { const m = RKApp.state.years['2026'].months.Dezember || {}; const r = 5 + 2 * 24; return m['X' + r] && m['X' + r].v; }), 20000);
  ok('App trägt 115 km am 15.12. ein (X53)', km === 115, km);
  // Tag ohne Fahrt (ab v2.45): Tacho Anfang und Ende stehen trotzdem drin (05.10. = Blatt Oktober, Zeile 33; eigener Monat,
  // damit der Teststand die Dezember-Prüfungen nicht berührt)
  await A.p.evaluate(async () => { const db = await window.claude.use('db'); const c = db.collection('data/users/owner'); const at = new Date().toISOString(); const d = { '05': { s: { km: 50000, at, src: 'renault' } }, '06': { s: { km: 50000, at, src: 'renault' } } }; try { await c.doc('odo-2026-10').update({ d }); } catch (e) { await c.doc('odo-2026-10').set({ v: 1, d }); } });
  await A.p.reload(); await A.p.waitForSelector('#app');
  const leer = await bis(async () => A.p.evaluate(() => { const m = RKApp.state.years['2026'].months.Oktober || {}; return m.W33 && m.W34 && m.W33.src === 'odo' && m.W34.src === 'odo' ? { a: m.W33.v, e: m.W34.v, x: m.X33, w35: m.W35 || null, x35: m.X35 || null } : null; }), 15000);
  ok('nur ein Stand bekannt (06.10., Folgetag fehlt): Tag bleibt leer', leer && !leer.w35 && !leer.x35, leer);
  ok('Tag ohne Fahrt: Tacho Anfang und Ende eingetragen, 0 km', leer && leer.a === 50000 && leer.e === 50000 && (!leer.x || leer.x.v === 0), leer || await A.p.evaluate(() => JSON.stringify({ m: RKApp.state.years['2026'].months.Oktober, odo: (RKApp.state.odo || {})['2026-10'] })));
  // vorläufiges Ende (Knopf) gleich dem Anfang, Folgetag fehlt (08.10. = Zeile 39): kein bekannter Endstand → Tag bleibt leer
  await A.p.evaluate(async () => { const db = await window.claude.use('db'); const at = new Date().toISOString(); await db.collection('data/users/owner').doc('odo-2026-10').update({ d: { '08': { s: { km: 60000, at, src: 'renault' }, e: { km: 60000, at, src: 'renault', vorl: true } } } }); });
  await A.p.reload(); await A.p.waitForSelector('#app');
  const vorl0 = await bis(async () => A.p.evaluate(() => { const t = ((RKApp.state.odo || {})['2026-10'] || {})['08'], m = RKApp.state.years['2026'].months.Oktober || {}; return t && t.e && t.e.vorl && m.W33 && m.W33.src === 'odo' ? { w39: m.W39 || null, w40: m.W40 || null, x39: m.X39 || null } : null; }), 15000);
  ok('vergangener Tag mit vorläufigem Ende = Anfang, ohne Folgetag: bleibt leer (keine 0 km)', vorl0 && !vorl0.w39 && !vorl0.w40 && !vorl0.x39, vorl0);
  // heute (echtes Datum des Geräts): Tacho Anfang steht schon drin, bevor gefahren wurde
  const heuteIso = await A.p.evaluate(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
  if (heuteIso.startsWith('2026-') && heuteIso < '2026-12-21') { // ab 21.12. gehört heute zum Abrechnungsjahr 2027 (im Test nicht angelegt)
    await A.p.evaluate(async (iso) => { const db = await window.claude.use('db'); const c = db.collection('data/users/owner'); const id = 'odo-' + iso.slice(0, 7); const d = { [iso.slice(8, 10)]: { s: { km: 40000, at: new Date().toISOString(), src: 'renault', vorl: false } } }; try { await c.doc(id).update({ d }); } catch (e) { await c.doc(id).set({ v: 1, d }); } }, heuteIso);
    await A.p.reload(); await A.p.waitForSelector('#app');
    const h = await bis(async () => A.p.evaluate(() => { for (const m of Object.values(RKApp.state.years['2026'].months || {})) for (const [k, v] of Object.entries(m)) if (/^W\d+$/.test(k) && v && v.src === 'odo' && v.v === 40000) return k; return null; }), 15000);
    ok('heute: Tacho Anfang steht schon vor der ersten Fahrt drin', !!h, h || await A.p.evaluate((iso) => JSON.stringify({ odo: (RKApp.state.odo || {})[iso.slice(0, 7)], info: RKApp.odoInfo, d: Object.fromEntries(Object.entries(RKApp.state.years['2026'].months.Dezember || {}).filter(([k]) => /^[WX](5\d|6\d)$/.test(k))) }), heuteIso));
    // wieder entfernen (sonst stört der Teststand die folgenden Tage, wenn heute zufällig einer davon ist)
    await A.p.evaluate(async (iso) => { const db = await window.claude.use('db'); await db.collection('data/users/owner').doc('odo-' + iso.slice(0, 7)).update({ d: { [iso.slice(8, 10)]: { s: null } } }); }, heuteIso);
    await bis(() => { const d = dbDatei('odo'), doc = d && d['odo-' + heuteIso.slice(0, 7)], t = doc && doc.d && doc.d[heuteIso.slice(8, 10)]; return !t || !t.s; }, 10000);
  }
  // eigene Eingabe von Hand wird nicht überschrieben (17.12. morgens)
  await A.p.evaluate(async () => { const db = await window.claude.use('db'); await db.collection('data/users/owner').doc('odo-2026-12').update({ d: { 17: { s: { km: 12470, at: new Date().toISOString(), src: 'hand' } } } }); });
  await bis(() => ((dbDatei('odo')['odo-2026-12'].d['17'] || {}).s || {}).src === 'hand', 10000);
  await serverStop(); R.st.km = 12999;
  await serverStart({ BT_JETZT: '2026-12-17T04:01:00Z' });
  await warte(2500);
  ok('Handeingabe 17.12. bleibt', dbDatei('odo')['odo-2026-12'].d['17'].s.km === 12470);
  // abgelaufene Anmeldung → einmal neu anmelden
  R.st.tokenOk = false;
  r = await A.p.evaluate(async () => (await fetch('/api/renault/test', { method: 'POST' })).json());
  ok('abgelaufenes Token: neu angemeldet und gelesen', r.ok && r.km === 12999, r);
  // falsches Passwort → Meldung, kein Dauerversuch
  await serverStop(); R.st.password = 'neu'; const l0 = R.st.logins; R.st.tokenOk = false;
  await serverStart({ BT_JETZT: '2026-12-18T04:02:00Z' });
  await warte(3000);
  const st2 = (dbDatei('odo') || {})['odo-status'];
  ok('falsches Passwort: verständliche Meldung', st2 && !st2.ok && /Passwort falsch/.test(st2.msg), st2 && st2.msg);
  ok('falsches Passwort: keine Dauerschleife', R.st.logins - l0 <= 1, (R.st.logins - l0) + ' Versuche');
  R.st.password = 'rn-pw';
  // Tacho Ende von Hand wird auch per Knopf nicht überschrieben
  await A.p.evaluate(async () => { const db = await window.claude.use('db'); await db.collection('data/users/owner').doc('odo-2026-12').update({ d: { 17: { e: { km: 13100, at: new Date().toISOString(), src: 'hand' } } } }); });
  await bis(() => ((odoE('17') || {}).src === 'hand'), 10000);
  await serverStop(); R.st.km = 13050;
  await serverStart({ BT_JETZT: '2026-12-17T10:00:00Z' });
  kr = await A.p.evaluate(() => window.BT_SHIM.kmJetzt());
  ok('Knopf bei Eingabe von Hand: Hinweis, nichts ersetzt', kr && kr.kept && /von Hand/.test(kr.msg), kr);
  ok('Tacho Ende von Hand bleibt', (odoE('17') || {}).km === 13100 && odoE('17').src === 'hand', odoE('17'));
  // 05:00 am Folgetag: Anfang 18.12. kommt, Tacho Ende 17.12. von Hand bleibt
  await serverStop(); R.st.km = 13200;
  await serverStart({ BT_JETZT: '2026-12-18T04:05:00Z' });
  const s18 = await bis(() => { const d = (dbDatei('odo')['odo-2026-12'].d['18'] || {}).s; return d && d.km === 13200 ? d : null; }, 15000);
  ok('05:00 → Tacho Anfang 18.12.', !!s18, s18);
  ok('Tacho Ende 17.12. von Hand bleibt beim Morgenstand', (odoE('17') || {}).km === 13100 && odoE('17').src === 'hand', odoE('17'));
  // ab v2.25: Morgenstand verpasst (Server schlief um 05:00) → nachholen, nur wenn das Auto seit vor 05:00 steht
  const odoT = (dd, w) => { const d = dbDatei('odo'); return d && d['odo-2026-12'] && d['odo-2026-12'].d[dd] && d['odo-2026-12'].d[dd][w]; };
  const status = () => ((dbDatei('odo') || {})['odo-status'] || {});
  await serverStop(); R.st.km = 13200; R.st.parkedAt = null;
  await serverStart({ BT_JETZT: '2026-12-19T07:10:00Z' }); // 08:10, seit gestern 05:00 nicht gefahren
  let n19 = await bis(() => odoT('19', 's'), 15000);
  ok('nachgeholt: gleicher Stand wie zuletzt → Tacho Anfang 19.12.', n19 && n19.km === 13200 && n19.src === 'renault' && !n19.vorl, n19);
  ok('nachgeholt: Tacho Ende 18.12.', (odoT('18', 'e') || {}).km === 13200, odoT('18', 'e'));
  ok('nachgeholt: Meldung', /nachgeholt – seitdem nicht gefahren/.test(status().msg || ''), status().msg);
  await serverStop(); R.st.km = 13300;
  await serverStart({ BT_JETZT: '2026-12-20T09:00:00Z' }); // gefahren, keine Parkzeit → nichts eintragen
  await bis(() => /verpasst.*20\.12\./.test(status().msg || ''), 15000);
  ok('nicht nachgeholt, wenn das Auto gefahren ist', !odoT('20', 's') && !odoT('19', 'e') && status().ok === false && /verpasst.*von Hand/.test(status().msg || ''), status().msg);
  const ck20 = R.st.cockpit; await warte(1500);
  ok('verworfen: kein weiterer Abruf am selben Tag', R.st.cockpit === ck20, R.st.cockpit - ck20);
  // Fund der Prüfung: die Entscheidung gilt auch nach einem Neustart am selben Tag (secrets.renault.nach)
  await serverStop();
  await serverStart({ BT_JETZT: '2026-12-20T11:00:00Z' });
  await warte(3000);
  ok('verworfen: auch nach Neustart kein weiterer Abruf am selben Tag', R.st.cockpit === ck20 && !odoT('20', 's'), R.st.cockpit - ck20);
  await serverStop(); R.st.km = 13400; R.st.parkedAt = '2026-12-20T17:30:00Z';
  await serverStart({ BT_JETZT: '2026-12-21T09:00:00Z' }); // gefahren, aber Auto steht seit gestern 18:30
  const n21 = await bis(() => odoT('21', 's'), 15000);
  ok('nachgeholt: Parkzeit vor 05:00 → Tacho Anfang 21.12.', n21 && n21.km === 13400, n21);
  ok('nachgeholt: Meldung nennt Parkzeit', /Auto steht seit 18:30/.test(status().msg || ''), status().msg);
  await serverStop(); R.st.km = 13450; R.st.parkedAt = null;
  await serverStart({ BT_JETZT: '2026-12-21T20:30:00Z' }); // 21:30 Abendstand
  const ck21 = R.st.cockpit;
  await bis(() => R.st.cockpit > ck21, 15000);
  await warte(1500);
  ok('Abendstand gelesen, aber keine Zelle eingetragen', R.st.cockpit === ck21 + 1 && !odoT('21', 'e'), { abrufe: R.st.cockpit - ck21, e21: odoT('21', 'e') });
  await serverStop();
  await serverStart({ BT_JETZT: '2026-12-22T08:00:00Z' }); // gleicher Stand wie am Abend → nachholen
  const n22 = await bis(() => odoT('22', 's'), 15000);
  ok('nachgeholt: gleicher Stand wie der Abendstand', n22 && n22.km === 13450 && (odoT('21', 'e') || {}).km === 13450, n22);
  // Knopf „km-Stand“, wenn der Morgenstand fehlt (Wunsch des Nutzers: spätestens dann übernehmen)
  await serverStop(); R.st.km = 13500; R.st.parkedAt = null;
  await serverStart({ BT_JETZT: '2026-12-23T21:30:00Z' }); // 22:30: nicht mehr nachholbar, nur noch per Knopf
  await anmelden(A.p);
  kr = await A.p.evaluate(() => window.BT_SHIM.kmJetzt());
  ok('Knopf: fehlender Morgenstand wird übernommen (bitte prüfen)', kr && kr.ok && kr.morgen && kr.pruefen && /Tacho Anfang vom 23\.12\. übernommen.*Bitte prüfen/.test(kr.msg), kr);
  await bis(() => (odoT('23', 's') || {}).km === 13500, 10000);
  ok('Knopf unsicher: Tacho Anfang 23.12., leeres Tacho Ende 22.12. nur vorläufig', (odoT('23', 's') || {}).km === 13500 && (odoT('22', 'e') || {}).km === 13500 && odoT('22', 'e').vorl === true && !odoT('23', 'e'), { s: odoT('23', 's'), e: odoT('22', 'e') });
  // Nachtwache bei Bedarf (ab v2.26.1): 22:30 → wartet auf den Morgenstand vom 24.12.
  r = await A.p.evaluate(async () => (await fetch('/api/me')).json());
  ok('Nachtwache: nachts aktiv bis zum Morgenstand', r.wach && r.wach.nacht === true && /24\.12\./.test(r.wach.grund) && r.wach.max === 450, r.wach);
  await serverStop();
  await serverStart({ BT_JETZT: '2026-12-24T21:30:00Z', WACH_MAX_STD: '0' });
  await anmelden(A.p);
  r = await A.p.evaluate(async () => (await fetch('/api/me')).json());
  ok('Nachtwache: aus, wenn die Monatsgrenze erreicht ist', r.wach && r.wach.nacht === false && /Monatsgrenze/.test(r.wach.grund), r.wach);
  kr = await A.p.evaluate(() => window.BT_SHIM.kmJetzt());
  ok('Knopf: Auto stand seitdem → übernommen ohne Warnung', kr && kr.ok && kr.morgen && !kr.pruefen && /seitdem nicht gefahren/.test(kr.msg), kr);
  kr = await A.p.evaluate(() => window.BT_SHIM.kmJetzt());
  ok('Knopf erneut: jetzt wieder vorläufiges Tacho Ende', kr && kr.ok && !kr.morgen && /vorläufiges Tacho Ende vom 24\.12\./.test(kr.msg), kr);
  // veraltete Parkzeit (vor dem letzten bekannten Stand mit anderem km) zählt nicht als „steht seit vor 05:00“
  await serverStop(); R.st.km = 13600; R.st.parkedAt = '2026-12-24T10:00:00Z';
  await serverStart({ BT_JETZT: '2026-12-25T09:00:00Z' });
  await bis(() => /verpasst.*25\.12\./.test(status().msg || ''), 15000);
  r = await A.p.evaluate(async () => (await fetch('/api/me')).json()).catch(() => null);
  if (r) ok('Nachtwache: tagsüber aus', r.wach && r.wach.nacht === false && r.wach.grund === 'tags', r.wach);
  ok('veraltete Parkzeit: nicht nachgeholt', !odoT('25', 's') && /verpasst/.test(status().msg || ''), status().msg);
  ok('veraltete Parkzeit: höchstens ein Abruf, Ende 24.12. unverändert', (odoT('24', 'e') || {}).km === 13500, odoT('24', 'e'));
  R.st.parkedAt = null;
  R.st.parkedAt = null;

  // ---------- 6. Abmelden ----------
  console.log('6. Sonstiges');
  // Tagesprotokoll (ab v2.53): Eintrag auf A, Abgleich zu B, PDF-Anhang nur mit Haken, Löschen auf B kommt bei A an
  const pIso = await A.p.evaluate(() => RKApp.state.current + '-12-15'); // Tag im Dezember des offenen Abrechnungsjahres (ab 21.12. ist das das Folgejahr)
  await A.p.evaluate((iso) => RKApp.protDialog(iso), pIso);
  await A.p.fill('#pV', '08:00'); await A.p.fill('#pB', '09:15'); await A.p.fill('#pG', 'Warten auf Teil'); await A.p.press('#pG', 'Enter'); await A.p.type('#pG', 'zweite Zeile'); await A.p.press('#pG', 'Control+Enter'); // Enter = neue Zeile, Strg+Enter = eintragen
  await A.p.click('.mbox.prot [data-x]');
  ok('Tagesprotokoll: Eintrag auf A gespeichert', await A.p.evaluate(() => Object.values((RKApp.state.prot || {})[RKApp.state.current + '-12'] || {}).some((e) => e.t === '15' && e.a === 'w' && e.v === '08:00' && e.b === '09:15' && e.g === 'Warten auf Teil\nzweite Zeile' && !e.i)));
  ok('Tagesprotokoll: B sieht den Eintrag', await bis(() => B.p.evaluate((ym) => Object.values((RKApp.state.prot || {})[ym] || {}).some((e) => /^Warten auf Teil/.test(e.g)), pIso.slice(0, 7)), 25000));
  { const x = await A.p.evaluate(() => { const v = RKApp.state.ui.protDruck; RKApp.state.ui.protDruck = 'an'; const s = RKApp.protSeiten('Dezember'); if (v === undefined) delete RKApp.state.ui.protDruck; else RKApp.state.ui.protDruck = v; return { n: s.length, t: s.flatMap(p => p.texte.map(y => y.t)), bild: s.some(p => p.bild), pdat: s.some(p => p.hits.some(h => h.f === 'pdat')) }; }); ok('Offene Zeiten: ohne Datums- und Unterschriftszeile (ab v2.60), Summen bleiben', x.n > 0 && x.t.includes('Gesamt') && !x.t.some(t => /Unterschrift/.test(t)) && x.t.filter(t => t === 'Datum').length === x.n && !x.bild && !x.pdat, x); }
  r = await A.p.evaluate(async () => { RKApp.state.ui.protDruck = 'an'; const a = await RKApp.makePdf(['Dezember'], [0], false); const n = RKApp.protSeiten('Dezember').length; delete RKApp.state.ui.protDruck; const b = await RKApp.makePdf(['Dezember'], [0], false); return [a.blob.size, b.blob.size, n]; });
  ok('Tagesprotokoll: eigene Seite im PDF nur mit Haken', r[2] === 1 && r[0] > r[1], JSON.stringify(r));
  { const x = await A.p.evaluate(() => ['Oktober', 'Dezember'].map((m) => [RKApp.wb.value(m, 'X67'), RKApp.wb.value(m, 'X68'), RKApp.kmDruckLeer(m).has('X67')])); ok('Zeile „Summe“: km = Firmenwagen km, wird gedruckt', x.every((y) => typeof y[0] === 'number' && y[0] === y[1] && !y[2]) && x.some((y) => y[0] > 0), x); }
  { // km-Stand im Ausdruck (ab v2.60): Haken = nur erster und letzter Stand, ohne Haken alle; Werte bleiben
    const x = await A.p.evaluate(() => { const u = RKApp.state.ui, alt = u.kmFrei, R0 = Array.from({ length: 31 }, (_, i) => 5 + 2 * i).flatMap((r) => ['W' + r, 'W' + (r + 1)]), aus = {};
      for (const m of ['Oktober', 'Dezember']) { const da = R0.filter((c) => { const v = RKApp.wb.value(m, c); return typeof v === 'number' && v > 0; }), sicht = () => { const l = RKApp.kmDruckLeer(m); return { w: da.filter((c) => !l.has(c)), x: ['X5', 'X33', 'X65'].every((c) => l.has(c)), summe: !l.has('X68') }; }; delete u.kmFrei; const an = sicht(); u.kmFrei = 'zeigen'; const raus = sicht(); aus[m] = { da, an, raus }; }
      if (alt === undefined) delete u.kmFrei; else u.kmFrei = alt; return aus; });
    for (const [m, y] of Object.entries(x)) { ok('km-Stand im Druck, ' + m + ': mit Haken nur erster und letzter', y.da.length > 2 && y.an.w.join() === [y.da[0], y.da[y.da.length - 1]].join(), [y.da.length, y.an.w]); ok('… ohne Haken alle Stände; Tages-km nie, Summe immer', y.raus.w.length === y.da.length && y.an.x && y.raus.x && y.an.summe && y.raus.summe, y.raus.w.length); }
  }
  await B.p.evaluate((iso) => RKApp.protDialog(iso), pIso);
  await B.p.click('.mbox.prot [data-pdel]'); await B.p.click('#dlg [data-y]'); await B.p.click('.mbox.prot [data-x]');
  ok('Tagesprotokoll: auf B gelöscht → bei A weg', await bis(() => A.p.evaluate((ym) => !Object.values((RKApp.state.prot || {})[ym] || {}).some((e) => /^Warten auf Teil/.test(e.g)), pIso.slice(0, 7)), 25000));
  r = await A.p.evaluate(async () => (await fetch('/api/sample/limits')).json());
  ok('ohne Anthropic-Schlüssel: Belege lesen sauber abgeschaltet', r.images === null);
  // Samstag-Bereitschaft aus dem Google-Kalender (ab v2.4, nur auf Knopfdruck)
  r = await A.p.evaluate(async () => (await fetch('/api/kalender/bereitschaft?von=2025-12-21&bis=2026-12-20')).json());
  ok('Kalender: Bereitschafts-Termine vom Server', r.ok && r.termine.some((t) => t.iso === '2026-12-19' && t.wd === 6) && r.termine.some((t) => t.iso === '2026-12-18') && !r.termine.some((t) => t.iso === '2026-12-12'), JSON.stringify(r).slice(0, 200));
  r = await A.p.evaluate(async () => (await fetch('/api/kalender/bereitschaft')).status);
  ok('Kalender: ohne Zeitraum → 400', r === 400);
  // automatischer Abgleich (ab v2.48): trägt neue Samstage ein, merkt sie (bsa_…), trägt einen gelöschten Tag nicht erneut ein
  const bsZelle = () => A.p.evaluate(() => { const z = RKApp.bsPlan('2026-12-19'); return z.k; });
  const bsAuto = (ab) => A.p.evaluate(async (ab) => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); document.querySelector('#modal').classList.add('hidden'); await window.BT_SHIM.syncNow(); return RKApp.bsAutoLauf(true, ab); }, ab || '2026-11-21');
  let ba = await bsAuto();
  ok('Automatik: 19.12. eingetragen (oder schon vorher automatisch)', (await bsZelle()) === 'done' && await A.p.evaluate(() => RKApp.state.einst['bsa_2026-12-19'] === 1), String(ba) + ' ' + (await bsZelle()));
  ok('Automatik: Freitag 18.12. nicht eingetragen', await A.p.evaluate(() => !RKApp.state.einst['bsa_2026-12-18']));
  ok('Gerät B bekommt die automatische Bereitschaft', await bis(() => B.p.evaluate(() => { const m = RKApp.state.years['2026'].months.Dezember || {}; return Object.values(m).some((c) => c && c.v === 'Bereitschaft'); }), 40000));
  // Nutzer löscht den Eintrag → Automatik trägt ihn nicht wieder ein
  await A.p.evaluate(() => { const z = RKApp.bsPlan('2026-12-19'); const mo = RKApp.state.years['2026'].months[z.mName]; for (const ref of ['C' + z.r, 'B' + z.r, 'B' + (z.r + 1)]) mo[ref] = { v: null }; RKApp.rebuild(); RKApp.speichern(); });
  ok('Gerät B sieht die Löschung', await bis(() => B.p.evaluate(() => RKApp.bsPlan('2026-12-19').k === 'add'), 40000));
  ba = await bsAuto();
  ok('Automatik: gelöschter Tag bleibt leer', (await bsZelle()) === 'add' && ba === 0, String(ba));
  ok('Automatik auf Gerät B: gelöschter Tag bleibt leer', (await B.p.evaluate(async () => { document.querySelector('#modal').classList.add('hidden'); await window.BT_SHIM.syncNow(); const r = await RKApp.bsAutoLauf(true, '2026-11-21'); return RKApp.bsPlan('2026-12-19').k + '|' + r; })) === 'add|0');
  // in der Vorschau abgewählter Samstag wird gemerkt: Merker entfernen, Vorschau öffnen, abwählen, übernehmen → Automatik trägt nicht ein
  await A.p.evaluate(() => { delete RKApp.state.einst['bsa_2026-12-19']; });
  await A.p.click('#btnData'); await A.p.click('#bsSync'); await A.p.waitForSelector('.bstab', { timeout: 20000 });
  await A.p.click('.bstab input[data-iso="2026-12-19"]');
  ok('Vorschau: nach Abwählen nichts zu ändern', await A.p.$eval('.bsim [data-go]', (b) => b.disabled));
  await A.p.click('.bsim [data-x]');
  await A.p.click('#btnData'); await A.p.click('#bsSync'); await A.p.waitForSelector('.bstab', { timeout: 20000 });
  await A.p.click('.bstab input[data-iso="2026-12-19"]');
  await A.p.evaluate(() => { const b = document.querySelector('.bsim [data-go]'); b.disabled = false; b.click(); });
  ok('abgewählter Samstag gemerkt', await A.p.evaluate(() => RKApp.state.einst['bsa_2026-12-19'] === 1 && RKApp.bsPlan('2026-12-19').k === 'add'));
  ba = await bsAuto();
  ok('Automatik: abgewählter Samstag bleibt leer', (await bsZelle()) === 'add', String(ba));
  await A.p.evaluate(() => { delete RKApp.state.einst['bsa_2026-12-19']; });
  // ältere Samstage (vor dem laufenden Abrechnungsmonat) nie automatisch
  ba = await bsAuto('2026-12-20');
  ok('Automatik: Samstag vor dem laufenden Abrechnungsmonat bleibt leer', (await bsZelle()) === 'add' && !(await A.p.evaluate(() => RKApp.state.einst['bsa_2026-12-19'])), String(ba));
  // Automatik aus: kein Abruf
  await A.p.evaluate(() => { RKApp.state.einst.bsAuto = 'aus'; });
  ok('Automatik aus → läuft nicht', (await bsAuto()) === 'aus');
  await A.p.evaluate(() => { delete RKApp.state.einst.bsAuto; });
  const bsVor = await A.p.evaluate(() => RKApp.bsPlan('2026-12-19'));
  ok('19.12. ist frei', bsVor.k === 'add', JSON.stringify(bsVor));
  await A.p.click('#btnData'); await A.p.click('#bsSync'); await A.p.waitForSelector('.bstab', { timeout: 20000 });
  ok('Vorschau: 19.12. angehakt, Freitag nicht', await A.p.evaluate(() => { const c = document.querySelector('.bstab input[data-iso="2026-12-19"]'); return !!c && c.checked && !document.querySelector('.bstab input[data-iso="2026-12-18"]'); }));
  await A.p.click('.bsim [data-go]');
  const bsZ = () => A.p.evaluate(() => { const z = RKApp.bsPlan('2026-12-19'); const mo = RKApp.state.years['2026'].months[z.mName] || {}; return [mo['C' + z.r] && mo['C' + z.r].v, mo['B' + z.r] && Math.round(mo['B' + z.r].v * 1440), mo['B' + (z.r + 1)] && Math.round(mo['B' + (z.r + 1)].v * 1440)].join('|'); });
  ok('19.12.: Bereitschaft 7:15–12:15 eingetragen', (await bsZ()) === 'Bereitschaft|435|735', await bsZ());
  ok('Gerät B bekommt die Bereitschaft', await bis(() => B.p.evaluate(() => { const m = RKApp.state.years['2026'].months.Dezember || {}; return Object.values(m).some((c) => c && c.v === 'Bereitschaft'); }), 40000));
  // Bereitschaft von Hand an einem Samstag → Zeiten 7:15–12:15 von selbst (ab v2.57.1)
  { const alt = await A.p.evaluate(() => { const u = RKApp.state.ui, a = [RKApp.state.current, u.month, u.tab]; RKApp.state.current = '2026'; u.month = 'Dezember'; u.tab = 'reise'; u.view = 'month'; RKApp.rebuild(); RKApp.render(); return a; });
    const zelle = (r) => A.p.evaluate((r) => { const mo = RKApp.state.years['2026'].months.Dezember || {}, f = (x) => { const c = mo[x]; return c && typeof c.v === 'number' ? Math.round(c.v * 1440) : c && c.v != null ? c.v : ''; }; return [f('C' + r), f('B' + r), f('B' + (r + 1))].join('|'); }, r);
    const tippe = async (ref, t) => { await A.p.focus(`.in[data-ref=${ref}]`); await A.p.fill(`.in[data-ref=${ref}]`, t); await A.p.evaluate(() => document.activeElement.blur()); };
    await tippe('C47', 'Bereitschaft'); ok('Samstag: Bereitschaft getippt → 7:15–12:15', (await zelle(47)) === 'Bereitschaft|435|735' && /7:15/.test(await A.p.inputValue('.in[data-ref=B47]')), await zelle(47));
    await tippe('B48', ''); const z1 = await zelle(47); await A.p.evaluate(async () => { await window.BT_SHIM.syncNow(); return RKApp.bsZeitenNachtragen('2026-11-21'); });
    ok('… gelöschte Zeit kommt nicht wieder', z1 === 'Bereitschaft|435|' && (await zelle(47)) === z1, [z1, await zelle(47)]);
    await tippe('B48', '12:15'); await tippe('C47', ''); ok('… Eintrag geleert → Zeiten auch weg', (await zelle(47)) === '||', await zelle(47));
    await A.p.click('[data-st="47"]'); await A.p.click('.menu [data-s="Bereitschaft"]'); ok('… ebenso über das Auswahlmenü', (await zelle(47)) === 'Bereitschaft|435|735', await zelle(47)); await tippe('C47', '');
    for (const st of ['Urlaub', 'Krank', 'Ü-frei']) { await tippe('C47', 'Bereitschaft'); const v = await zelle(47); await tippe('C47', st); ok('… ' + st + ' statt Bereitschaft → Zeiten wieder weg', v === 'Bereitschaft|435|735' && (await zelle(47)) === st + '||', [v, await zelle(47)]); await tippe('C47', ''); }
    await tippe('B47', '7:15'); await tippe('B48', '12:15'); await tippe('C47', 'Bereitschaft'); await tippe('C47', ''); ok('… selbst getippte 7:15–12:15 bleiben beim Leeren', (await zelle(47)) === '|435|735', await zelle(47)); await tippe('B47', ''); await tippe('B48', '');
    const okZeit = await A.p.evaluate(() => { const S = window.BT_SHIM.state, z = S.zuletztOk; S.zuletztOk = z - 600e3; return z; });
    await tippe('C47', 'Bereitschaft'); const zo = await zelle(47); await A.p.evaluate((z) => { window.BT_SHIM.state.zuletztOk = Math.max(z, window.BT_SHIM.state.zuletztOk || 0); }, okZeit);
    const no = await A.p.evaluate(async () => { document.querySelector('#modal').classList.add('hidden'); await window.BT_SHIM.syncNow(); return RKApp.bsZeitenNachtragen('2026-11-21'); }); ok('ohne frischen Abgleich keine Zeiten, danach nachgetragen', zo === 'Bereitschaft||' && no === 1 && (await zelle(47)) === 'Bereitschaft|435|735', [zo, no, await zelle(47)]); await tippe('C47', '');
    // ohne frischen Abgleich: auch in älteren Monaten nachtragen, Gelöschtes bzw. Urlaub später aufräumen
    const alt600 = () => A.p.evaluate(() => { const S = window.BT_SHIM.state; S.zuletztOk = Date.now() - 600e3; }), nachT = (ab) => A.p.evaluate(async (ab) => { document.querySelector('#modal').classList.add('hidden'); await window.BT_SHIM.syncNow(); return RKApp.bsZeitenNachtragen(ab); }, ab);
    await alt600(); await tippe('C47', 'Bereitschaft'); const a1 = await zelle(47); await nachT('2026-12-21'); const a2 = await zelle(47); ok('… Eingabe im älteren Monat wird trotzdem nachgetragen', a1 === 'Bereitschaft||' && a2 === 'Bereitschaft|435|735', [a1, a2]);
    for (const st of ['', 'Urlaub']) { await tippe('C47', 'Bereitschaft'); await alt600(); await tippe('C47', st); const b1 = await zelle(47); await nachT('2026-12-21'); const b2 = await zelle(47); ok('… ohne Netz „' + (st || 'leer') + '“ statt Bereitschaft → danach aufgeräumt', b1 === st + '|435|735' && b2 === st + '||', [b1, b2]); await tippe('C47', ''); }
    await tippe('B47', '8:00'); await tippe('B48', '13:00'); await tippe('C47', 'Bereitschaft'); const z2 = await zelle(47); await tippe('C47', '');
    ok('… eigene Zeiten bleiben', z2 === 'Bereitschaft|480|780' && (await zelle(47)) === '|480|780', [z2, await zelle(47)]); await tippe('B47', ''); await tippe('B48', '');
    await tippe('C45', 'Bereitschaft'); ok('Freitag: keine Zeiten', (await zelle(45)) === 'Bereitschaft||', await zelle(45)); await tippe('C45', '');
    // schon vorhandener Samstag ohne Zeiten: einmal nachgetragen, ältere Monate nicht
    const nach = (ab) => A.p.evaluate(async (ab) => { const e = RKApp.state.einst; for (const k of Object.keys(e)) if (k.startsWith('bsz_')) delete e[k]; const mo = RKApp.state.years['2026'].months.Dezember; mo.C47 = { v: 'Bereitschaft' }; delete mo.B47; delete mo.B48; RKApp.rebuild(); RKApp.speichern(); document.querySelector('#modal').classList.add('hidden'); await window.BT_SHIM.syncNow(); return RKApp.bsZeitenNachtragen(ab); }, ab);
    const n0 = await nach('2026-12-13'), z0 = await zelle(47), n1 = await nach('2026-11-21');
    ok('vorhandener Samstag ohne Zeiten wird ergänzt, ältere bleiben', n0 === 0 && z0 === 'Bereitschaft||' && n1 === 1 && (await zelle(47)) === 'Bereitschaft|435|735', [n0, z0, n1, await zelle(47)]);
    await tippe('C47', ''); await A.p.evaluate((a) => { const u = RKApp.state.ui; [RKApp.state.current, u.month, u.tab] = a; RKApp.rebuild(); RKApp.render(); }, alt); }
  // Desktop-Datei (Kopie der Seite ohne claude.ai) holt die Bereitschaft über den Server mit Zugangscode (ab v2.7)
  const EXT = URL0 + '/api/extern/bereitschaft?von=2025-12-21&bis=2026-12-20';
  let er = await fetch(EXT);
  ok('Extern ohne Zugangscode → 401 (mit CORS, ohne Daten)', er.status === 401 && er.headers.get('access-control-allow-origin') === '*' && !(await er.json()).termine);
  er = await fetch(EXT, { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'x-bt-schluessel' } });
  ok('Extern: Vorabanfrage (CORS) erlaubt den Kopf X-BT-Schluessel', er.status === 204 && /x-bt-schluessel/i.test(er.headers.get('access-control-allow-headers') || '') && !er.headers.get('access-control-allow-credentials'));
  ok('Anmeldung ohne Cookie für /api/me weiter nötig', (await fetch(URL0 + '/api/me')).status === 401);
  await A.p.click('#btnData'); await A.p.waitForSelector('#bsKey');
  await bis(() => A.p.$eval('#bsKeyInfo', (e) => /noch keiner/.test(e.textContent)), 8000);
  await A.p.click('#bsKey'); await A.p.waitForSelector('#bsKeyCode', { timeout: 15000 });
  const code = await A.p.$eval('#bsKeyCode', (e) => e.value);
  const cj = JSON.parse(Buffer.from(code.slice(5), 'base64url').toString('utf8'));
  ok('Zugangscode erzeugt (Adresse des Servers + Schlüssel)', code.startsWith('BTK1.') && cj.u === URL0 && /^btk_[A-Za-z0-9_-]{43}$/.test(cj.k), cj.u);
  ok('App zeigt „erstellt am“ und „löschen“', await bis(() => A.p.evaluate(() => /erstellt am/.test(document.querySelector('#bsKeyInfo').textContent) && document.querySelector('#bsKeyDel').style.display !== 'none')));
  r = await A.p.evaluate(async () => (await fetch('/api/me')).json());
  ok('/api/me meldet den Zugangscode (ohne ihn selbst)', r.kalSchluessel && r.kalSchluessel.at && !JSON.stringify(r).includes('btk_'));
  er = await fetch(EXT, { headers: { 'X-BT-Schluessel': cj.k } });
  let ej = await er.json();
  ok('Extern mit Zugangscode → Bereitschafts-Termine', er.status === 200 && ej.ok && ej.termine.some((t) => t.iso === '2026-12-19'), JSON.stringify(ej).slice(0, 120));
  er = await fetch(EXT + '&k=' + cj.k);
  ok('Zugangscode in der Adresse wird nicht angenommen', er.status === 401);
  er = await fetch(EXT, { headers: { 'X-BT-Schluessel': cj.k.slice(0, -1) + (cj.k.endsWith('A') ? 'B' : 'A') } });
  ok('falscher Zugangscode → 401', er.status === 401);
  // Desktop-Datei im Browser: Verbindung einrichten und abgleichen
  const desk = path.join(TMP, 'desktop.html');
  require('child_process').execFileSync('python3', [path.join(ROOT, 'scripts', 'build_app.py'), '--artifact', desk], { cwd: ROOT, stdio: 'ignore' });
  const dctx = await browser.newContext({ viewport: { width: 1400, height: 900 } }); const D = await dctx.newPage(); const dErr = [];
  D.on('pageerror', (e) => dErr.push(e.message));
  await D.goto('file://' + desk); await D.click('#wNew'); await D.fill('#dlgIn', '2026'); await D.click('#dlg [data-y]'); await D.waitForTimeout(600);
  ok('Desktop-Datei: Jahr 2026 angelegt', await D.evaluate(() => !!RKApp.state.years['2026']));
  await D.click('#btnData'); await D.waitForSelector('#bsExtSetup');
  ok('Desktop-Datei: kein Abgleich-Knopf vor dem Einrichten', !(await D.$('#bsExt')));
  await D.click('#bsExtSetup'); await D.fill('#bsExtCode', 'BTK1.unsinn'); await D.click('#bsExtSave');
  ok('Desktop-Datei: ungültiger Code abgelehnt', !(await D.evaluate(() => localStorage.getItem('bt-kal-server'))));
  await D.fill('#bsExtCode', code); await D.click('#bsExtSave'); await D.waitForSelector('#bsExt');
  await D.click('#bsExt'); await D.waitForSelector('.bstab', { timeout: 20000 });
  ok('Desktop-Datei: Vorschau mit 19.12. aus dem Server', await D.evaluate(() => !!document.querySelector('.bstab input[data-iso="2026-12-19"]')));
  ok('Desktop-Datei: Verbindung nicht in den Abrechnungsdaten', await D.evaluate(() => !JSON.stringify(RKApp.state).includes('btk_')));
  await D.click('.bsim [data-x]');
  // Zugangscode in der App löschen → Desktop-Datei bekommt nichts mehr
  await A.p.click('#bsKeyDel'); await A.p.click('#dlg [data-y]');
  ok('Zugangscode gelöscht → Extern 401', await bis(async () => (await fetch(EXT, { headers: { 'X-BT-Schluessel': cj.k } })).status === 401, 8000));
  await D.click('#btnData'); await D.click('#bsExt'); await D.waitForTimeout(1500);
  ok('Desktop-Datei meldet ungültigen Zugangscode', /Zugangscode ungültig/.test(await D.$eval('#toast', (e) => e.textContent)));
  ok('Desktop-Datei ohne Fehler in der Seite', !dErr.length, dErr);
  await dctx.close();
  await A.p.evaluate(() => document.querySelector('#modal').classList.add('hidden'));
  // Hell / Dunkel (je Gerät, bleibt nach dem Neuladen)
  const thema = () => A.p.evaluate(() => document.documentElement.getAttribute('data-theme'));
  const vorher = await A.p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await A.p.click('#btnModus');
  ok('Knopf „Dunkelmodus“ schaltet dunkel', (await thema()) === 'dark');
  ok('dunkel sieht anders aus', (await A.p.evaluate(() => getComputedStyle(document.body).backgroundColor)) !== vorher);
  await A.p.reload(); await A.p.waitForSelector('#app');
  ok('dunkel bleibt nach Neuladen (auch ohne Netz-Abruf)', (await thema()) === 'dark');
  await A.p.click('#btnModus');
  ok('zurück auf hell', (await thema()) === 'light');
  await A.p.click('#btnDesign'); await A.p.click('[data-modus=""]');
  ok('„Automatisch“ folgt wieder dem Gerät', (await thema()) === null);
  await A.p.click('.mbox.look [data-x]');
  // v2.7.1: erneuter Klick auf ⚙ / ⇅ / 🎨 schließt das offene Fenster wieder (Klick landet auf dem abgedunkelten Rand)
  const mOffen = () => A.p.evaluate(() => !document.querySelector('#modal').classList.contains('hidden'));
  const mitte = async (s) => A.p.$eval(s, (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  for (const [knopf, name] of [['#btnData', 'Import/Export'], ['#btnDesign', 'Aussehen']]) {
    await A.p.click(knopf); ok(`${name} öffnet`, await mOffen());
    const [kx, ky] = await mitte(knopf); await A.p.mouse.click(kx, ky); await A.p.waitForTimeout(150);
    ok(`${name}: erneuter Klick schließt`, !(await mOffen()));
  }
  await A.p.click('#btnInfo'); ok('⚙ öffnet Stammdaten', await A.p.evaluate(() => RKApp.state.ui.view) === 'info');
  await A.p.click('#btnInfo'); ok('⚙ erneut → zurück zum Monat', await A.p.evaluate(() => RKApp.state.ui.view) === 'month');
  // v2.7.1: eigene Belegkategorie – Name und Symbol am Beleg, Betrag in der gewählten Excel-Spalte (Ausdruck bleibt wie Excel)
  const kj = await A.p.evaluate(() => Object.keys(RKApp.state.years).sort().pop());
  await A.p.evaluate((y) => { RKApp.state.current = y; RKApp.rebuild(); RKApp.state.ui.month = 'März'; RKApp.state.ui.tab = 'belege'; RKApp.state.ui.view = 'month'; RKApp.render(); }, kj);
  await A.p.click('[data-add]'); await A.p.click('#scCats [data-neu]');
  await A.p.fill('#scKName', 'Maut'); await A.p.click('#scKIcos [data-ico="🛣"]'); await A.p.click('#scKOk');
  ok('eigene Kategorie gewählt', /Maut/.test(await A.p.$eval('#scCats .cat.act', (e) => e.textContent)));
  await A.p.fill('#scDate', `${kj}-03-10`); await A.p.fill('#scAmt', '4,20'); await A.p.waitForTimeout(100);
  await A.p.click('[data-save]'); await A.p.waitForSelector('.scanbox.done');
  const kbel = await A.p.evaluate((y) => Object.values(RKApp.state.years[y].receipts).find((r) => r.kat), kj);
  ok("Beleg mit eigener Kategorie in Spalte Sonstiges", kbel && kbel.kat.n === "Maut" && kbel.kat.i === "🛣" && kbel.cat === "sonst" && /^AF\d+$/.test(kbel.ap.ref), kbel);
  await A.p.click('.scanbox.done [data-list]');
  ok('Belegliste zeigt 🛣 Maut', (await A.p.$$eval('.rcard .rcat', (x) => x.map((e) => e.textContent))).includes('🛣 Maut'));
  await A.p.goto(URL0 + '/logout'); ok('Abmelden → Anmeldeseite', /\/login/.test(A.p.url()));

  const errs = [...A.p.errs, ...B.p.errs];
  ok('keine Fehler in der Seite', !errs.length, errs.slice(0, 5));
  await browser.close(); await serverStop(); R.srv.close(); kalSrv.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen` : '\nAlle Prüfungen bestanden');
  process.exit(fehler ? 1 : 0);
})().catch(async (e) => { console.error(e); await serverStop().catch(() => {}); process.exit(1); });
