'use strict';
// Test „Funkloch“ (ab v2.55, Prüfung „App voll offline“): node test/funkloch.js
// Funkloch = navigator.onLine bleibt true, der Server antwortet aber nicht (Playwright-Route ohne Antwort statt setOffline).
//  1. Check-in trägt im Funkloch binnen 6 s ein (auch mit wartender Änderung)          – ckAbgleich begrenzt syncNow auf die Frist
//  2. Scanner: Hinweis „später lesen“ nach ~4 s; Speichern vor dem Hinweis merkt vor     – readReceipt (NL_WART_MS) / saveScan
//  3. Netz zurück → die vorgemerkten Belege werden gelesen
//  4. einmal 502 auf /api/sample/limits hebt keine Vormerkung auf                       – nlLauf
//  5. Service Worker: neue Ortsliste fehlt, Netz weg/Funkloch → ältere Liste geliefert    – datenDatei (nicht beim PDF-Leser)
const { spawn } = require('child_process');
const http = require('http'); const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'funkloch-' + process.pid);
const PORT = 3981, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort';
const BILDER = process.env.BT_BILDER || ''; // Ordner für Bildschirmfotos (optional)
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined && !cond ? ' – ' + JSON.stringify(info) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const bis = async (f, ms = 15000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) return v; await warte(200); } };
const C = { n: 0 };
function claude() {
  const s = http.createServer((req, res) => { req.resume(); req.on('end', () => { C.n++; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ datum: null, betrag: 12.5, haendler: 'Testladen', text: 'TESTLADEN SUMME 12,50' }) }], stop_reason: 'end_turn' })); }); });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => { s.url = 'http://127.0.0.1:' + s.address().port; r(s); }));
}

