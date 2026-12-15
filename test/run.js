'use strict';
// Gesamttest: node test/run.js   (braucht Playwright mit Chromium)
// Startet einen nachgebauten Renault-Server und leoBerTravelex mit lokalem Speicher, dann zwei „Geräte“ im Browser.
const { spawn } = require('child_process');
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');
const mock = require('./renault-mock');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'lauf-' + process.pid);
const PORT = 3960, RPORT = 3961, URL0 = 'http://127.0.0.1:' + PORT;
const PW = 'test-passwort';
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
async function bis(fn, ms = 15000, step = 200) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await warte(step); } }

let srv = null;
function serverStart(extra = {}) {
  return new Promise((resolve, reject) => {
    srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
      RENAULT_EMAIL: 'a@b.de', RENAULT_PASSWORD: 'rn-pw', RENAULT_GIGYA_URL: 'http://127.0.0.1:' + RPORT, RENAULT_KAMEREON_URL: 'http://127.0.0.1:' + RPORT, RENAULT_TAKT_MS: '400',
      WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '' }, extra), stdio: ['ignore', 'pipe', 'pipe'] });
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
async function tippe(p, ref, text) { await p.click(`input[data-ref="${ref}"]`); await p.keyboard.press('Control+A'); await p.keyboard.type(text); await p.keyboard.press('Tab'); }

