'use strict';
// Test „voll offline“ (ab v2.55, Wunsch des Nutzers: „Die App soll voll offline funktionieren“): node test/offline.js
// Server mit lokalem Ordner und nachgebautem Claude (CLAUDE_BASE), Playwright im Handy-Format mit setOffline:
// Start ohne Netz, Beleg ohne Netz scannen → „wird gelesen, sobald online“ → Netz zurück → automatisch gelesen (nur leere Felder),
// Abweichung → „bitte prüfen“, kein Lesen auf einem fremden Gerät, „Nicht lesen“, km-Stand vormerken, Abmelden ohne Netz,
// Server-Einstellungen ohne Netz, PDF-Leser/Ortsliste überstehen ein Update des Service Workers.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'offline-' + process.pid);
const PORT = 3979, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort';
const BILDER = process.env.BT_BILDER || '';
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined && !cond ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const bis = async (f, ms = 15000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) return v; await warte(150); } };

// nachgebautes Claude (Anthropic Messages API): Antworten der Reihe nach aus C.antworten
const C = { n: 0, antworten: [], prompts: [] };
function claude() {
  const s = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      C.n++; let j = {}; try { j = JSON.parse(b); } catch (e) { /* egal */ }
      const t = ((j.messages || [])[0] || {}).content || []; C.prompts.push({ bilder: t.filter((x) => x.type === 'image').length, text: (t.find((x) => x.type === 'text') || {}).text || '', model: j.model });
      const a = C.antworten.shift() || { datum: null, betrag: null };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(a) }], stop_reason: 'end_turn' }));
    });
  });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => { s.url = 'http://127.0.0.1:' + s.address().port; r(s); }));
}