async function swErsatz() {
  console.log('5. Service Worker: ältere Ortsliste als Ersatz');
  const speicher = new Map(), pfad = (k) => (typeof k === 'string' ? k : new URL(k.url).pathname);
  const cache = (n) => { if (!speicher.has(n)) speicher.set(n, new Map()); const m = speicher.get(n); return { match: async (k) => m.get(pfad(k)), put: async (k, r) => { m.set(pfad(k), r); }, keys: async () => [...m.keys()].map((k) => ({ url: 'http://x' + k })), delete: async (k) => m.delete(pfad(k)) }; };
  const caches = { open: async (n) => cache(n), keys: async () => [...speicher.keys()], delete: async (n) => speicher.delete(n) };
  const ev = {}; const self = { addEventListener: (t, f) => { ev[t] = f; }, clients: { claim: async () => {} }, skipWaiting: () => {}, navigator: { onLine: true } };
  const antwort = (t) => ({ ok: true, status: 200, redirected: false, type: 'basic', t, clone() { return this; } });
  let netz = 'aus'; const fetch = (rq) => netz === 'aus' ? Promise.reject(new TypeError('offline')) : netz === 'haengt' ? new Promise(() => {}) : Promise.resolve(antwort(typeof rq === 'string' ? rq : rq.url));
  new Function('self', 'caches', 'fetch', 'location', fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8'))(self, caches, fetch, { origin: 'http://x' });
  const d = await caches.open('bt-daten'); await d.put('/orte-aaaaaaaaaaaa.bin', antwort('orte-alt')); await d.put('/pdfjs-aaaaaaaaaaaa.json', antwort('pdf-alt'));
  const hol = async (u) => { let r = null; const w = []; ev.fetch({ request: { method: 'GET', url: 'http://x' + u, mode: 'cors' }, respondWith: (x) => { r = x; }, waitUntil: (x) => w.push(x) }); try { return { r: await Promise.race([r, new Promise((f) => setTimeout(() => f('Zeitlimit'), 8000))]), w }; } catch (e) { return { r: 'Fehler', w }; } };
  ok('Netz weg: neue Ortsliste fehlt → ältere geliefert', (await hol('/orte-bbbbbbbbbbbb.bin')).r.t === 'orte-alt');
  self.navigator.onLine = false; ok('navigator offline: sofort die ältere', (await hol('/orte-bbbbbbbbbbbb.bin')).r.t === 'orte-alt'); self.navigator.onLine = true;
  netz = 'haengt'; const t0 = Date.now(); const h = await hol('/orte-bbbbbbbbbbbb.bin');
  ok('Funkloch: nach höchstens ~5 s die ältere', h.r.t === 'orte-alt' && Date.now() - t0 < 6500, Date.now() - t0);
  netz = 'aus'; ok('PDF-Leser: kein Ersatz (Paket gehört zur Fassung)', (await hol('/pdfjs-bbbbbbbbbbbb.json')).r === 'Fehler');
  netz = 'an'; const n = await hol('/orte-bbbbbbbbbbbb.bin'); await Promise.all(n.w);
  const ks = [...speicher.get('bt-daten').keys()].sort();
  ok('mit Netz: neue geliefert und gespeichert, ältere erst danach gelöscht', n.r.t === 'http://x/orte-bbbbbbbbbbbb.bin' && JSON.stringify(ks) === JSON.stringify(['/orte-bbbbbbbbbbbb.bin', '/pdfjs-aaaaaaaaaaaa.json']), ks);
}

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  try { await swErsatz(); } catch (x) { fehler++; console.log('  ✗ Ausnahme: ' + (x && x.stack || x)); }
  const CS = await claude();
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
    WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: 'test-schluessel', CLAUDE_BASE: CS.url, KALENDER_ICS_URL: '', RENAULT_EMAIL: '', RENAULT_PASSWORD: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; srv.stdout.on('data', (d) => { out += d; }); srv.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 100 && !/läuft auf/.test(out); i++) await warte(100);
  let browser = null;
  try {
    const lr = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(lr.headers.get('set-cookie')).split(';')[0];
    browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', permissions: ['geolocation'], geolocation: { latitude: 48.1374, longitude: 11.5755 } });
    await ctx.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(URL0 + '/'); await p.waitForSelector('#app', { timeout: 20000 });
    const jahr = new Date().getFullYear(), jahre = [jahr, jahr + 1, 2026].filter((v, i, a) => a.indexOf(v) === i);
    await p.evaluate(async (js) => { const db = await window.claude.use('db'); for (const y of js) await db.collection('data/users/owner').doc(`y${y}-i`).set({ v: 1, info: { B15: { v: y } }, signature: null }); }, jahre);
    await p.reload(); await p.waitForSelector('#app');
    await bis(async () => (await p.evaluate(async () => (await (await caches.open('bt-daten')).keys()).length)) === 2, 40000);
    await p.evaluate(() => { RKApp.checkinMaxAlter = 0; return RKApp.ortsliste(); });
    // Funkloch an/aus: /api/* bekommt keine Antwort (navigator.onLine bleibt true)
    const haengt = (r) => { /* nie antworten */ };
    const funkloch = async (an) => { if (an) await ctx.route('**/api/**', haengt); else await ctx.unroute('**/api/**', haengt); };

    console.log('1. Check-in im Funkloch');
    await p.evaluate(() => window.BT_SHIM.syncNow()); await warte(300);
    await funkloch(true);
    let t0 = Date.now(); let r = await p.evaluate(() => RKApp.checkin()); let ms = Date.now() - t0;
    ok(`eingetragen ohne Warten auf den Server (${ms} ms)`, r === 'ok' && ms < 6000, { r, ms });
    ok('… ohne frischen Abgleich auf dem Gerät vorgemerkt (nicht mit altem Stand gesendet)', await p.evaluate(() => RKApp.ckOffenListe().length === 1));
    await funkloch(false); await p.evaluate(() => window.BT_SHIM.syncNow()); await bis(() => p.evaluate(() => window.BT_SHIM.state.online === true && !window.BT_SHIM.state.queue.length && !RKApp.ckOffenListe().length), 60000);
    ok('Netz zurück: Vormerkung freigegeben und gesendet', await p.evaluate(() => !RKApp.ckOffenListe().length && !window.BT_SHIM.state.queue.length));
    await ctx.setGeolocation({ latitude: 52.52, longitude: 13.405 });
    await funkloch(true);
    await p.evaluate(async () => { const db = await window.claude.use('db'); await db.collection('data/users/owner').doc('y2026-test').set({ v: 1, x: Date.now() }); });
    t0 = Date.now(); r = await p.evaluate(() => RKApp.checkin()); ms = Date.now() - t0;
    ok(`mit wartender Änderung ebenfalls ohne Warten (${ms} ms)`, r === 'ok' && ms < 6000, { r, ms });
    await funkloch(false);
    await bis(() => p.evaluate(() => window.BT_SHIM.state.online === true && !window.BT_SHIM.state.queue.length), 90000);

    console.log('2. Scanner im Funkloch');
    await p.evaluate(() => { RKApp.state.current = '2026'; RKApp.state.ui.month = 'Dezember'; RKApp.state.ui.tab = 'belege'; RKApp.state.ui.view = 'month'; RKApp.rebuild(); });
    const scanne = async (datum, vorHinweis) => {
      await p.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 900; c.height = 1200; const g = c.getContext('2d');
        g.fillStyle = '#2b2b2b'; g.fillRect(0, 0, 900, 1200); g.fillStyle = '#fff'; g.fillRect(200, 150, 500, 900);
        const b = await new Promise((f) => c.toBlob(f, 'image/jpeg', 0.9)); RKApp.openFiles([new File([b], 'beleg.jpg', { type: 'image/jpeg' })]);
      });
      await p.waitForSelector('#scan.open [data-next]', { timeout: 30000 }); await p.click('#scan.open [data-next]');
      const t = Date.now(); await p.waitForSelector('#scCats', { timeout: 30000 });
      let hinweis = null;
      if (vorHinweis) await warte(1000);
      else { await bis(async () => /später|Ohne Netz/.test(await p.textContent('#scRead').catch(() => '')), 15000); hinweis = Date.now() - t; if (BILDER) { await p.evaluate(() => document.querySelector('#scRead').scrollIntoView({ block: 'center' })); await p.waitForTimeout(250); await p.screenshot({ path: path.join(BILDER, 'scanner-funkloch.png') }); } }
      await p.click('#scCats [data-c="verpfl"]'); await p.fill('#scDate', datum); await p.waitForTimeout(150);
      await p.click('[data-save]'); await p.waitForSelector('.scanbox.done', { timeout: 30000 }); await p.click('.scanbox.done [data-list]');
      return { hinweis, rec: await p.evaluate((d) => Object.values(RKApp.state.years['2026'].receipts).find((x) => x.date === d), datum) };
    };
    await p.evaluate(() => window.BT_SHIM.syncNow()); await warte(300);
    await funkloch(true);
    const a = await scanne('2026-12-20', false);
    ok(`Hinweis „später lesen“ nach ${a.hinweis} ms (nicht erst nach 20 s)`, a.hinweis !== null && a.hinweis < 7000, a.hinweis);
    ok('nach dem Hinweis gespeichert → vorgemerkt', a.rec && a.rec.lesen && a.rec.lesen.st === 'offen', a.rec && a.rec.lesen);
    const b = await scanne('2026-12-19', true);
    ok('vor dem Hinweis gespeichert (Lesen lief noch) → vorgemerkt', b.rec && b.rec.lesen && b.rec.lesen.st === 'offen', b.rec && b.rec.lesen);

    console.log('3./4. Netz zurück, erste Antwort auf /api/sample/limits ist 502');
    let n502 = 0; const fehl = (rt) => { if (n502 < 1) { n502++; return rt.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad Gateway</html>' }); } return rt.continue(); };
    await ctx.route('**/api/sample/limits', fehl);
    await funkloch(false);
    await bis(() => n502 > 0, 90000);
    await warte(1000);
    const l = await p.evaluate((ids) => ids.map((id) => RKApp.state.years['2026'].receipts[id].lesen || null), [a.rec.id, b.rec.id]);
    ok('nach 502: Vormerkungen bleiben', n502 === 1 && l.every((x) => x && x.st === 'offen'), { n502, l });
    const gelesen = await bis(() => p.evaluate((ids) => ids.every((id) => { const x = RKApp.state.years['2026'].receipts[id]; return x.amt === 12.5 && !x.lesen; }), [a.rec.id, b.rec.id]), 90000);
    ok('danach automatisch gelesen (Betrag ergänzt, Vormerkung weg)', gelesen, await p.evaluate((ids) => ids.map((id) => { const x = RKApp.state.years['2026'].receipts[id]; return [x.amt, x.lesen]; }), [a.rec.id, b.rec.id]));
    await ctx.unroute('**/api/sample/limits', fehl);
    ok('keine Seitenfehler', !errs.length, errs);
  } catch (x) { fehler++; console.log('  ✗ Ausnahme: ' + (x && x.stack || x)); }
  finally {
    if (browser) await browser.close().catch(() => {});
    if (srv.exitCode === null && srv.signalCode === null) { srv.kill('SIGTERM'); await new Promise((f) => srv.on('exit', f)); }
    CS.close(); fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log(fehler ? `\n${fehler} Fehler` : '\nalles ok');
  process.exit(fehler ? 1 : 0);
})();