(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  const R = await mock.start(RPORT);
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
  ok('App geladen (Logo v1.x)', /v1\.\d+/.test(await A.p.textContent('.brand .ver')));
  // Jahr 2026 anlegen wie in der App (über die Brücke)
  await A.p.evaluate(async () => { const db = await window.claude.use('db'); await db.collection('data/users/owner').doc('y2026-i').set({ v: 1, info: { B15: { v: 2026 } }, signature: null }); });
  await A.p.reload(); await A.p.waitForSelector('#app');
  await bis(() => A.p.evaluate(() => RKApp.state.current === '2026'));
  ok('Jahr 2026 da', await A.p.evaluate(() => RKApp.state.current === '2026'));
  await A.p.evaluate(() => { RKApp.state.ui.month = 'Dezember'; }); await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  await A.p.waitForSelector('input[data-ref="C13"]');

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
  await A.p.waitForSelector('input[data-ref="C15"]', { timeout: 20000 });
  ok('App startet ohne Netz mit den Daten', (await zelle(A.p, 'Dezember', 'C13') || {}).v === 'München - Augsburg');
  await tippe(A.p, 'C15', 'Offline-Eintrag Kempten');
  if (process.env.DBG) { await warte(1500); console.log('DBG', await A.p.evaluate(() => JSON.stringify({ m: RKApp.state.ui.month, q: BT_SHIM.state.queue, on: BT_SHIM.state.online, saved: document.getElementById('saved').textContent, c15: (RKApp.state.years['2026'].months.Dezember || {}).C15 }))); }
  const pill = await bis(async () => { const t = await A.p.textContent('#btPill').catch(() => ''); return /warten/.test(t) ? t : ''; }, 25000);
  ok('Anzeige „Offline · Änderungen warten“', /warten/.test(pill), pill);
  await A.p.reload(); await A.p.waitForSelector('#app'); await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  await A.p.waitForSelector('input[data-ref="C15"]');
  ok('Offline-Änderung übersteht Neuladen', (await zelle(A.p, 'Dezember', 'C15') || {}).v === 'Offline-Eintrag Kempten');
  // sofort nach dem Tippen neu laden (wie App wegwischen am iPhone)
  await tippe(A.p, 'C19', 'Sofort weg');
  await A.p.reload(); await A.p.waitForSelector('#app'); await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  await A.p.waitForSelector('input[data-ref="C19"]');
  ok('Eingabe direkt vor dem Schließen bleibt erhalten', (await zelle(A.p, 'Dezember', 'C19') || {}).v === 'Sofort weg', await zelle(A.p, 'Dezember', 'C19'));
  // währenddessen Gerät B online
  await tippe(B.p, 'C17', 'Von Gerät B');
  await bis(() => { const d = dbDatei('y2026'); return d && d['y2026-m12'].ov.C17; }, 10000);
  await A.ctx.setOffline(false);
  await A.p.evaluate(() => window.dispatchEvent(new Event('online')));
  const beide = await bis(() => { const d = dbDatei('y2026'); const o = d && d['y2026-m12'].ov; return o && o.C15 && o.C17 && o.C19 ? o : null; }, 20000);
  ok('nach dem Wiederverbinden: Offline-Einträge hochgeladen, nichts verloren', !!beide && beide.C13.v === 'München - Augsburg' && beide.C15.v === 'Offline-Eintrag Kempten' && beide.C17.v === 'Von Gerät B' && beide.C19.v === 'Sofort weg');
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
  // offline aufgenommenes Bild wird nachgeladen
  await A.ctx.setOffline(true);
  await A.p.evaluate(async (u) => { const db = await window.claude.use('db'); await db.collection('data/users/owner/lists/belege').doc('bel0002').set({ v: 1, img: u }); }, bild);
  await warte(800);
  ok('offline: Bild noch nicht auf dem Server', !fs.existsSync(path.join(TMP, 'daten', 'belege', 'bel0002')));
  await A.ctx.setOffline(false); await A.p.evaluate(() => window.dispatchEvent(new Event('online')));
  ok('nach dem Wiederverbinden hochgeladen', await bis(() => fs.existsSync(path.join(TMP, 'daten', 'belege', 'bel0002')), 30000));
  await A.p.evaluate(async () => { const db = await window.claude.use('db'); await db.collection('data/users/owner/lists/belege').doc('bel0002').delete(); });
  ok('Bild löschen löscht auf dem Server', await bis(() => !fs.existsSync(path.join(TMP, 'daten', 'belege', 'bel0002')), 15000));

  // ---------- 5. km-Stand ----------
  console.log('5. km-Stand vom Renault');
  await serverStop();
  await serverStart({ BT_JETZT: '2026-12-15T04:03:00Z' }); // 05:03 deutsche Zeit
  let odo = await bis(() => { const d = dbDatei('odo'); return d && d['odo-2026-12'] && d['odo-2026-12'].d['15'] && d['odo-2026-12'].d['15'].s; }, 15000);
  ok('05:00 → Tacho Anfang 15.12. gelesen', odo && odo.km === 12345 && odo.src === 'renault', odo);
  const st = (dbDatei('odo') || {})['odo-status'];
  ok('Status für die App', st && st.ok && /12\.345 km/.test(st.msg), st && st.msg);
  const logins1 = R.st.logins;
  await serverStop(); R.st.km = 12460;
  await serverStart({ BT_JETZT: '2026-12-15T22:59:10Z' }); // 23:59 deutsche Zeit
  odo = await bis(() => { const d = dbDatei('odo'); return d && d['odo-2026-12'].d['15'].e; }, 15000);
  ok('23:59 → Tacho Ende 15.12. gelesen', odo && odo.km === 12460, odo);
  ok('gemerkte Anmeldung wiederverwendet (keine neue Anmeldung)', R.st.logins === logins1, R.st.logins + ' Anmeldungen');
  ok('Anfang blieb erhalten', (dbDatei('odo')['odo-2026-12'].d['15'].s || {}).km === 12345);
  // App übernimmt: 115 km am 15.12.
  await anmelden(A.p); await A.p.click('.mbtn[data-m="Dezember"]').catch(() => {});
  const km = await bis(async () => A.p.evaluate(() => { const m = RKApp.state.years['2026'].months.Dezember || {}; const r = 5 + 2 * 24; return m['X' + r] && m['X' + r].v; }), 20000);
  ok('App trägt 115 km am 15.12. ein (X53)', km === 115, km);
  // eigene Eingabe von Hand wird nicht überschrieben (16.12. morgens)
  await A.p.evaluate(async () => { const db = await window.claude.use('db'); await db.collection('data/users/owner').doc('odo-2026-12').update({ d: { 16: { s: { km: 12470, at: new Date().toISOString(), src: 'hand' } } } }); });
  await bis(() => ((dbDatei('odo')['odo-2026-12'].d['16'] || {}).s || {}).src === 'hand', 10000);
  await serverStop(); R.st.km = 12999;
  await serverStart({ BT_JETZT: '2026-12-16T04:01:00Z' });
  await warte(2500);
  ok('Handeingabe 16.12. bleibt', dbDatei('odo')['odo-2026-12'].d['16'].s.km === 12470);
  // abgelaufene Anmeldung → einmal neu anmelden
  R.st.tokenOk = false;
  r = await A.p.evaluate(async () => (await fetch('/api/renault/test', { method: 'POST' })).json());
  ok('abgelaufenes Token: neu angemeldet und gelesen', r.ok && r.km === 12999, r);
  // falsches Passwort → Meldung, kein Dauerversuch
  await serverStop(); R.st.password = 'neu'; const l0 = R.st.logins; R.st.tokenOk = false;
  await serverStart({ BT_JETZT: '2026-12-16T22:59:30Z' });
  await warte(3000);
  const st2 = (dbDatei('odo') || {})['odo-status'];
  ok('falsches Passwort: verständliche Meldung', st2 && !st2.ok && /Passwort falsch/.test(st2.msg), st2 && st2.msg);
  ok('falsches Passwort: keine Dauerschleife', R.st.logins - l0 <= 1, (R.st.logins - l0) + ' Versuche');
  R.st.password = 'rn-pw';

  // ---------- 6. Abmelden ----------
  console.log('6. Sonstiges');
  r = await A.p.evaluate(async () => (await fetch('/api/sample/limits')).json());
  ok('ohne Anthropic-Schlüssel: Belege lesen sauber abgeschaltet', r.images === null);
  await A.p.goto(URL0 + '/logout'); ok('Abmelden → Anmeldeseite', /\/login/.test(A.p.url()));

  const errs = [...A.p.errs, ...B.p.errs];
  ok('keine Fehler in der Seite', !errs.length, errs.slice(0, 5));
  await browser.close(); await serverStop(); R.srv.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen` : '\nAlle Prüfungen bestanden');
  process.exit(fehler ? 1 : 0);
})().catch(async (e) => { console.error(e); await serverStop().catch(() => {}); process.exit(1); });