// Service Worker in Node mit nachgebautem Cache-Speicher: Update (activate) und neue Fassung einer Datendatei
async function swPruefen() {
  console.log('0. Service Worker: Datendateien überstehen ein Update');
  const speicher = new Map(), pfad = (k) => (typeof k === 'string' ? k : new URL(k.url).pathname);
  const cache = (n) => { if (!speicher.has(n)) speicher.set(n, new Map()); const m = speicher.get(n); return { match: async (k) => m.get(pfad(k)), put: async (k, r) => { m.set(pfad(k), r); }, keys: async () => [...m.keys()].map((k) => ({ url: 'http://x' + k })), delete: async (k) => m.delete(pfad(k)) }; };
  const caches = { open: async (n) => cache(n), keys: async () => [...speicher.keys()], delete: async (n) => speicher.delete(n), match: async () => undefined };
  const ev = {}; const self = { addEventListener: (t, f) => { ev[t] = f; }, clients: { claim: async () => {} }, skipWaiting: () => {}, navigator: { onLine: true } };
  const antwort = (t) => ({ ok: true, status: 200, redirected: false, type: 'basic', t, clone() { return this; } });
  let netz = true; const fetch = async (rq) => { if (!netz) throw new TypeError('offline'); return antwort(typeof rq === 'string' ? rq : rq.url); };
  new Function('self', 'caches', 'fetch', 'location', fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8'))(self, caches, fetch, { origin: 'http://x' });
  const SHELL = /const SHELL = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8'))[1];
  // vorher: alte Fassung (bis v2.54) hatte den PDF-Leser im SHELL-Speicher
  await (await caches.open('bt-shell-v53')).put('/pdfjs-aaaaaaaaaaaa.json', antwort('alt-pdf'));
  await (await caches.open('bt-shell-v53')).put('/', antwort('seite'));
  await (await caches.open(SHELL)).put('/', antwort('neu'));
  let w = null; ev.activate({ waitUntil: (x) => { w = x; } }); await w;
  ok('Update: alter Speicher gelöscht, PDF-Leser nach bt-daten übernommen', !speicher.has('bt-shell-v53') && speicher.has(SHELL) && !!speicher.get('bt-daten').get('/pdfjs-aaaaaaaaaaaa.json'), [...speicher.keys()]);
  await (await caches.open('bt-daten')).put('/orte-bbbbbbbbbbbb.bin', antwort('orte-alt'));
  const SHELL2 = SHELL.replace(/\d+$/, (n) => String(+n + 1)); await caches.open(SHELL2);
  w = null; ev.activate({ waitUntil: (x) => { w = x; } }); await w; // noch ein Update (SHELL2 ist nicht der eigene Name → wird gelöscht, bt-daten bleibt)
  ok('weiteres Update: bt-daten bleibt unverändert', speicher.get('bt-daten').size === 2, [...speicher.get('bt-daten').keys()]);
  // neue Fassung der Ortsliste geladen → alte Fassung gleicher Art gelöscht, PDF-Leser bleibt
  const warten = []; let r = null;
  ev.fetch({ request: { method: 'GET', url: 'http://x/orte-cccccccccccc.bin', mode: 'cors' }, respondWith: (x) => { r = x; }, waitUntil: (x) => warten.push(x) });
  await r; await Promise.all(warten);
  const d = [...speicher.get('bt-daten').keys()].sort();
  ok('neue Ortsliste gespeichert, alte gelöscht, PDF-Leser bleibt', JSON.stringify(d) === JSON.stringify(['/orte-cccccccccccc.bin', '/pdfjs-aaaaaaaaaaaa.json']), d);
  netz = false; r = null; ev.fetch({ request: { method: 'GET', url: 'http://x/orte-cccccccccccc.bin', mode: 'cors' }, respondWith: (x) => { r = x; }, waitUntil: () => {} });
  ok('danach aus dem Gerätespeicher (ohne Netz)', (await r).t === 'http://x/orte-cccccccccccc.bin');
}

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  try { await swPruefen(); } catch (x) { fehler++; console.log('  ✗ Ausnahme: ' + (x && x.stack || x)); }
  const CS = await claude();
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
    WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: 'test-schluessel', CLAUDE_BASE: CS.url, KALENDER_ICS_URL: '', RENAULT_EMAIL: '', RENAULT_PASSWORD: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => { out += d; process.stderr.write('[server] ' + d); });
  for (let i = 0; i < 100 && !/läuft auf/.test(out); i++) await warte(100);
  let browser = null;
  const ende = async () => { if (browser) await browser.close().catch(() => {}); if (srv.exitCode === null && srv.signalCode === null) { srv.kill('SIGTERM'); await new Promise((f) => srv.on('exit', f)); } CS.close(); fs.rmSync(TMP, { recursive: true, force: true }); };
  try {
    const lr = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(lr.headers.get('set-cookie')).split(';')[0];
    browser = await chromium.launch();
    const MOBIL = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE', timezoneId: 'Europe/Berlin' };
    const ctx = await browser.newContext(MOBIL);
    await ctx.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const p = await ctx.newPage(); const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(URL0 + '/'); await p.waitForSelector('#app', { timeout: 20000 });
    await p.evaluate(async () => { const db = await window.claude.use('db'); await db.collection('data/users/owner').doc('y2026-i').set({ v: 1, info: { B15: { v: 2026 } }, signature: null }); });
    await p.reload(); await p.waitForSelector('#app');
    await bis(() => p.evaluate(() => !!RKApp.state.years['2026']));
    await bis(() => p.evaluate(async () => !!navigator.serviceWorker.controller && !!(await caches.open('bt-daten').then((c) => c.keys())).length), 25000);
    const offline = async (an) => { await ctx.setOffline(an); await p.evaluate((a) => window.dispatchEvent(new Event(a ? 'offline' : 'online')), an); };

    console.log('1. Start ohne Netz');
    await offline(true);
    const t0 = Date.now(); await p.reload(); await p.waitForSelector('#app', { timeout: 15000 }); const ms = Date.now() - t0;
    ok(`App startet ohne Netz aus dem Gerätespeicher (${ms} ms)`, ms < 3000, ms);
    await bis(() => p.evaluate(() => !!RKApp.state.years['2026']));
    ok('Daten da, Anzeige „Offline“', await bis(() => p.evaluate(() => /Offline/.test((document.getElementById('btPill') || {}).textContent || ''))));

    console.log('2. Beleg ohne Netz scannen → später lesen');
    await p.evaluate(() => { RKApp.state.current = '2026'; RKApp.state.ui.month = 'Dezember'; RKApp.state.ui.tab = 'belege'; RKApp.state.ui.view = 'month'; RKApp.rebuild(); });
    // Foto eines Belegs (weißes Papier mit Text auf dunklem Grund), wie aus der Kamera
    const scanne = async () => {
      await p.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 900; c.height = 1200; const g = c.getContext('2d');
        g.fillStyle = '#2b2b2b'; g.fillRect(0, 0, 900, 1200); g.fillStyle = '#fff'; g.fillRect(200, 150, 500, 900);
        g.fillStyle = '#111'; g.font = '28px sans-serif'; ['TESTLADEN', 'Brot 2,50', 'Kaffee 10,00', 'SUMME 12,50 EUR', '20.12.2026'].forEach((t, i) => g.fillText(t, 240, 230 + i * 60));
        const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
        RKApp.openFiles([new File([b], 'beleg.jpg', { type: 'image/jpeg' })]);
      });
      await p.waitForSelector('#scan.open [data-next]', { timeout: 30000 });
      await p.click('#scan.open [data-next]');
      await p.waitForSelector('#scCats', { timeout: 30000 });
    };
    await scanne();
    const st1 = await bis(async () => { const t = await p.textContent('#scRead').catch(() => ''); return /Ohne Netz/.test(t) ? t : ''; }, 8000);
    ok('Scanner ohne Netz: Hinweis „wird automatisch gelesen, sobald wieder Netz da ist“ (ohne Warten)', /sobald wieder Netz da ist/.test(st1) && /Nicht nachlesen/.test(st1), st1);
    ok('… kein Leseversuch an Claude', C.n === 0, C.n);
    await p.click('#scCats [data-c="verpfl"]').catch(async () => { await p.click('#scCats .cat'); });
    await p.fill('#scDate', '2026-12-20'); await p.waitForTimeout(150);
    await p.click('[data-save]'); await p.waitForSelector('.scanbox.done', { timeout: 30000 });
    const rec1 = await p.evaluate(() => Object.values(RKApp.state.years['2026'].receipts).find((r) => r.date === '2026-12-20'));
    ok('Beleg ohne Betrag gespeichert und vorgemerkt (lesen.st = offen, dieses Gerät)', rec1 && !rec1.amt && rec1.lesen && rec1.lesen.st === 'offen' && !!rec1.lesen.dev, rec1 && rec1.lesen);
    await p.click('.scanbox.done [data-list]');
    await p.waitForSelector(`.rcard[data-rid="${rec1.id}"] .rlesen`, { timeout: 8000 });
    const karte1 = await p.textContent(`.rcard[data-rid="${rec1.id}"] .rlesen`);
    ok('Belegkarte zeigt „📖 wird gelesen, sobald online“ mit „Nicht lesen“', /wird gelesen, sobald online/.test(karte1) && /Nicht lesen/.test(karte1), karte1);
    // zweiter Beleg: Betrag selbst eingegeben (10,00) – Claude liest später 12,50 → bitte prüfen, nichts überschrieben
    await scanne();
    await bis(async () => /Ohne Netz/.test(await p.textContent('#scRead').catch(() => '')), 8000);
    await p.click('#scCats [data-c="verpfl"]').catch(async () => { await p.click('#scCats .cat'); });
    await p.fill('#scDate', '2026-12-19'); await p.fill('#scAmt', '10,00'); await p.waitForTimeout(150);
    await p.click('[data-save]'); await p.waitForSelector('.scanbox.done', { timeout: 30000 });
    await p.click('.scanbox.done [data-list]');
    const rec2 = await p.evaluate(() => Object.values(RKApp.state.years['2026'].receipts).find((r) => r.date === '2026-12-19'));
    ok('zweiter Beleg mit eigenem Betrag ebenfalls vorgemerkt', rec2 && rec2.amt === 10 && rec2.lesen && rec2.lesen.st === 'offen', rec2);
    // dritter Beleg: vorgemerkt, dann „Nicht lesen“
    await scanne();
    await bis(async () => /Ohne Netz/.test(await p.textContent('#scRead').catch(() => '')), 8000);
    await p.click('#scCats [data-c="sonst"]').catch(async () => { await p.click('#scCats .cat'); });
    await p.fill('#scDate', '2026-12-18'); await p.waitForTimeout(150);
    await p.click('[data-save]'); await p.waitForSelector('.scanbox.done', { timeout: 30000 });
    await p.click('.scanbox.done [data-list]');
    const rec3 = await p.evaluate(() => Object.values(RKApp.state.years['2026'].receipts).find((r) => r.date === '2026-12-18'));
    await p.waitForSelector(`.rcard[data-rid="${rec3.id}"] [data-nl-weg]`, { timeout: 8000 });
    if (BILDER) { await p.evaluate((id) => document.querySelector(`.rcard[data-rid="${id}"]`).scrollIntoView({ block: 'center' }), rec1.id); await p.waitForTimeout(200); await p.screenshot({ path: path.join(BILDER, 'beleg-wird-gelesen.png') }); }
    await p.click(`.rcard[data-rid="${rec3.id}"] [data-nl-weg]`);
    ok('„Nicht lesen“ hebt die Vormerkung auf (übrige Angaben bleiben)', await bis(() => p.evaluate((id) => { const r = RKApp.state.years['2026'].receipts[id]; return r && !r.lesen && r.date === '2026-12-18'; }, rec3.id)));

    // fremdes Gerät (online) liest die Belege nicht – nur das Gerät, das sie gescannt hat
    await bis(async () => true, 1);
    const ctxB = await browser.newContext(MOBIL);
    await ctxB.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    // Stand von Gerät A auf den Server bringen, ohne A online zu nehmen: Warteschlange von A direkt senden
    const qA = await p.evaluate(() => window.BT_SHIM.state.queue.map((o) => ({ op: o.op, id: o.id, data: o.data })));
    await fetch(URL0 + '/api/ops', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ ops: qA }) });
    const pB = await ctxB.newPage(); pB.on('pageerror', (e) => errs.push(e.message));
    await pB.goto(URL0 + '/'); await pB.waitForSelector('#app', { timeout: 20000 });
    await bis(() => pB.evaluate((id) => { const r = ((RKApp.state.years['2026'] || {}).receipts || {})[id]; return r && r.lesen; }, rec1.id));
    const nB = await pB.evaluate(() => RKApp.nlLauf());
    ok('anderes Gerät liest den vorgemerkten Beleg nicht (kein doppeltes Lesen)', nB === 'leer' && C.n === 0, [nB, C.n]);
    await pB.evaluate(() => { RKApp.state.current = '2026'; RKApp.state.ui.month = 'Dezember'; RKApp.state.ui.tab = 'belege'; RKApp.state.ui.view = 'month'; RKApp.rebuild(); });
    const kB = await pB.textContent(`.rcard[data-rid="${rec1.id}"] .rlesen`).catch(() => '');
    ok('… zeigt aber „wird gelesen, sobald online (auf dem Gerät, das ihn gescannt hat)“', /sobald online/.test(kB) && /Gerät, das ihn gescannt hat/.test(kB), kB);
    await ctxB.close();

    console.log('3. Netz zurück → automatisch gelesen');
    C.antworten.push({ datum: '2026-12-20', betrag: 12.5, haendler: 'Testladen', ort: null, kategorie: 'verpfl', papier: '80mm', drehung: 0, belegnr: null, positionen_summe: 12.5, bezahlt: 12.5, text: 'TESTLADEN\nBrot 2,50\nKaffee 10,00\nSUMME 12,50 EUR' });
    C.antworten.push({ datum: '2026-12-19', betrag: 12.5, haendler: 'Testladen', kategorie: 'verpfl', text: 'TESTLADEN\nSUMME 12,50 EUR' });
    // Fund der Prüfung v2.55: ein kurzer Serverfehler (503 beim Aufwachen/Deploy/Neustart) hebt die Vormerkungen nicht auf
    let n503 = 0;
    await p.route('**/api/sample/limits', (r) => (n503++ < 1 ? r.fulfill({ status: 503, contentType: 'text/html', body: '<html>Service Unavailable</html>' }) : r.continue()));
    await ctx.setOffline(false); // ohne 'online'-Ereignis: netzWacht soll hier nicht dazwischenkommen
    await bis(() => p.evaluate(() => window.BT_SHIM.syncNow().then(() => window.BT_SHIM.state.online === true)), 10000);
    const n503r = await p.evaluate(() => RKApp.nlLauf());
    const vorm = await p.evaluate((ids) => ids.map((id) => (RKApp.state.years['2026'].receipts[id].lesen || {}).st), [rec1.id, rec2.id]);
    ok('kurzer Serverfehler (503) → Vormerkungen bleiben, später erneut', n503r === 'spaeter' && vorm.every((x) => x === 'offen') && C.n === 0, [n503r, vorm, C.n]);
    await p.unroute('**/api/sample/limits');
    await offline(false);
    const fertig1 = await bis(() => p.evaluate((id) => { const r = RKApp.state.years['2026'].receipts[id]; return r && !r.lesen ? r : null; }, rec1.id), 45000);
    ok('vorgemerkter Beleg automatisch gelesen (ohne Klick)', !!fertig1 && C.n >= 1, [C.n, fertig1 && fertig1.lesen]);
    ok('… gleiches Lesen wie im Scanner (Belegprompt, schnelles Modell, Bild)', C.prompts[0] && /Reisekostenabrechnung des Jahres 2026/.test(C.prompts[0].text) && C.prompts[0].bilder >= 1 && /sonnet/.test(C.prompts[0].model), C.prompts[0] && { b: C.prompts[0].bilder, m: C.prompts[0].model });
    ok('… leere Felder ergänzt: Betrag 12,50, Händler, Belegtext', fertig1 && fertig1.amt === 12.5 && /Testladen/.test(fertig1.vendor) && /SUMME 12,50/.test(fertig1.txt || ''), fertig1);
    const zelle = await p.evaluate((r) => RKApp.wb.value(r.sheet, r.ap.ref), fertig1);
    ok('… Betrag in der Tabelle gebucht (Verpflegung am 20.12.)', zelle === 12.5, zelle);
    const fertig2 = await bis(() => p.evaluate((id) => { const r = RKApp.state.years['2026'].receipts[id]; return r && r.lesen && r.lesen.st === 'pruefen' ? r : null; }, rec2.id), 30000);
    ok('Abweichung (gelesen 12,50 €, eingetragen 10,00 €) → „bitte prüfen“, eigener Betrag bleibt', fertig2 && fertig2.amt === 10 && /12,50/.test(fertig2.lesen.msg) && /10,00/.test(fertig2.lesen.msg), fertig2 && [fertig2.amt, fertig2.lesen]);
    await p.evaluate(() => RKApp.render());
    const k2 = await p.textContent(`.rcard[data-rid="${rec2.id}"] .rlesen`).catch(() => '');
    ok('… Belegkarte zeigt „⚠ Bitte prüfen“ mit „OK“', /Bitte prüfen/.test(k2) && /OK/.test(k2), k2);
    await p.click(`.rcard[data-rid="${rec2.id}"] [data-nl-ok]`);
    ok('… „OK“ entfernt den Hinweis', await bis(() => p.evaluate((id) => !RKApp.state.years['2026'].receipts[id].lesen, rec2.id)));
    ok('dritter Beleg (Nicht lesen) nicht gelesen', C.n === 2, C.n);
    const srvR = await bis(async () => { await p.evaluate(() => window.BT_SHIM.syncNow()); const j = await (await fetch(URL0 + '/api/sync', { headers: { Cookie: cookie } })).json(); const d = j.docs.find((x) => x.id === 'y2026-b-' + rec1.id); return d && d.data && d.data.b && d.data.b.amt === 12.5 && !d.data.b.lesen ? d.data.b : null; });
    ok('gelesener Beleg auf dem Server (ohne Vormerkung)', !!srvR);

    console.log('4. km-Stand, Abmelden, Einstellungen ohne Netz');
    await p.evaluate(() => { RKApp.state.ui.tab = 'kfz'; RKApp.render(); });
    await p.waitForSelector('#btnKm', { timeout: 8000 });
    await offline(true);
    await p.click('#btnKm');
    ok('km-Stand ohne Netz → vorgemerkt (Knopf „⏳ km-Stand vorgemerkt“, Hinweis)', !!(await bis(async () => /vorgemerkt/.test(await p.textContent('#btnKm')) && /sobald wieder Netz/.test(await p.textContent('#toast')))) && !!(await p.evaluate(() => RKApp.kmVor())), [await p.textContent('#btnKm'), await p.textContent('#toast')]);
    await p.evaluate(() => window.btSrvEinst());
    ok('Server-Einstellungen ohne Netz → Hinweis statt Fenster', /brauchen Netz/.test(await p.textContent('#toast')) && await p.evaluate(() => document.querySelector('#modal').classList.contains('hidden')), await p.textContent('#toast'));
    await p.goto(URL0 + '/logout').catch(() => {});
    ok('Abmelden ohne Netz → verständliche Seite statt Fehlerseite', /Abmelden braucht Netz/.test(await p.textContent('body').catch(() => '')), await p.textContent('body').catch(() => ''));
    await p.click('text=Zurück zur App'); await p.waitForSelector('#app', { timeout: 15000 });
    ok('… App bleibt angemeldet und startet ohne Netz', await bis(() => p.evaluate(() => !!RKApp.state.years['2026'])));
    await offline(false);
    const kmT = await bis(async () => { const t = await p.textContent('#toast'); return /Vorgemerkter|km-Stand/.test(t) && !(await p.evaluate(() => RKApp.kmVor())) ? t : ''; }, 45000);
    ok('Netz zurück → vorgemerkter km-Stand automatisch abgefragt, Vormerkung erledigt', !!kmT, [kmT, await p.evaluate(() => RKApp.kmVor())]);

    console.log('5. PDF-Leser und Ortsliste dauerhaft im Gerät (bt-daten)');
    const vor = await p.evaluate(async () => (await (await caches.open('bt-daten')).keys()).map((r) => new URL(r.url).pathname).sort());
    ok('bt-daten enthält PDF-Leser und Ortsliste', vor.some((x) => /^\/pdfjs-[0-9a-f]{12}\.json$/.test(x)) && vor.some((x) => /^\/orte-[0-9a-f]{12}\.bin$/.test(x)), vor);

    console.log('6. Lesen auf dem Server nicht eingerichtet (kein API-Schlüssel) → Vormerkung aufgehoben');
    await p.evaluate((id) => { const r = RKApp.state.years['2026'].receipts[id]; RKApp.state.years['2026'].receipts[id] = Object.assign({}, r, { lesen: { st: 'offen', dev: localStorage.getItem('bt-geraet'), at: new Date().toISOString() } }); }, rec3.id);
    await p.route('**/api/sample/limits', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ images: null }) }));
    const nAus = await p.evaluate(() => RKApp.nlLauf());
    ok('kein Schlüssel ({ images: null }) → „aus“, Vormerkung aufgehoben, Hinweis', nAus === 'aus' && await p.evaluate((id) => !RKApp.state.years['2026'].receipts[id].lesen, rec3.id) && /nicht automatisch gelesen/.test(await p.textContent('#toast')), [nAus, await p.textContent('#toast')]);
    await p.unroute('**/api/sample/limits');
    ok('keine Fehler in der Seite', errs.length === 0, errs);
  } catch (x) { fehler++; console.log('  ✗ Ausnahme: ' + (x && x.stack || x)); }
  await ende();
  console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen` : '\nAlle Offline-Prüfungen bestanden');
  process.exit(fehler ? 1 : 0);
})();
