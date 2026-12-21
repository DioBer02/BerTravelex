'use strict';
// Test „Urlaub → Google-Kalender“ (ab v2.49): node test/google.js
// Nachgebauter Google-Server (Anmeldung, Token, Kalenderliste, Termine) und nachgebaute Render-API.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'google-' + process.pid);
const PORT = 3974, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort';
const CID = 'test-id-123.apps.googleusercontent.com', CSEC = 'GOCSPX-test-geheim';
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined && !cond ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const bis = async (f, ms = 15000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) return v; await warte(250); } };
function server(h) {
  const s = http.createServer((req, res) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => h(req, res, d)); });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => { s.url = 'http://127.0.0.1:' + s.address().port; r(s); }));
}

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  // ---- Google
  const G = { events: [], n: 0, refresh: 0, revoked: [], tokenFehler: null, log: [] };
  G.events.push({ id: 'fremd1', summary: 'Geburtstag', start: { date: '2026-12-28' }, end: { date: '2026-12-29' } }); // fremder Termin
  G.events.push({ id: 'alt1', summary: 'Urlaub', start: { date: '2026-12-10' }, end: { date: '2026-12-11' }, extendedProperties: { private: { bertravelex: 'urlaub' } } }); // vor „ab“
  const GS = await server((req, res, d) => {
    const u = new URL(req.url, 'http://x'); G.log.push(req.method + ' ' + u.pathname);
    const j = (st, o) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/token') {
      const q = new URLSearchParams(d);
      if (q.get('client_id') !== CID || q.get('client_secret') !== CSEC) return j(401, { error: 'invalid_client' });
      if (q.get('grant_type') === 'authorization_code') return q.get('code') === 'gcode' && q.get('redirect_uri') === URL0 + '/google/rueckruf' ? j(200, { access_token: 'g-at', refresh_token: 'g-rt', expires_in: 61, scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly' }) : j(400, { error: 'invalid_grant' });
      if (q.get('grant_type') === 'refresh_token') { G.refresh++; if (G.tokenFehler) return j(400, { error: G.tokenFehler }); return q.get('refresh_token') === 'g-rt' ? j(200, { access_token: 'g-at', expires_in: 61 }) : j(400, { error: 'invalid_grant' }); }
      return j(400, { error: 'unsupported_grant_type' });
    }
    if (u.pathname === '/revoke') { G.revoked.push(u.searchParams.get('token')); return j(200, {}); }
    if (req.headers.authorization !== 'Bearer g-at') return j(401, { error: { code: 401 } });
    const A = '/calendar/v3';
    if (u.pathname === A + '/users/me/calendarList') return j(200, { items: [{ id: 'privat@x', summary: 'Privat', accessRole: 'owner' }, { id: 'fam123@group.calendar.google.com', summary: 'Familie', accessRole: 'writer' }] });
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(u.pathname);
    if (!m || decodeURIComponent(m[1]) !== 'fam123@group.calendar.google.com') return j(404, { error: { code: 404 } });
    if (req.method === 'GET' && !m[2]) {
      const pp = u.searchParams.get('privateExtendedProperty'), [pk, pv] = String(pp || '').split('=');
      const tmin = (u.searchParams.get('timeMin') || '').slice(0, 10), tmax = (u.searchParams.get('timeMax') || '').slice(0, 10);
      return j(200, { items: G.events.filter((e) => (!pp || (e.extendedProperties && e.extendedProperties.private && e.extendedProperties.private[pk] === pv)) && e.end.date > tmin && e.start.date < tmax) });
    }
    if (req.method === 'POST' && !m[2]) { const e = JSON.parse(d); e.id = 'neu' + (++G.n); G.events.push(e); return j(200, e); }
    const e = G.events.find((x) => x.id === decodeURIComponent(m[2] || ''));
    if (!e) return j(404, { error: { code: 404 } });
    if (req.method === 'PATCH') { Object.assign(e, JSON.parse(d)); return j(200, e); }
    if (req.method === 'DELETE') { G.events = G.events.filter((x) => x !== e); res.writeHead(204); return res.end(); }
    return j(405, {});
  });
  // ---- Render-API
  const RENDER = { werte: {}, deploys: 0 };
  const RS = await server((req, res, d) => {
    const st = req.headers.authorization !== 'Bearer rnd-schluessel' ? 401 : req.method === 'DELETE' ? 204 : req.method === 'POST' ? 201 : 200;
    const k = decodeURIComponent((/\/env-vars\/([^/?]+)$/.exec(req.url) || [])[1] || '');
    if (st < 300 && k && req.method === 'PUT') RENDER.werte[k] = JSON.parse(d).value;
    if (st < 300 && /\/deploys$/.test(req.url)) RENDER.deploys++;
    res.writeHead(st, { 'Content-Type': 'application/json' });
    res.end(st === 200 && req.method === 'GET' ? JSON.stringify(Object.entries(RENDER.werte).map(([key, value], i) => ({ envVar: { key, value }, cursor: 'c' + i }))) : '{}');
  });

  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
    WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', KALENDER_ICS_URL: '', RENAULT_EMAIL: '', RENAULT_PASSWORD: '',
    RENDER_API_URL: RS.url, RENDER_API_KEY: 'rnd-schluessel', RENDER_SERVICE_ID: 'srv-test',
    GOOGLE_CLIENT_ID: CID, GOOGLE_CLIENT_SECRET: CSEC, GOOGLE_AUTH_URL: GS.url + '/auth', GOOGLE_TOKEN_URL: GS.url + '/token', GOOGLE_API_URL: GS.url + '/calendar/v3', GOOGLE_REVOKE_URL: GS.url + '/revoke' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  for (let i = 0; i < 100 && !/läuft auf/.test(out); i++) await warte(100);
  let browser = null;
  const ende = async () => { if (browser) await browser.close().catch(() => {}); srv.kill('SIGTERM'); await new Promise((r) => srv.on('exit', r)); GS.close(); RS.close(); fs.rmSync(TMP, { recursive: true, force: true }); };
  try {
    const lr = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(lr.headers.get('set-cookie')).split(';')[0];
    const get = async (p) => (await fetch(URL0 + p, { headers: { Cookie: cookie } })).json();
    const post = async (p, body) => { const r = await fetch(URL0 + p, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return Object.assign(await r.json(), { status: r.status }); };
    const eigene = () => G.events.filter((e) => e.extendedProperties && e.extendedProperties.private && e.extendedProperties.private.bertravelex === 'urlaub').map((e) => e.start.date + '…' + e.end.date + ':' + e.summary).sort();

    console.log('1. Verbinden');
    let s = await get('/api/google');
    ok('Status: Zugang da, noch nicht verbunden', s.moeglich && !s.verbunden && s.rueckruf === URL0 + '/google/rueckruf' && s.name === 'Familie', s);
    ok('Geheimnisse nie in der Antwort', !JSON.stringify(s).includes(CSEC));
    ok('/api/me meldet google', (await get('/api/me')).google.verbunden === false);
    let r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: [] });
    ok('Abgleich ohne Verbindung → nicht_verbunden', !r.ok && r.code === 'nicht_verbunden', r);
    ok('ohne Anmeldung gesperrt', (await fetch(URL0 + '/api/google')).status === 401);
    r = await post('/api/google/anmelden', {});
    const au = new URL(r.url);
    const state = au.searchParams.get('state');
    ok('Anmeldeadresse: Client, Rückruf, Offline-Zugang, beide Rechte', r.ok && au.searchParams.get('client_id') === CID && au.searchParams.get('redirect_uri') === URL0 + '/google/rueckruf' && au.searchParams.get('access_type') === 'offline' && /calendar\.events/.test(au.searchParams.get('scope')) && /calendarlist/.test(au.searchParams.get('scope')) && /^[0-9a-f]{32}$/.test(state), r.url);
    let rr = await fetch(URL0 + '/google/rueckruf?state=' + 'f'.repeat(32) + '&code=gcode');
    ok('Rückruf mit unbekanntem state → abgelehnt', rr.status === 400);
    rr = await fetch(URL0 + '/google/rueckruf?state=' + state + '&code=gcode');
    const rt = await rr.text();
    ok('Rückruf: verbunden mit „Familie“', rr.status === 200 && /Familie/.test(rt), rt.slice(0, 200));
    rr = await fetch(URL0 + '/google/rueckruf?state=' + state + '&code=gcode');
    ok('derselbe Rückruf ein zweites Mal → abgelehnt', rr.status === 400);
    s = await get('/api/google');
    ok('Status: verbunden, Kalender Familie', s.verbunden && s.kalender === 'Familie', s);
    ok('Refresh-Token nie in der Antwort', !JSON.stringify(s).includes('g-rt'));

    console.log('2. Abgleich');
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-01', '2026-12-28', '2026-12-29', '2026-12-30', '2027-01-05'], titel: 'Urlaub' });
    ok('zwei Blöcke angelegt', r.ok && r.neu === 2 && r.weg === 0, r);
    ok('Termine: 28.–30.12. als ein Termin, 5.1. einzeln; fremder und alter Termin unberührt', JSON.stringify(eigene()) === JSON.stringify(['2026-12-10…2026-12-11:Urlaub', '2026-12-28…2026-12-31:Urlaub', '2027-01-05…2027-01-06:Urlaub']) && G.events.some((e) => e.id === 'fremd1'), eigene());
    ok('Termin ganztägig, frei, mit Markierung', G.events.filter((e) => /^neu/.test(e.id)).every((e) => e.transparency === 'transparent' && e.start.date && !e.start.dateTime));
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29', '2026-12-30', '2027-01-05'], titel: 'Urlaub' });
    ok('gleicher Stand → nichts geändert', r.ok && r.neu === 0 && r.weg === 0 && r.geaendert === 0, r);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'], titel: 'Urlaub Papa' });
    ok('Urlaub verkürzt/gelöscht → angepasst', r.ok && r.neu === 1 && r.weg === 2, r);
    ok('Termine danach', JSON.stringify(eigene()) === JSON.stringify(['2026-12-10…2026-12-11:Urlaub', '2026-12-28…2026-12-30:Urlaub Papa']), eigene());
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    ok('nur Titel geändert → Termin umbenannt', r.ok && r.geaendert === 1 && r.neu === 0 && r.weg === 0, r);
    // Block über den Beginn des Abrechnungsmonats hinweg zählt als Ganzes (Fund der Prüfung v2.49)
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    ok('Block über „ab“ hinweg angelegt', r.ok && r.neu === 1 && r.weg === 0 && eigene().includes('2026-12-19…2026-12-23:Urlaub'), [r, eigene()]);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    ok('… und beim nächsten Mal nicht gelöscht', r.ok && r.neu === 0 && r.weg === 0, r);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28', '2026-12-29'], titel: 'Urlaub' });
    ok('… entfernt, wenn der Urlaub weg ist', r.ok && r.weg === 1 && !eigene().some((x) => x.startsWith('2026-12-19')), [r, eigene()]);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2030-12-20', tage: [] });
    ok('zu großer Zeitraum → 400', r.status === 400);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2028-01-01'] });
    ok('Tag außerhalb → 400', r.status === 400);
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-02-30'] });
    ok('ungültiges Datum → 400', r.status === 400);
    r = await fetch(URL0 + '/api/google/urlaub', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'text/plain' }, body: '{}' });
    ok('nur JSON', r.status === 415);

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
    const lauf = await p.evaluate(async () => { await window.BT_SHIM.syncNow(); return RKApp.gkLauf(true, '2026-12-21'); });
    ok('App gleicht ab (nichts zu tun)', lauf && lauf.ok && lauf.neu === 0 && lauf.weg === 0, lauf);
    // Urlaub am 30.12. dazu (Zeile 23 statt „Büro“) → Termin wird verlängert
    await p.evaluate(() => { RKApp.state.years['2027'].months.Januar.C23 = { v: 'Urlaub' }; RKApp.speichern(); });
    const l2 = await p.evaluate(async () => { await new Promise((r) => setTimeout(r, 1500)); await window.BT_SHIM.syncNow(); return RKApp.gkLauf(true, '2026-12-21'); });
    ok('neuer Urlaubstag → Termin verlängert', l2 && l2.ok && l2.neu === 1 && l2.weg === 1 && JSON.stringify(eigene()) === JSON.stringify(['2026-12-10…2026-12-11:Urlaub', '2026-12-28…2026-12-31:Urlaub']), [l2, eigene()]);
    // Wochenende/Feiertage zwischen Urlaubstagen werden überbrückt (Do 31.12. + Mo 4.1. → 31.12.–4.1.)
    const br = await p.evaluate(() => { const mo = RKApp.state.years['2027'].months.Januar; mo.C25 = { v: 'Urlaub' }; mo.C33 = { v: 'Urlaub' }; RKApp.rebuild(); const t = RKApp.gkTage('2026-12-21', '2027-12-20'); delete mo.C25; delete mo.C33; RKApp.rebuild(); return t; });
    ok('Wochenende/Feiertag zwischen Urlaubstagen überbrückt', ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'].every((d) => br.includes(d)), br);
    // Fenster
    await p.evaluate(() => RKApp.openGkal());
    await p.waitForSelector('#gkJetzt', { timeout: 10000 });
    ok('Fenster zeigt „Verbunden“ und Kalender', /Familie/.test(await p.textContent('.gkbox')));
    await p.click('#gkJetzt');
    const msg = await bis(async () => { const t = await p.textContent('#gkMsg').catch(() => ''); return /Abgeglichen/.test(t) ? t : ''; }, 15000);
    ok('„Jetzt abgleichen“ meldet das Ergebnis', /Abgeglichen: 1 Urlaubstermin/.test(msg), msg);
    // Automatik aus: kein Abgleich ohne „sofort“
    await p.evaluate(() => { RKApp.state.einst.gkAuto = 'aus'; });
    ok('Automatik aus → läuft nicht', (await p.evaluate(() => RKApp.gkLauf(false, '2026-12-21'))) === 'aus');
    await p.evaluate(() => { delete RKApp.state.einst.gkAuto; });
    ok('keine Fehler in der Seite', errs.length === 0, errs);

    console.log('4. Fehler, Trennen, Zugang');
    G.tokenFehler = 'invalid_grant';
    await new Promise((f) => setTimeout(f, 1300)); // Zugriffstoken (61 s − 60 s Puffer) abgelaufen
    r = await post('/api/google/urlaub', { ab: '2026-12-21', bis: '2027-12-20', tage: ['2026-12-28'] });
    ok('widerrufene Anmeldung → Fehler „abgemeldet“', !r.ok && r.art === 'abgemeldet', r);
    s = await get('/api/google');
    ok('… Status: nicht verbunden, abgelaufen', !s.verbunden && s.abgelaufen, s);
    G.tokenFehler = null;
    r = await post('/api/google/anmelden', {});
    await fetch(URL0 + '/google/rueckruf?state=' + new URL(r.url).searchParams.get('state') + '&code=gcode');
    s = await get('/api/google');
    ok('erneut verbunden', s.verbunden && !s.abgelaufen, s);
    r = await post('/api/google/trennen', {});
    ok('Trennen: Token widerrufen', r.ok && await bis(() => G.revoked.includes('g-rt'), 5000), r);
    s = await get('/api/google');
    ok('danach nicht verbunden; Termine bleiben', !s.verbunden && eigene().length >= 2, s);
    r = await post('/api/google/zugang', { clientId: 'falsch', clientSecret: 'x' });
    ok('Zugang: ungültige Client-ID abgelehnt', !r.ok && /Client-ID/.test(r.text), r);
    r = await post('/api/google/zugang', { clientId: 'neu-456.apps.googleusercontent.com', clientSecret: '' });
    ok('Zugang: neue Client-ID ohne Secret abgelehnt', !r.ok && /Secret/.test(r.text), r);
    RENDER.werte.GOOGLE_CLIENT_ID = CID; RENDER.werte.GOOGLE_CLIENT_SECRET = 'GOCSPX-anders';
    r = await post('/api/google/zugang', { clientId: 'neu-456.apps.googleusercontent.com', clientSecret: 'GOCSPX-neu-geheim' });
    ok('Zugang: noch nicht aktive Änderung bei Render → Rückfrage', !r.ok && r.ausstehend && RENDER.deploys === 0, r);
    r = await post('/api/google/zugang', { clientId: 'neu-456.apps.googleusercontent.com', clientSecret: 'GOCSPX-neu-geheim', ausstehendOk: true });
    ok('Zugang gespeichert über Render + Neustart', r.ok && r.neustart && RENDER.werte.GOOGLE_CLIENT_ID === 'neu-456.apps.googleusercontent.com' && RENDER.werte.GOOGLE_CLIENT_SECRET === 'GOCSPX-neu-geheim' && RENDER.deploys === 1, [r, RENDER]);
    ok('Server-Protokoll ohne Geheimnisse', !/g-rt|GOCSPX|gcode/.test(out));
  } catch (e) { fehler++; console.log('  ✗ Ausnahme: ' + (e && e.stack || e)); }
  await ende();
  console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen` : '\nAlle Google-Kalender-Prüfungen bestanden');
  process.exit(fehler ? 1 : 0);
})();
