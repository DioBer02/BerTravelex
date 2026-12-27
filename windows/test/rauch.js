'use strict';
// Rauchtest des Windows-Programms unter Linux (xvfb): npm run rauch (im Ordner windows/)
// Erstes Mal: Einrichtung (Ordner, Renault über den nachgebauten Server), App lädt, Stammdaten-Knopf, km-Stand, Wechsel auf Ford
// (Anmeldung im Fenster gegen eine nachgebaute Ford-Schnittstelle),
// Beenden mit Sperre aufräumen; zweiter Start ohne Einrichtung; Sperre eines anderen PCs wird gemeldet.
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron } = require('playwright');
const mock = require('../../test/renault-mock');
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-rauch-ud-'));
  const ORDNER = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-rauch-daten-'));
  // Profil und Datenordner auch nach einem Fehlschlag wegräumen (beide Wege enden in process.exit)
  process.on('exit', () => { for (const d of [UD, ORDNER]) try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* egal */ } });
  const RPORT = 40000 + Math.floor(Math.random() * 900);
  const R = await mock.start(RPORT);
  const env = Object.assign({}, process.env, { BT_USERDATA: UD, RENAULT_GIGYA_URL: 'http://127.0.0.1:' + RPORT, RENAULT_KAMEREON_URL: 'http://127.0.0.1:' + RPORT, RENAULT_TAKT_MS: '400', BT_WARTE_MS: '500' });
  const starten = () => _electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..', 'main.js'), '--test'], env });
  const fehler = [];
  const fenster = async (app, re) => { for (let i = 0; i < 100; i++) { for (const w of app.windows()) if (re.test(w.url())) return w; await warte(200); } throw new Error('Fenster fehlt: ' + re); };

  // nachgebaute Nextcloud: WebDAV nur unter /remote.php/dav/files/<benutzer>, die Startseite antwortet 405
  const DAV = require('http').createServer((req, res) => {
    const ok = req.headers.authorization === 'Basic ' + Buffer.from('nutzer@firma.test:geheim').toString('base64');
    if (!req.url.startsWith('/remote.php/dav/files/nutzer%40firma.test')) { res.writeHead(405); return res.end(); }
    if (!ok) { res.writeHead(401); return res.end(); }
    res.writeHead(req.method === 'PROPFIND' ? 207 : 201, { 'Content-Type': 'application/xml' }); res.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>');
  });
  await new Promise((r) => DAV.listen(0, '127.0.0.1', r));
  // nachgebaute Ford-Schnittstelle (Browser-Anmeldung mit Weiterleitung auf den localhost-Rückruf, Token, Telemetrie)
  const FORD = { tausch: 0, abrufe: 0 };
  const FS = require('http').createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/fcon-public/v1/auth/init') {
      FORD.redirect = u.searchParams.get('redirect_uri');
      res.writeHead(302, { Location: FORD.redirect + '?code=ford-code&state=' + encodeURIComponent(u.searchParams.get('state')) }); return res.end();
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      let b = ''; req.on('data', (d) => { b += d; }); return req.on('end', () => {
        const q = new URLSearchParams(b); FORD.tausch++;
        const ok = q.get('client_id') === 'ford-id' && q.get('client_secret') === 'ford-geheim' && (q.get('code') === 'ford-code' ? !!q.get('code_verifier') : q.get('grant_type') === 'refresh_token');
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(ok ? { access_token: 'ford-at', refresh_token: 'ford-rt' + FORD.tausch, expires_in: 1800 } : { error: 'invalid_grant' }));
      });
    }
    if (u.pathname === '/fcon-query/v1/telemetry' && req.headers.authorization === 'Bearer ford-at') {
      FORD.abrufe++; res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ metrics: { odometer: { value: 23456.7, updateTime: new Date().toISOString() } } }));
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => FS.listen(0, '127.0.0.1', r));
  env.FORD_API_URL = 'http://127.0.0.1:' + FS.address().port; env.FORD_TOKEN_URL = env.FORD_API_URL + '/token';
  const DAVURL = 'http://127.0.0.1:' + DAV.address().port;
  // ---------- 1. erster Start: Einrichtung
  let app = await starten();
  const einst = await fenster(app, /einstellungen\.html/);
  einst.on('pageerror', (e) => fehler.push('einst: ' + e.message));
  await einst.waitForSelector('#willk:not([hidden])');
  const st = await fenster(app, /status\.html/);
  assert.ok(await st.isVisible('#einrichten'), 'Statusseite zeigt Einrichtung');
  await einst.check('input[name=art][value=ordner]');
  await einst.evaluate((p) => { const o = document.getElementById('ordner'); o.dataset.pfad = p; o.textContent = p; }, ORDNER);
  await einst.click('#sTest');
  await einst.waitForSelector('#sMsg.ok', { timeout: 10000 });
  console.log('Speicher prüfen ✓', await einst.textContent('#sMsg'));
  await einst.fill('#rmail', 'a@b.de');
  await einst.fill('#rpw', 'falsch');
  await einst.click('#rTest'); await einst.waitForSelector('#rMsg.no', { timeout: 20000 });
  assert.ok(/falsch/.test(await einst.textContent('#rMsg')), 'falsches Passwort gemeldet: ' + await einst.textContent('#rMsg'));
  await einst.fill('#rpw', 'rn-pw');
  await einst.click('#rTest'); await einst.waitForSelector('#rMsg.ok', { timeout: 20000 });
  assert.ok(/12\.345/.test(await einst.textContent('#rMsg')), await einst.textContent('#rMsg'));
  console.log('Renault prüfen ✓', await einst.textContent('#rMsg'));
  await einst.click('#speichern');
  // App lädt im Hauptfenster
  let seite = await fenster(app, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  seite.on('pageerror', (e) => fehler.push('app: ' + e.message));
  await seite.waitForSelector('#app', { timeout: 60000 });
  await seite.waitForSelector('.brand .ver', { timeout: 30000 });
  console.log('App geladen ✓', await seite.textContent('.brand .ver'), seite.url());
  const cfg = JSON.parse(fs.readFileSync(path.join(UD, 'einstellungen.json'), 'utf8'));
  assert.ok(cfg.geheim.renault && cfg.geheim.app && !JSON.stringify(cfg).includes('rn-pw'), 'Passwort nicht im Klartext');
  assert.strictEqual(cfg.speicher.art, 'ordner');
  assert.ok(fs.existsSync(path.join(ORDNER, 'leoBerTravelex', 'programm-sperre.json')), 'Sperre geschrieben');
  assert.strictEqual(await seite.evaluate(() => typeof window.btDesktop.einstellungen), 'function');
  // Statusabfrage: Desktop-Kennung, Renault eingerichtet
  const me = await seite.evaluate(() => fetch('/api/me').then((r) => r.json()));
  assert.ok(me.desktop === true && me.renault.configured === true && me.storage === 'local', JSON.stringify(me));
  // Stammdaten: Knopf Programm-Einstellungen (falls ein Jahr angelegt ist)
  // km-Stand per Knopf über den lokalen Server (nachgebauter Renault)
  const km = await seite.evaluate(() => window.BT_SHIM.kmJetzt());
  assert.ok(km && km.ok, 'km-Stand: ' + JSON.stringify(km));
  console.log('km-Stand per Knopf ✓', JSON.stringify(km).slice(0, 120));
  // WebDAV-Adresse: nur die Startadresse eingetragen → Nextcloud-Pfad wird gefunden; falsches Passwort / kein WebDAV verständlich gemeldet
  const gef = await app.evaluate((_e, u) => global.btTest.webdavFinden(u, 'nutzer@firma.test', 'geheim'), DAVURL);
  assert.strictEqual(gef, DAVURL + '/remote.php/dav/files/nutzer%40firma.test');
  const falsch = await app.evaluate((_e, u) => global.btTest.webdavFinden(u, 'nutzer@firma.test', 'nein').catch((x) => x.message), DAVURL);
  assert.ok(/Passwort falsch/.test(falsch), falsch);
  const keins = await app.evaluate((_e, u) => global.btTest.webdavFinden(u + '/irgendwo', 'nutzer@firma.test', 'geheim').catch((x) => x.message), DAVURL);
  assert.ok(/kein WebDAV-Zugang \(Antwort 405\)/.test(keins), keins);
  console.log('WebDAV-Adresse ergänzt, Fehler verständlich ✓');
  // Jahr anlegen (wie test/run.js), dann Stammdaten
  console.log('Jahr anlegen …');
  seite.evaluate(() => RKApp.newYear(2026)).catch(() => {}); await seite.click('.mact [data-y]', { timeout: 10000 }).catch((e) => console.log('kein Jahr-Dialog', e.message.split('\n')[0]));
  await seite.waitForSelector('.in[data-ref="C13"]', { timeout: 20000 }).catch(() => {});
  if (process.env.BT_SHOT) await seite.screenshot({ path: process.env.BT_SHOT });
  if (await seite.$('#btnInfo')) {
    if (await seite.evaluate(() => RKApp.state.ui.view) !== 'info') await seite.click('#btnInfo').catch(() => {});
    if (await seite.waitForSelector('#pcEinstAuf', { timeout: 5000 }).catch(() => null)) {
      // Einstellungsfenster ist nach dem Speichern zu; der Knopf öffnet es wieder
      for (let i = 0; i < 20 && await app.evaluate(() => !!global.btTest.einst()); i++) await warte(200);
      await seite.click('#pcEinstAuf');
      const e2 = await fenster(app, /einstellungen\.html/);
      await e2.waitForSelector('#rpwG:not([hidden])');
      assert.strictEqual(await e2.inputValue('#rpw'), '', 'Passwortfeld bleibt leer');
      if (process.env.BT_SHOT) await e2.screenshot({ path: process.env.BT_SHOT.replace(/\.png$/, '-einst.png'), fullPage: true });
      await e2.close();
      console.log('Knopf „Programm-Einstellungen“ ✓');
    } else console.log('(Stammdaten ohne angelegtes Jahr – Knopf nicht geprüft)');
  }
  // Hersteller wechseln: Ford mit Anmeldung im Fenster (Weiterleitung wird abgefangen), Probe-Abruf, Speichern → Server mit Ford
  for (let i = 0; i < 20 && await app.evaluate(() => !!global.btTest.einst()); i++) await warte(200);
  await app.evaluate(() => global.btTest.einstellungenOeffnen());
  const e3 = await fenster(app, /einstellungen\.html/);
  e3.on('pageerror', (e) => fehler.push('einst: ' + e.message));
  await e3.waitForSelector('#marke option[value=ford]', { state: 'attached' });
  await e3.selectOption('#marke', 'ford');
  assert.ok(await e3.isVisible('#cid') && await e3.isVisible('#csec') && await e3.isHidden('#rmail') && await e3.isVisible('#anm'), 'Ford-Felder');
  assert.ok(/^http:\/\/localhost:\d+\/fahrzeug\/rueckruf$/.test(await e3.inputValue('#rueck')), 'Redirect-URL angezeigt');
  await e3.click('#anm'); await e3.waitForSelector('#rMsg.no', { timeout: 10000 });
  assert.ok(/Client-ID/.test(await e3.textContent('#rMsg')), await e3.textContent('#rMsg'));
  await e3.fill('#cid', 'ford-id'); await e3.fill('#csec', 'ford-geheim');
  await e3.click('#anm'); await e3.waitForSelector('#rMsg.ok', { timeout: 30000 });
  assert.ok(/23\.457/.test(await e3.textContent('#rMsg')), await e3.textContent('#rMsg'));
  assert.strictEqual(FORD.redirect, await e3.inputValue('#rueck'), 'Rückruf-Adresse');
  console.log('Ford: Anmeldung im Fenster + Probe-Abruf ✓', await e3.textContent('#rMsg'));
  await e3.click('#speichern'); await e3.waitForSelector('#fMsg.ok', { timeout: 30000 });
  const cfg2 = JSON.parse(fs.readFileSync(path.join(UD, 'einstellungen.json'), 'utf8'));
  assert.ok(!cfg2.geheim.renault, 'Renault-Passwort beim Markenwechsel entfernt');
  assert.ok(cfg2.fahrzeug.marke === 'ford' && cfg2.fahrzeug.clientId === 'ford-id' && cfg2.geheim.fztoken && cfg2.geheim.fzsecret && !JSON.stringify(cfg2).includes('ford-rt') && !JSON.stringify(cfg2).includes('ford-geheim'), 'Ford gespeichert, verschlüsselt');
  await warte(1500);
  for (let i = 0; i < 100 && !(await app.evaluate(() => global.btTest.status().art === 'laeuft')); i++) await warte(300);
  seite = await fenster(app, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  await seite.waitForSelector('#app', { timeout: 60000 });
  const me2 = await seite.evaluate(() => fetch('/api/me').then((r) => r.json()));
  assert.ok(me2.renault.configured === true && me2.renault.marke === 'Ford', JSON.stringify(me2.renault));
  const km2 = await seite.evaluate(() => window.BT_SHIM.kmJetzt());
  assert.ok(km2 && km2.ok && FORD.abrufe >= 2, 'km-Stand von Ford: ' + JSON.stringify(km2));
  console.log('Ford im laufenden Programm ✓', JSON.stringify(km2).slice(0, 100));
  // zwei Neustarts kurz hintereinander: danach genau ein Server, gleicher Port
  await app.evaluate(() => { global.btTest.neuStarten(); global.btTest.neuStarten(); });
  await warte(500);
  for (let i = 0; i < 100 && !(await app.evaluate(() => global.btTest.status().art === 'laeuft' && global.btTest.lebend() === 1)); i++) await warte(300);
  assert.strictEqual(await app.evaluate(() => global.btTest.lebend()), 1, 'genau ein Server nach Doppel-Neustart');
  assert.strictEqual(new URL(await app.evaluate(() => global.btTest.basis())).port, String(cfg.port), 'Port bleibt');
  console.log('Doppelter Neustart → ein Server ✓');
  // Absturz des Servers: automatischer Neustart, sofortiges „Erneut versuchen“ erzeugt keinen zweiten
  process.kill(await app.evaluate(() => global.btTest.pid()), 'SIGKILL');
  await warte(500);
  await app.evaluate(() => { global.btTest.neuStarten(); });
  await warte(5000);
  for (let i = 0; i < 100 && !(await app.evaluate(() => global.btTest.status().art === 'laeuft')); i++) await warte(300);
  await warte(4000); // Neustart-Zeitgeber (3 s) abgelaufen
  assert.strictEqual(await app.evaluate(() => global.btTest.lebend()), 1, 'genau ein Server nach Absturz + Erneut versuchen');
  seite = await fenster(app, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  await seite.waitForSelector('#app', { timeout: 30000 });
  console.log('Absturz → ein Server, App wieder da ✓');
  // Schließen = nur verstecken
  await app.evaluate(() => global.btTest.fenster().close());
  await warte(300);
  assert.ok(await app.evaluate(() => !global.btTest.fenster().isVisible() && !global.btTest.fenster().isDestroyed()), 'Fenster nur versteckt');
  // Beenden: Server speichert, Sperre weg
  const zu = new Promise((r) => app.process().once('exit', r));
  await app.evaluate(() => { global.btTest.beenden(); });
  await zu;
  assert.ok(!fs.existsSync(path.join(ORDNER, 'leoBerTravelex', 'programm-sperre.json')), 'Sperre entfernt');
  assert.ok(fs.existsSync(path.join(ORDNER, 'leoBerTravelex', 'meta')), 'Daten im Ordner: ' + fs.readdirSync(path.join(ORDNER, 'leoBerTravelex')).join(','));
  console.log('Beenden räumt auf ✓', fs.readdirSync(path.join(ORDNER, 'leoBerTravelex')).join(', '));

  // ---------- 2. zweiter Start: sofort die App
  env.BT_DIALOG = '1';
  app = await starten();
  seite = await fenster(app, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  await seite.waitForSelector('#app', { timeout: 60000 });
  assert.strictEqual(new URL(seite.url()).port, String(cfg.port), 'gleicher Port');
  console.log('Zweiter Start ohne Einrichtung ✓');
  // ins Fenster gezogene Datei: das Hauptfenster navigiert nur auf Seiten des eigenen Servers, nie zu file:
  const nav = await app.evaluate(() => { const t = global.btTest, b = t.basis(); return [t.serverSeite(b + '/'), t.serverSeite('file:///C:/beleg.pdf'), t.serverSeite('blob:' + b + '/x'), t.eigeneSeite('file:///C:/beleg.pdf')]; });
  assert.deepStrictEqual(nav, [true, false, false, false], 'Navigation nur auf den eigenen Server');
  // Datenordner beim Start noch nicht erreichbar (Cloud-Laufwerk nach der Anmeldung): nichts anlegen, selbst erneut versuchen
  const WEG = ORDNER + '-noch-nicht-da';
  await app.evaluate((_e, o) => { global.btTest.cfg().speicher.ordner = o; global.btTest.neuStarten(); }, WEG);
  for (let i = 0; i < 100 && !(await app.evaluate(() => /nicht erreichbar/.test(global.btTest.status().text))); i++) await warte(200);
  assert.ok(/nicht erreichbar/.test((await app.evaluate(() => global.btTest.status())).text), 'wartet auf den Datenordner');
  await warte(1500);
  assert.ok(!fs.existsSync(WEG), 'fehlender Datenordner wird nicht angelegt');
  await app.evaluate((_e, o) => { global.btTest.cfg().speicher.ordner = o; }, ORDNER);
  for (let i = 0; i < 100 && !(await app.evaluate(() => global.btTest.status().art === 'laeuft')); i++) await warte(300);
  assert.strictEqual(await app.evaluate(() => global.btTest.status().art), 'laeuft', 'startet von selbst, sobald der Ordner da ist');
  await seite.waitForSelector('#app', { timeout: 60000 });
  console.log('Datenordner später erreichbar → Start von selbst ✓');
  // anderer PC übernimmt während des Betriebs (z. B. nach dem Ruhezustand) → Rückfrage; „Trotzdem weiterarbeiten“ (BT_DIALOG=1)
  const SP = path.join(ORDNER, 'leoBerTravelex', 'programm-sperre.json');
  fs.writeFileSync(SP, JSON.stringify({ id: 'anderer', pc: 'ANDERER-PC', zeit: new Date(Date.now() + 1000).toISOString() }));
  await app.evaluate(() => global.btTest.sperreTick());
  assert.ok(/inzwischen auf anderem PC/.test(fs.readFileSync(path.join(UD, 'logs', 'programm.log'), 'utf8')), 'Übernahme erkannt');
  assert.strictEqual(JSON.parse(fs.readFileSync(SP, 'utf8')).id, cfg.id, 'nach „weiterarbeiten“ wieder eigene Sperre');
  console.log('Übernahme durch anderen PC gemeldet ✓');
  // Installer: „--beenden“ wartet, bis das laufende Programm samt Server weg ist
  const t0 = Date.now();
  const zu2 = new Promise((r) => app.process().once('exit', r));
  const zweit = require('child_process').spawn(require('electron'), [path.join(__dirname, '..', 'main.js'), '--no-sandbox', '--test', '--beenden'], { env, stdio: 'ignore' });
  await new Promise((r) => zweit.once('exit', r));
  const vorbei = await Promise.race([zu2.then(() => true), warte(100).then(() => false)]);
  assert.ok(vorbei, '--beenden kehrt erst zurück, wenn das Programm beendet ist');
  assert.ok(!fs.existsSync(SP), 'Sperre nach --beenden entfernt');
  console.log('„--beenden“ wartet auf das Programm ✓ (' + (Date.now() - t0) + ' ms)');

  // Datenordner im Einstellungsordner wird abgelehnt (Deinstallation könnte ihn löschen), ein normaler Ordner nicht
  // dabei: Fenster gleich nach dem Start mit X schließen – der 8-s-Rückfall darf es nicht zurückholen
  const tStart = Date.now();
  app = await starten();
  const sichtbar = () => app.evaluate(() => { const w = global.btTest.fenster(); return !!w && w.isVisible(); });
  for (let i = 0; i < 100 && !(await sichtbar()); i++) await warte(100);
  await app.evaluate(() => global.btTest.fenster().close());
  await warte(Math.max(500, 9500 - (Date.now() - tStart)));
  assert.ok(!(await sichtbar()), 'geschlossenes Fenster bleibt im Infobereich (8-s-Rückfall)');
  console.log('Fenster mit X geschlossen → bleibt nach 9 s versteckt ✓');
  const pe = (o) => app.evaluate((_e, o) => { try { global.btTest.pruefeEingabe({ speicher: { art: 'ordner', ordner: o } }); return 'ok'; } catch (x) { return x.message; } }, o);
  assert.strictEqual(await pe(ORDNER), 'ok', 'normaler Ordner');
  assert.ok(/gehört zum Programm/.test(await pe(UD)), 'Einstellungsordner abgelehnt');
  assert.ok(/gehört zum Programm/.test(await pe(path.join(UD, 'logs'))), 'Unterordner des Einstellungsordners abgelehnt');
  const zuP = new Promise((r) => app.process().once('exit', r)); await app.evaluate(() => global.btTest.beenden()).catch(() => {}); await Promise.race([zuP, warte(20000)]);
  console.log('Datenordner im Programm-/Einstellungsordner abgelehnt ✓');

  // ---------- 3. anderer PC benutzt die Daten gerade
  fs.writeFileSync(path.join(ORDNER, 'leoBerTravelex', 'programm-sperre.json'), JSON.stringify({ id: 'anderer', pc: 'ANDERER-PC', zeit: new Date().toISOString() }));
  env.BT_DIALOG = '0';
  // das Programm beendet sich sofort (Antwort „Beenden“) – evtl. bevor Playwright sich verbinden kann
  app = await starten().catch(() => null);
  if (app) { const zu3 = new Promise((r) => app.process().once('exit', r)); assert.ok(await Promise.race([zu3.then(() => true), warte(20000).then(() => false)]), 'Programm beendet'); }
  assert.ok(/anderem PC/.test(fs.readFileSync(path.join(UD, 'logs', 'programm.log'), 'utf8')), 'Sperre erkannt');
  console.log('Sperre eines anderen PCs → Beenden ✓');
  assert.ok(JSON.parse(fs.readFileSync(path.join(ORDNER, 'leoBerTravelex', 'programm-sperre.json'), 'utf8')).id === 'anderer', 'fremde Sperre bleibt');

  // Startsicherheit (v2.55): jeder Aufruf steht im Protokoll, kein Fehler beim Start
  const plog = fs.readFileSync(path.join(UD, 'logs', 'programm.log'), 'utf8');
  assert.ok(/Aufruf .*Electron /.test(plog) && /Start \d+\.\d+\.\d+.*Server-Ordner/.test(plog), 'Aufruf/Start im Protokoll');
  assert.ok(!/FEHLER|Unbehandelt/.test(plog), 'Fehler im Protokoll: ' + (plog.match(/.*(FEHLER|Unbehandelt).*/) || [''])[0]);
  console.log('Protokoll: Aufruf/Start ohne Fehler ✓');

  R.srv.close(); DAV.close(); FS.close();
  if (fehler.length) throw new Error('Seitenfehler: ' + fehler.join(' | '));
  console.log('Rauchtest bestanden.');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
