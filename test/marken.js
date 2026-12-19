'use strict';
// Test der Fahrzeughersteller-Module (ab v2.42): node test/marken.js
// Startet für jede Marke einen nachgebauten Server (http auf 127.0.0.1, freier Port), lenkt die Module über ihre
// Umgebungsvariablen dorthin und prüft Anmeldung, Token-Erneuerung, Abruf und Fehlerfälle über lib/fahrzeug.js.
// Ohne Zusatzpakete; Mercedes-WebSocket mit eigenem RFC-6455-Rahmenbau.
const assert = require('assert');
const http = require('http');
const crypto = require('crypto');

let fehler = 0, anzahl = 0;
async function fall(name, fn) {
  anzahl++;
  try { await fn(); console.log('  ✓ ' + name); }
  catch (e) { fehler++; console.log('  ✗ ' + name + ' – ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
}
async function wirft(p, pruefe) {
  let e = null;
  try { await p; } catch (x) { e = x; }
  assert.ok(e, 'Fehler erwartet');
  if (pruefe) pruefe(e);
  return e;
}

// ---- Nachgebauter Server: Handler h(e) → { status, headers, body } ----
function mock() {
  const m = { log: [], h: () => ({ status: 404 }) };
  m.srv = http.createServer((req, res) => {
    let d = '';
    req.on('data', (c) => { d += c; });
    req.on('end', async () => {
      const u = new URL(req.url, 'http://x');
      const e = { method: req.method, path: u.pathname, q: u.searchParams, headers: req.headers, body: d, url: req.url };
      try { e.form = Object.fromEntries(new URLSearchParams(d)); } catch (_) { e.form = {}; }
      try { e.json = d ? JSON.parse(d) : null; } catch (_) { e.json = null; }
      m.log.push(e);
      let a;
      try { a = (await m.h(e)) || { status: 404 }; } catch (x) { a = { status: 599, body: { fehler: String(x && x.message) } }; }
      const h = Object.assign({}, a.headers || {});
      let b = a.body;
      if (b !== undefined && typeof b !== 'string') { b = JSON.stringify(b); h['content-type'] = h['content-type'] || 'application/json'; }
      res.writeHead(a.status || 200, h); res.end(b || '');
    });
  });
  m.start = () => new Promise((ok) => m.srv.listen(0, '127.0.0.1', () => { m.url = 'http://127.0.0.1:' + m.srv.address().port; ok(m); }));
  m.socks = new Set(); // per „upgrade“ übernommene Verbindungen kennt closeAllConnections nicht
  m.stop = () => new Promise((ok) => { for (const s of m.socks) s.destroy(); m.srv.closeAllConnections(); m.srv.close(() => ok()); });
  m.reset = (h) => { m.log = []; m.h = h; };
  m.pfade = () => m.log.map((e) => e.method + ' ' + e.path);
  return m;
}

const sha = (v) => crypto.createHash('sha256').update(v).digest('base64url');
const jwt = (o) => 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(o)).toString('base64url') + '.sig';
const basic = (a, b) => 'Basic ' + Buffer.from(a + ':' + b).toString('base64');
const VIN = 'WBA12345678901234';
const fz = require('../lib/fahrzeug');

(async () => {
  const S = await mock().start();
  const W = []; // weitere Server zum Beenden

  // ================= fahrzeug.js =================
  console.log('fahrzeug.js');
  await fall('konfig(): ohne Angaben → renault, Land DE', () => {
    const c = fz.konfig({});
    assert.strictEqual(c.marke, 'renault'); assert.strictEqual(c.country, 'DE'); assert.strictEqual(c.email, ''); assert.strictEqual(c.token, '');
  });
  await fall('konfig(): FAHRZEUG_* (Marke klein/getrimmt, VIN groß)', () => {
    const c = fz.konfig({ FAHRZEUG_MARKE: ' Skoda ', FAHRZEUG_SCHLUESSEL: ' key1 ', FAHRZEUG_VIN: 'tmbjb9ny5rf999999', FAHRZEUG_CLIENT_ID: 'cid', FAHRZEUG_CLIENT_SECRET: 'sec', FAHRZEUG_TOKEN: '{"rt":"x"}', FAHRZEUG_LAND: 'at', RENAULT_EMAIL: 'r@x.de' });
    assert.deepStrictEqual(c, { marke: 'skoda', email: '', password: '', vin: 'TMBJB9NY5RF999999', country: 'AT', key: 'key1', clientId: 'cid', clientSecret: 'sec', token: '{"rt":"x"}' });
  });
  await fall('konfig(): RENAULT_* als Rückfall nur für renault', () => {
    const env = { RENAULT_EMAIL: 'r@x.de', RENAULT_PASSWORD: 'pw', RENAULT_VIN: 'vf1abc', RENAULT_COUNTRY: 'fr' };
    const c = fz.konfig(env);
    assert.strictEqual(c.marke, 'renault'); assert.strictEqual(c.email, 'r@x.de'); assert.strictEqual(c.password, 'pw'); assert.strictEqual(c.vin, 'VF1ABC'); assert.strictEqual(c.country, 'FR');
    const f = fz.konfig(Object.assign({ FAHRZEUG_EMAIL: 'f@x.de' }, env));
    assert.strictEqual(f.email, 'f@x.de');
    const t = fz.konfig(Object.assign({ FAHRZEUG_MARKE: 'toyota' }, env));
    assert.strictEqual(t.email, ''); assert.strictEqual(t.password, ''); assert.strictEqual(t.vin, ''); assert.strictEqual(t.country, 'DE');
  });
  await fall('fehlt()/konfiguriert() je Marke (Škoda/BMW brauchen VIN)', () => {
    assert.deepStrictEqual(fz.fehlt({ marke: 'skoda', key: 'k' }), ['vin']);
    assert.deepStrictEqual(fz.fehlt({ marke: 'skoda', vin: VIN }), ['schluessel']);
    assert.deepStrictEqual(fz.fehlt({ marke: 'bmw', clientId: 'c', token: 't' }), ['vin']);
    assert.deepStrictEqual(fz.fehlt({ marke: 'ford', clientId: 'c' }), ['clientSecret', 'token']);
    assert.deepStrictEqual(fz.fehlt({ marke: 'volvo', clientId: 'c', clientSecret: 's', token: 't' }), ['schluessel']);
    assert.deepStrictEqual(fz.fehlt({ marke: 'mercedes', email: 'a', password: 'b' }), []);
    assert.deepStrictEqual(fz.fehlt({ marke: 'opel' }), ['token']);
    assert.deepStrictEqual(fz.fehlt({ marke: 'renault', email: 'a' }), ['passwort']);
    assert.deepStrictEqual(fz.fehlt({ marke: 'tesla' }), ['marke']);
    assert.strictEqual(fz.konfiguriert({ marke: 'toyota', email: 'a', password: 'b' }), true);
    assert.strictEqual(fz.konfiguriert({ marke: 'bmw', clientId: 'c', token: 't' }), false);
    assert.strictEqual(fz.konfiguriert({ marke: 'tesla', email: 'a', password: 'b' }), false);
  });
  await fall('MARKEN_LISTE(): Form', () => {
    const l = fz.MARKEN_LISTE();
    assert.deepStrictEqual(l.map((x) => x.k), ['renault', 'skoda', 'bmw', 'ford', 'volvo', 'toyota', 'lexus', 'mercedes', 'opel', 'peugeot', 'citroen', 'ds']);
    for (const x of l) {
      assert.deepStrictEqual(Object.keys(x).sort(), ['beta', 'browser', 'felder', 'hinweis', 'k', 'land', 'name', 'nurProgramm'].sort());
      assert.strictEqual(typeof x.name, 'string'); assert.strictEqual(typeof x.beta, 'boolean'); assert.ok(Array.isArray(x.felder) && x.felder.length);
      assert.ok(x.browser === null || x.browser === 'geraet' || x.browser === 'code'); assert.strictEqual(typeof x.land, 'boolean'); assert.strictEqual(typeof x.hinweis, 'string');
      assert.ok(fz.modul(x.k) && typeof fz.modul(x.k).readOdometer === 'function', 'Modul ' + x.k);
    }
    const bmw = l.find((x) => x.k === 'bmw'); assert.strictEqual(bmw.browser, 'geraet');
    assert.strictEqual(l.find((x) => x.k === 'renault').land, true);
    l[0].felder.push('x'); assert.ok(!fz.MARKEN.renault.felder.includes('x'), 'felder ist eine Kopie');
  });
  await fall('readOdometer: unbekannte Marke / fehlende Felder → notConfigured', async () => {
    await wirft(fz.readOdometer({ marke: 'tesla' }), (e) => { assert.ok(e instanceof fz.FahrzeugError); assert.strictEqual(e.notConfigured, true); });
    await wirft(fz.readOdometer({ marke: 'skoda', key: 'k' }), (e) => { assert.strictEqual(e.notConfigured, true); assert.ok(/Škoda/.test(e.message)); });
  });

  // ================= Škoda =================
  console.log('Škoda');
  process.env.SKODA_API_URL = S.url + '/';
  const skoda = { marke: 'skoda', key: 'sk-key', vin: VIN };
  await fall('Škoda: km-Stand (mileageInKm), Schlüssel-Ablauf gemerkt', async () => {
    S.reset((e) => {
      assert.strictEqual(e.path, '/api/v1/vehicles/' + VIN); assert.strictEqual(e.q.get('include'), 'odometer');
      assert.strictEqual(e.headers['x-api-key'], 'sk-key');
      return { headers: { 'X-API-Key-Expires-At': '2027-03-01T00:00:00Z' }, body: { vehicle: { vin: VIN, odometer: { mileageInKm: 12753, carCapturedTimestamp: '2026-12-18T17:42:10Z' } }, errors: [] } };
    });
    const r = await fz.readOdometer(skoda, {});
    assert.strictEqual(r.km, 12753); assert.strictEqual(r.reportedAt, '2026-12-18T17:42:10.000Z'); assert.strictEqual(r.cache.schluesselBis, '2027-03-01T00:00:00.000Z');
  });
  await fall('Škoda: 401 → badLogin + falsch („abgelaufen“ bei api-key-expired)', async () => {
    S.reset(() => ({ status: 401, headers: { 'content-type': 'application/problem+json' }, body: { type: 'https://public.api.connect.skoda-auto.cz/problems/api-key-expired', status: 401 } }));
    await wirft(fz.readOdometer(skoda, {}), (e) => { assert.ok(e.badLogin && e.falsch); assert.ok(/abgelaufen/.test(e.message)); });
  });
  await fall('Škoda: 403 → falsch, 429 → temporary, ODOMETER_UNAVAILABLE → temporary', async () => {
    S.reset(() => ({ status: 403, body: { type: '…/api-key-not-authorized' } }));
    await wirft(fz.readOdometer(skoda, {}), (e) => assert.ok(e.falsch && !e.temporary));
    S.reset(() => ({ status: 429, headers: { 'Retry-After': '60' }, body: { type: '…/rate-limit-exceeded' } }));
    await wirft(fz.readOdometer(skoda, {}), (e) => { assert.strictEqual(e.temporary, true); assert.ok(!e.falsch); });
    S.reset(() => ({ body: { vehicle: { vin: VIN }, errors: [{ type: 'ODOMETER_UNAVAILABLE' }] } }));
    await wirft(fz.readOdometer(skoda, {}), (e) => assert.strictEqual(e.temporary, true));
  });

  // ================= BMW =================
  console.log('BMW');
  process.env.BMW_AUTH_URL = S.url; process.env.BMW_API_URL = S.url + '/api';
  const bmwMod = require('../lib/marken/bmw');
  const bmw = { marke: 'bmw', clientId: 'bmw-client', vin: VIN };
  let bmwTok = null, challenge = null;
  await fall('BMW: Geräte-Code anfordern (PKCE S256)', async () => {
    S.reset((e) => {
      assert.strictEqual(e.method + ' ' + e.path, 'POST /gcdm/oauth/device/code');
      assert.ok(/x-www-form-urlencoded/.test(e.headers['content-type']));
      assert.strictEqual(e.form.client_id, 'bmw-client'); assert.strictEqual(e.form.response_type, 'device_code');
      assert.strictEqual(e.form.scope, 'authenticate_user openid cardata:api:read'); assert.strictEqual(e.form.code_challenge_method, 'S256');
      challenge = e.form.code_challenge;
      return { body: { device_code: 'DEV1', user_code: 'ABCD-EFGH', verification_uri: 'https://customer.bmwgroup.com/oneid/link', verification_uri_complete: 'https://customer.bmwgroup.com/oneid/link?code=ABCD-EFGH', expires_in: 300 } };
    });
    const st = await bmwMod.geraetStart(bmw);
    assert.strictEqual(st.userCode, 'ABCD-EFGH'); assert.ok(/code=ABCD-EFGH/.test(st.url)); assert.strictEqual(st.interval, 5);
    assert.strictEqual(st.zustand.device, 'DEV1'); assert.strictEqual(sha(st.zustand.verifier), challenge);
    bmw._st = st;
  });
  await fall('BMW: Warten (authorization_pending, slow_down) und Erfolg', async () => {
    let n = 0;
    S.reset((e) => {
      assert.strictEqual(e.path, '/gcdm/oauth/token');
      assert.strictEqual(e.form.grant_type, 'urn:ietf:params:oauth:grant-type:device_code'); assert.strictEqual(e.form.device_code, 'DEV1');
      assert.strictEqual(sha(e.form.code_verifier), challenge);
      n++;
      if (n === 1) return { status: 403, body: { error: 'authorization_pending' } };
      if (n === 2) return { status: 400, body: { error: 'slow_down' } };
      return { body: { access_token: 'AT1', token_type: 'Bearer', expires_in: 3599, refresh_token: 'RT1', scope: 'x', gcid: 'g' } };
    });
    assert.deepStrictEqual(await bmwMod.geraetPruefen(bmw, bmw._st), { warten: true, interval: 5 });
    assert.deepStrictEqual(await bmwMod.geraetPruefen(bmw, bmw._st), { warten: true, interval: 10 });
    const r = await bmwMod.geraetPruefen(bmw, bmw._st);
    const t = JSON.parse(r.token);
    assert.strictEqual(t.rt, 'RT1'); assert.strictEqual(t.at, 'AT1'); assert.ok(t.atBis > Date.now() + 3000000);
    bmwTok = r.token;
  });
  const bmwApi = (opt) => (e) => {
    if (e.path === '/gcdm/oauth/token') { opt.refresh.push(e.form); return opt.tokenAntwort ? opt.tokenAntwort(e) : { body: { access_token: 'AT2', refresh_token: 'RT2', expires_in: 3599 } }; }
    assert.strictEqual(e.headers['x-version'], 'v1'); assert.strictEqual(e.headers.authorization, 'Bearer ' + opt.at());
    if (e.method === 'GET' && e.path === '/api/customers/containers') return { body: { containers: [{ containerId: 'FREMD', name: 'evcc.io', purpose: 'v7', state: 'ACTIVE' }, { containerId: 'ALT', name: 'leoBerTravelex', purpose: 'km-Stand', state: 'DELETED' }] } };
    if (e.method === 'POST' && e.path === '/api/customers/containers') {
      assert.ok(/application\/json/.test(e.headers['content-type']));
      assert.deepStrictEqual(e.json, { name: 'leoBerTravelex', purpose: 'km-Stand', technicalDescriptors: ['vehicle.vehicle.travelledDistance', 'vehicle.trip.segment.end.travelledDistance'] });
      return { status: 201, body: { containerId: 'C0NTAINER0001', name: 'leoBerTravelex', purpose: 'km-Stand', state: 'ACTIVE' } };
    }
    if (e.path === '/api/customers/vehicles/' + VIN + '/telematicData') {
      assert.strictEqual(e.q.get('containerId'), 'C0NTAINER0001');
      return { body: { telematicData: { 'vehicle.vehicle.travelledDistance': { value: opt.km || '23456.4', unit: null, timestamp: '2026-12-18T17:42:10.000Z' }, 'vehicle.trip.segment.end.travelledDistance': { value: '23400', unit: null, timestamp: '2026-12-17T10:00:00.000Z' } } } };
    }
    return { status: 404 };
  };
  let bmwCache = null;
  await fall('BMW: erster Abruf legt Container an (POST containers), dann telematicData', async () => {
    const opt = { refresh: [], at: () => 'AT1' }; const gemerkt = [];
    S.reset(bmwApi(opt));
    const r = await fz.readOdometer(Object.assign({ token: bmwTok }, bmw), {}, { merken: (c) => { gemerkt.push(JSON.parse(JSON.stringify(c.tok))); } });
    assert.strictEqual(r.km, 23456); assert.strictEqual(r.reportedAt, '2026-12-18T17:42:10.000Z');
    assert.strictEqual(opt.refresh.length, 0, 'frisches Token aus der Anmeldung ohne Refresh');
    assert.deepStrictEqual(S.pfade(), ['GET /api/customers/containers', 'POST /api/customers/containers', 'GET /api/customers/vehicles/' + VIN + '/telematicData']);
    assert.strictEqual(gemerkt[gemerkt.length - 1].container, 'C0NTAINER0001'); assert.strictEqual(r.cache.tok.container, 'C0NTAINER0001');
    bmwCache = r.cache;
  });
  await fall('BMW: zweiter Abruf nutzt den Container weiter, Refresh-Token rotiert → merken mit neuem rt', async () => {
    const opt = { refresh: [], at: () => 'AT2', km: '23500' }; const gemerkt = [];
    S.reset(bmwApi(opt));
    const r = await fz.readOdometer(Object.assign({ token: bmwTok }, bmw), bmwCache, { merken: (c) => { gemerkt.push(JSON.parse(JSON.stringify(c.tok))); } });
    assert.strictEqual(r.km, 23500);
    assert.deepStrictEqual(opt.refresh, [{ grant_type: 'refresh_token', refresh_token: 'RT1', client_id: 'bmw-client' }]);
    assert.deepStrictEqual(S.pfade(), ['POST /gcdm/oauth/token', 'GET /api/customers/vehicles/' + VIN + '/telematicData']);
    assert.ok(gemerkt.length >= 1 && gemerkt[0].rt === 'RT2', 'neuer Refresh-Token sofort gemerkt');
    assert.strictEqual(r.cache.tok.rt, 'RT2'); assert.strictEqual(r.cache.tok.container, 'C0NTAINER0001');
    bmwCache = r.cache;
  });
  await fall('BMW: CU-102 beim Abruf → einmal erneuern und wiederholen', async () => {
    let n = 0; const opt = { refresh: [], at: () => (n ? 'AT2' : 'AT2') };
    const h = bmwApi(opt);
    S.reset((e) => { if (e.path.endsWith('/telematicData') && n++ === 0) return { status: 401, body: { exveErrorId: 'CU-102', exveErrorMsg: 'expired' } }; return h(e); });
    const r = await fz.readOdometer(Object.assign({ token: bmwTok }, bmw), bmwCache, {});
    assert.strictEqual(r.km, 23456); assert.strictEqual(opt.refresh.length, 2);
  });
  await fall('BMW: CU-429 (als 403) → temporary', async () => {
    const opt = { refresh: [], at: () => 'AT2' }; const h = bmwApi(opt);
    S.reset((e) => (e.path.endsWith('/telematicData') ? { status: 403, body: { exveErrorId: 'CU-429', exveErrorMsg: 'API rate limit reached' } } : h(e)));
    await wirft(fz.readOdometer(Object.assign({ token: bmwTok }, bmw), bmwCache, {}), (e) => { assert.strictEqual(e.temporary, true); assert.ok(!e.falsch); });
  });
  await fall('BMW: Refresh invalid_grant → badLogin + falsch', async () => {
    const opt = { refresh: [], at: () => 'AT2', tokenAntwort: () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'refresh token expired' } }) };
    S.reset(bmwApi(opt));
    await wirft(fz.readOdometer(Object.assign({ token: bmwTok }, bmw), bmwCache, {}), (e) => { assert.ok(e.badLogin && e.falsch); assert.ok(/Mit BMW verbinden/.test(e.message)); });
    assert.deepStrictEqual(S.pfade(), ['POST /gcdm/oauth/token']);
  });

  // ================= Ford =================
  console.log('Ford');
  process.env.FORD_API_URL = S.url; process.env.FORD_TOKEN_URL = S.url + '/b2c/oauth2/v2.0/token?p=B2C_1A_FCON_AUTHORIZE';
  const fordMod = require('../lib/marken/ford');
  const ford = { marke: 'ford', clientId: 'ford-id', clientSecret: 'ford-secret' };
  const RUECK = 'http://localhost:4711/ford/callback';
  let fordTok = null;
  const AUTH_ZEIT = Math.floor(Date.now() / 1000) - 86400;
  await fall('Ford: codeStart – Adresse mit PKCE S256, redirect_uri, state (16 Zeichen)', () => {
    const st = fordMod.codeStart(ford, RUECK);
    const u = new URL(st.url);
    assert.strictEqual(u.origin + u.pathname, S.url + '/fcon-public/v1/auth/init');
    assert.strictEqual(u.searchParams.get('client_id'), 'ford-id'); assert.strictEqual(u.searchParams.get('redirect_uri'), RUECK);
    assert.strictEqual(u.searchParams.get('response_type'), 'code'); assert.strictEqual(u.searchParams.get('scope'), 'openid offline_access');
    assert.strictEqual(u.searchParams.get('code_challenge_method'), 'S256'); assert.strictEqual(u.searchParams.get('code_challenge'), sha(st.zustand.verifier));
    assert.strictEqual(u.searchParams.get('state'), st.zustand.state); assert.strictEqual(st.zustand.state.length, 16);
    ford._st = st;
  });
  await fall('Ford: codeTausch (client_secret im Body, kein Basic), auth_time aus id_token', async () => {
    S.reset((e) => {
      assert.strictEqual(e.method + ' ' + e.path, 'POST /b2c/oauth2/v2.0/token'); assert.strictEqual(e.q.get('p'), 'B2C_1A_FCON_AUTHORIZE');
      assert.ok(!e.headers.authorization);
      assert.deepStrictEqual(e.form, { grant_type: 'authorization_code', code: 'FCODE', redirect_uri: RUECK, client_id: 'ford-id', client_secret: 'ford-secret', code_verifier: ford._st.zustand.verifier });
      return { body: { access_token: 'FAT1', token_type: 'Bearer', expires_in: 1800, refresh_token: 'FRT1', id_token: jwt({ auth_time: AUTH_ZEIT }) } };
    });
    await wirft(fordMod.codeTausch(ford, RUECK + '?code=FCODE&state=falsch', ford._st), (e) => assert.ok(/passt nicht/.test(e.message)));
    await wirft(fordMod.codeTausch(ford, RUECK + '?error=access_denied', ford._st), (e) => assert.ok(/abgebrochen/.test(e.message)));
    const r = await fordMod.codeTausch(ford, RUECK + '?code=FCODE&state=' + ford._st.zustand.state, ford._st);
    const t = JSON.parse(r.token);
    assert.strictEqual(t.rt, 'FRT1'); assert.strictEqual(t.at, 'FAT1'); assert.strictEqual(t.seit, new Date(AUTH_ZEIT * 1000).toISOString());
    fordTok = r.token;
  });
  const fordTele = (at, extra) => (e) => {
    if (e.path === '/b2c/oauth2/v2.0/token') return extra(e);
    assert.strictEqual(e.method + ' ' + e.path, 'GET /fcon-query/v1/telemetry'); assert.strictEqual(e.headers.authorization, 'Bearer ' + at);
    return { body: { updateTime: '2026-12-18T09:00:00Z', vin: 'WF0XXX', metrics: { odometer: { updateTime: '2026-12-18T08:59:00.000Z', value: 45678.6 }, ignitionStatus: { value: 'OFF' } } } };
  };
  await fall('Ford: Telemetrie → metrics.odometer.value (frisches Token ohne Refresh)', async () => {
    S.reset(fordTele('FAT1', () => { throw new Error('kein Refresh erwartet'); }));
    const r = await fz.readOdometer(Object.assign({ token: fordTok }, ford), {});
    assert.strictEqual(r.km, 45679); assert.strictEqual(r.reportedAt, '2026-12-18T08:59:00.000Z');
    assert.deepStrictEqual(S.pfade(), ['GET /fcon-query/v1/telemetry']); assert.ok(!r.cache.hinweis);
  });
  await fall('Ford: atBis abgelaufen → Refresh, neuer rt über merken, Hinweis nach fast einem Jahr', async () => {
    const tok = JSON.stringify({ rt: 'FRT1', at: 'ALT', atBis: Date.now() - 1000, seit: new Date(Date.now() - 360 * 86400000).toISOString() });
    let rf = null; const gemerkt = [];
    S.reset(fordTele('FAT2', (e) => { rf = e.form; return { body: { access_token: 'FAT2', refresh_token: 'FRT2', expires_in: 1800 } }; }));
    const r = await fz.readOdometer(Object.assign({ token: tok }, ford), {}, { merken: (c) => gemerkt.push(c.tok.rt) });
    assert.deepStrictEqual(rf, { grant_type: 'refresh_token', refresh_token: 'FRT1', client_id: 'ford-id', client_secret: 'ford-secret' });
    assert.deepStrictEqual(gemerkt, ['FRT2']); assert.strictEqual(r.cache.tok.at, 'FAT2'); assert.ok(/fast ein Jahr/.test(r.cache.hinweis));
  });
  await fall('Ford: 401 beim Abruf → Refresh + Wiederholung; Refresh invalid_grant → falsch', async () => {
    let n = 0;
    S.reset((e) => {
      if (e.path === '/b2c/oauth2/v2.0/token') return { body: { access_token: 'FAT3', refresh_token: 'FRT3', expires_in: 1800 } };
      if (n++ === 0) return { status: 401, body: {} };
      assert.strictEqual(e.headers.authorization, 'Bearer FAT3'); return { body: { metrics: { odometer: { value: 100 } } } };
    });
    const r = await fz.readOdometer(Object.assign({ token: fordTok }, ford), {});
    assert.strictEqual(r.km, 100); assert.strictEqual(r.cache.tok.rt, 'FRT3');
    S.reset(() => ({ status: 400, body: { error: 'invalid_grant', error_description: 'AADB2C90080: The provided grant has expired.' } }));
    await wirft(fz.readOdometer(Object.assign({ token: JSON.stringify({ rt: 'X' }) }, ford), {}), (e) => assert.ok(e.badLogin && e.falsch));
  });

  // ================= Volvo =================
  console.log('Volvo');
  process.env.VOLVO_AUTH_URL = S.url + '/realms/volvocars/protocol/openid-connect'; process.env.VOLVO_API_URL = S.url;
  const volvoMod = require('../lib/marken/volvo');
  const volvo = { marke: 'volvo', clientId: 'vid-dc-abc', clientSecret: 'v-secret', key: 'vcc-key' };
  const VBASIC = basic('vid-dc-abc', 'v-secret');
  let volvoTok = null;
  await fall('Volvo: codeStart (Scopes, PKCE), alte „dc-“-Client-ID abgelehnt', () => {
    const st = volvoMod.codeStart(volvo, 'http://127.0.0.1:4711/oauth/volvo/callback');
    const u = new URL(st.url);
    assert.strictEqual(u.pathname, '/realms/volvocars/protocol/openid-connect/auth');
    assert.strictEqual(u.searchParams.get('scope'), 'openid conve:vehicle_relation conve:odometer_status');
    assert.strictEqual(u.searchParams.get('code_challenge'), sha(st.zustand.verifier)); assert.strictEqual(u.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(st.zustand.verifier.length >= 43 && st.zustand.verifier.length <= 128);
    assert.throws(() => volvoMod.codeStart({ clientId: 'dc-alt' }, 'x'), /31\.01\.2027/);
    volvo._st = st;
  });
  await fall('Volvo: codeTausch mit Basic-Auth, ohne client_id im Body', async () => {
    S.reset((e) => {
      assert.strictEqual(e.path, '/realms/volvocars/protocol/openid-connect/token'); assert.strictEqual(e.headers.authorization, VBASIC);
      assert.deepStrictEqual(e.form, { grant_type: 'authorization_code', code: 'VC', redirect_uri: 'http://127.0.0.1:4711/oauth/volvo/callback', code_verifier: volvo._st.zustand.verifier });
      return { body: { access_token: 'VAT1', expires_in: 300, refresh_expires_in: 7776000, refresh_token: 'VRT1', token_type: 'Bearer' } };
    });
    const r = await volvoMod.codeTausch(volvo, 'http://127.0.0.1:4711/oauth/volvo/callback?code=VC&state=' + volvo._st.zustand.state + '&session_state=x', volvo._st);
    assert.strictEqual(r.hinweis, ''); const t = JSON.parse(r.token); assert.strictEqual(t.rt, 'VRT1'); assert.ok(t.rtBis);
    volvoTok = r.token;
    S.reset(() => ({ body: { access_token: 'a', refresh_token: 'b', refresh_expires_in: 1800 } }));
    const k = await volvoMod.codeTausch(volvo, 'http://x/cb?code=VC&state=' + volvo._st.zustand.state, volvo._st);
    assert.ok(/Remember me/.test(k.hinweis));
  });
  const volvoApi = (at, odo) => (e) => {
    assert.strictEqual(e.headers['vcc-api-key'], 'vcc-key'); assert.strictEqual(e.headers.authorization, 'Bearer ' + at);
    if (e.path === '/connected-vehicle/v2/vehicles') return { body: { data: [{ vin: 'YV1ABCDEFGH123456' }] } };
    if (e.path === '/connected-vehicle/v2/vehicles/YV1ABCDEFGH123456/odometer') return { body: { data: { odometer: Object.assign({ value: 30000, unit: 'km', timestamp: '2024-12-30T14:18:56.849Z' }, odo || {}) } } };
    return { status: 404, body: {} };
  };
  let volvoCache = null;
  await fall('Volvo: ohne VIN → Fahrzeugliste, dann km-Stand; vcc-api-key + Bearer', async () => {
    S.reset(volvoApi('VAT1')); const gemerkt = [];
    const r = await fz.readOdometer(Object.assign({ token: volvoTok }, volvo), {}, { merken: (c) => gemerkt.push(c.tok.vin) });
    assert.strictEqual(r.km, 30000); assert.strictEqual(r.reportedAt, '2024-12-30T14:18:56.849Z');
    assert.deepStrictEqual(S.pfade(), ['GET /connected-vehicle/v2/vehicles', 'GET /connected-vehicle/v2/vehicles/YV1ABCDEFGH123456/odometer']);
    assert.strictEqual(gemerkt[gemerkt.length - 1], 'YV1ABCDEFGH123456');
    volvoCache = r.cache;
  });
  await fall('Volvo: Refresh mit Basic-Auth, gemerkte VIN, Meilen → km', async () => {
    const c = JSON.parse(JSON.stringify(volvoCache)); c.tok.atBis = 0;
    const h = volvoApi('VAT2', { value: 100, unit: 'miles' }); let rf = null;
    S.reset((e) => {
      if (e.path.endsWith('/token')) { assert.strictEqual(e.headers.authorization, VBASIC); rf = e.form; return { body: { access_token: 'VAT2', refresh_token: 'VRT2', expires_in: 300, refresh_expires_in: 7776000 } }; }
      return h(e);
    });
    const r = await fz.readOdometer(Object.assign({ token: volvoTok }, volvo), c);
    assert.deepStrictEqual(rf, { grant_type: 'refresh_token', refresh_token: 'VRT1' });
    assert.strictEqual(r.km, 161); assert.strictEqual(r.cache.tok.rt, 'VRT2');
    assert.deepStrictEqual(S.pfade(), ['POST /realms/volvocars/protocol/openid-connect/token', 'GET /connected-vehicle/v2/vehicles/YV1ABCDEFGH123456/odometer']);
  });
  await fall('Volvo: 401 „VCC-API-KEY“ → falsch ohne Refresh-Schleife', async () => {
    S.reset(() => ({ status: 401, body: { status: 401, error: { message: 'Access denied due to missing header VCC-API-KEY. Make sure to provide a valid key for an active application.' } } }));
    await wirft(fz.readOdometer(Object.assign({ token: volvoTok, vin: 'YV1ABCDEFGH123456' }, volvo), {}), (e) => { assert.ok(e.falsch); assert.strictEqual(e.code, 'api-key'); });
    assert.strictEqual(S.log.length, 1);
  });
  await fall('Volvo: Refresh 403 → erst temporary (10 min Kulanz), danach falsch', async () => {
    const c = JSON.parse(JSON.stringify(volvoCache)); c.tok.atBis = 0; const gemerkt = [];
    S.reset(() => ({ status: 403, body: { error: 'access_denied' } }));
    await wirft(fz.readOdometer(Object.assign({ token: volvoTok }, volvo), c, { merken: (x) => gemerkt.push(x.tok.r403) }), (e) => { assert.strictEqual(e.temporary, true); assert.ok(!e.falsch); });
    assert.ok(gemerkt.length === 1 && gemerkt[0] > 0, 'Beginn der 403-Phase gemerkt');
    c.tok.r403 = Date.now() - 11 * 60000;
    await wirft(fz.readOdometer(Object.assign({ token: volvoTok }, volvo), c), (e) => assert.ok(e.badLogin && e.falsch));
  });

  // ================= Toyota =================
  console.log('Toyota');
  process.env.TOYOTA_LOGIN_URL = S.url; process.env.TOYOTA_API_URL = S.url + '/api';
  const toyota = { marke: 'toyota', email: 'fahrer@example.org', password: 'geheim' };
  const TVIN = 'JTDKB20U123456789';
  const toyotaMock = (opt = {}) => {
    const st = { auth: [], authorize: null, token: [], api: [] };
    return { st, h: (e) => {
      const A = '/json/realms/root/realms/tme/authenticate';
      if (e.path === A) {
        assert.strictEqual(e.q.get('authIndexValue'), 'oneapp'); assert.strictEqual(e.headers['content-type'], 'application/json');
        st.auth.push({ cookie: e.headers.cookie || '', body: e.json });
        const b = e.json || {};
        if (!b.authId) return { headers: { 'set-cookie': ['route=r0ute; Max-Age=172800; Path=/', 'amlbcookie=01; Path=/'] }, body: { authId: 'A1', callbacks: ['Market Locale', 'Internationalization', 'UI Locales'].map((p, i) => ({ type: 'NameCallback', output: [{ name: 'prompt', value: p }], input: [{ name: 'IDToken' + (i + 1), value: '' }], _id: i })) } };
        assert.ok(/route=r0ute/.test(e.headers.cookie) && /amlbcookie=01/.test(e.headers.cookie), 'Cookies ab dem 2. Schritt');
        const cb = b.callbacks || [];
        const name = cb.find((x) => x.type === 'NameCallback' && x.output[0].value === 'User Name');
        const pw = cb.find((x) => x.type === 'PasswordCallback');
        if (pw) {
          if (pw.input[0].value !== 'geheim') return { status: 401, body: { code: 401, reason: 'Unauthorized', message: 'Login failure', detail: { failureUrl: 'error://passworderror' } } };
          return { headers: { 'set-cookie': ['iPlanetDirectoryPro=TOKID; Path=/'] }, body: { tokenId: 'TOKID', successUrl: '/console', realm: '/tme' } };
        }
        if (name) {
          if (name.input[0].value !== 'fahrer@example.org') return { body: { authId: 'A3', callbacks: [{ type: 'TextOutputCallback', output: [{ name: 'message', value: 'User Not Found' }, { name: 'messageType', value: '2' }] }] } };
          return { body: { authId: 'A3', callbacks: [{ type: 'PasswordCallback', output: [{ name: 'prompt', value: 'Password' }], input: [{ name: 'IDToken1', value: '' }], _id: 5 }, { type: 'ChoiceCallback', output: [{ name: 'choices', value: ['continue', 'resetpass'] }], input: [{ name: 'IDToken2', value: 0 }], _id: 6 }] } };
        }
        return { body: { authId: 'A2', callbacks: [{ type: 'NameCallback', output: [{ name: 'prompt', value: 'User Name' }], input: [{ name: 'IDToken1', value: '' }], _id: 3 }, { type: 'ChoiceCallback', output: [{ name: 'choices', value: ['Local', 'Google', 'Facebook', 'Apple'] }], input: [{ name: 'IDToken2', value: 0 }], _id: 4 }] } };
      }
      if (e.path === '/oauth2/realms/root/realms/tme/authorize') {
        st.authorize = e;
        assert.strictEqual(e.headers.cookie, 'iPlanetDirectoryPro=TOKID');
        assert.ok(e.url.includes('redirect_uri=com.toyota.oneapp:/oauth2Callback&code_challenge=plain&code_challenge_method=plain'));
        return { status: 302, headers: { location: 'com.toyota.oneapp:/oauth2Callback?code=TCODE&iss=https%3A%2F%2Fb2c-login.toyota-europe.com%2Foauth2%2Frealms%2Froot%2Frealms%2Ftme&client_id=oneapp' } };
      }
      if (e.path === '/oauth2/realms/root/realms/tme/access_token') {
        st.token.push(e);
        assert.strictEqual(e.headers.authorization, 'basic b25lYXBwOm9uZWFwcA==');
        if (e.form.grant_type === 'refresh_token') {
          assert.ok(!e.headers.cookie, 'Refresh ohne Cookies');
          if (opt.refreshKaputt) return { status: 400, body: { error: 'invalid_grant' } };
          return { body: { access_token: 'TAT2', refresh_token: 'TRT2', id_token: jwt({ uuid: 'U-1' }), expires_in: 3599 } };
        }
        assert.deepStrictEqual(e.form, { client_id: 'oneapp', code: 'TCODE', redirect_uri: 'com.toyota.oneapp:/oauth2Callback', grant_type: 'authorization_code', code_verifier: 'plain' });
        assert.ok(/iPlanetDirectoryPro=TOKID/.test(e.headers.cookie));
        return { body: { access_token: 'TAT1', refresh_token: 'TRT1', scope: 'openid profile write', id_token: jwt({ uuid: 'U-1' }), token_type: 'Bearer', expires_in: 3599 } };
      }
      if (e.path.startsWith('/api/')) {
        st.api.push(e);
        const h = e.headers;
        assert.strictEqual(h['x-api-key'], 'tTZipv6liF74PwMfk9Ed68AQ0bISswwf3iHQdqcF'); assert.strictEqual(h.api_key, 'tTZipv6liF74PwMfk9Ed68AQ0bISswwf3iHQdqcF');
        assert.strictEqual(h['x-guid'], 'U-1'); assert.strictEqual(h.guid, 'U-1');
        assert.strictEqual(h['x-client-ref'], crypto.createHmac('sha256', '2.26.1').update('U-1').digest('hex'));
        assert.strictEqual(h['x-appversion'], '2.26.1'); assert.strictEqual(h['x-osname'], 'Android'); assert.strictEqual(h['x-channel'], 'ONEAPP');
        assert.strictEqual(h['x-brand'], opt.brand || 'T'); assert.strictEqual(h['x-region'], 'EU');
        if (opt.api401 && opt.api401-- > 0) return { status: 401, body: { status: 'UNAUTHORIZED' } };
        assert.strictEqual(h.authorization, 'Bearer ' + (opt.at || 'TAT1'));
        if (e.path === '/api/v2/vehicle/guid') { assert.ok(!h.vin); return { body: { status: { messages: [{ responseCode: 'ONE-VL-10000' }] }, payload: [{ vin: 'JTNOTELEMETRY0000', extendedCapabilities: { telemetryCapable: false } }, { vin: TVIN, brand: 'T', extendedCapabilities: { telemetryCapable: true } }] } }; }
        if (e.path === '/api/v3/telemetry') { assert.strictEqual(h.vin, TVIN); return { body: { payload: { fuelType: 'B', odometer: opt.odo || { value: 30420, unit: 'km' }, timestamp: '2023-11-28T09:45:40Z' }, status: 'SUCCESS', code: 200 } }; }
      }
      return { status: 404 };
    } };
  };
  let toyotaCache = null;
  await fall('Toyota: ForgeRock-Anmeldung (4 Callbacks-Schritte, Cookies), authorize 302 → code, access_token, guid + Telemetrie', async () => {
    const m = toyotaMock(); S.reset(m.h); const gemerkt = [];
    const r = await fz.readOdometer(toyota, {}, { merken: (c) => gemerkt.push(c.tok.rt) });
    assert.strictEqual(m.st.auth.length, 4); assert.strictEqual(m.st.auth[0].cookie, '');
    assert.strictEqual(m.st.auth[2].body.callbacks[0].input[0].value, 'fahrer@example.org');
    assert.strictEqual(m.st.auth[3].body.callbacks[0].input[0].value, 'geheim');
    assert.strictEqual(m.st.token.length, 1);
    assert.strictEqual(r.km, 30420); assert.strictEqual(r.reportedAt, '2023-11-28T09:45:40.000Z');
    assert.deepStrictEqual(gemerkt, ['TRT1']); assert.strictEqual(r.cache.tok.uuid, 'U-1'); assert.strictEqual(r.cache.vin, TVIN); assert.strictEqual(r.cache.vinOk, true);
    toyotaCache = r.cache;
  });
  await fall('Toyota: gültiges Token aus dem Cache → nur Telemetrie; Meilen → km', async () => {
    const m = toyotaMock({ odo: { value: 100, unit: 'mi' } }); S.reset(m.h);
    const r = await fz.readOdometer(toyota, toyotaCache);
    assert.strictEqual(r.km, 161); assert.deepStrictEqual(S.pfade(), ['GET /api/v3/telemetry']);
  });
  await fall('Toyota: abgelaufenes Token → Refresh (ohne Cookies), neuer rt gemerkt', async () => {
    const c = JSON.parse(JSON.stringify(toyotaCache)); c.tok.atBis = 0;
    const m = toyotaMock({ at: 'TAT2' }); S.reset(m.h); const gemerkt = [];
    const r = await fz.readOdometer(toyota, c, { merken: (x) => gemerkt.push(x.tok.rt) });
    assert.strictEqual(r.km, 30420); assert.deepStrictEqual(gemerkt, ['TRT2']);
    assert.deepStrictEqual(m.st.token[0].form, { client_id: 'oneapp', redirect_uri: 'com.toyota.oneapp:/oauth2Callback', grant_type: 'refresh_token', code_verifier: 'plain', refresh_token: 'TRT1' });
    assert.strictEqual(m.st.auth.length, 0);
  });
  await fall('Toyota: Refresh abgelehnt → volle Anmeldung', async () => {
    const c = JSON.parse(JSON.stringify(toyotaCache)); c.tok.atBis = 0;
    const m = toyotaMock({ refreshKaputt: true }); S.reset(m.h);
    const r = await fz.readOdometer(toyota, c);
    assert.strictEqual(r.km, 30420); assert.strictEqual(m.st.auth.length, 4); assert.strictEqual(r.cache.tok.rt, 'TRT1');
  });
  await fall('Toyota: 401 beim Abruf → erst Refresh, dann Wiederholung', async () => {
    const m = toyotaMock({ api401: 1, at: 'TAT2' }); S.reset(m.h);
    const r = await fz.readOdometer(toyota, toyotaCache);
    assert.strictEqual(r.km, 30420); assert.strictEqual(m.st.auth.length, 0); assert.strictEqual(m.st.token.length, 1); assert.strictEqual(m.st.token[0].form.grant_type, 'refresh_token');
  });
  await fall('Toyota: Lexus über Land „L“ (x-brand L); Land „LU“ bleibt Toyota', async () => {
    let m = toyotaMock({ brand: 'L' }); S.reset(m.h);
    const r = await fz.readOdometer(Object.assign({}, toyota, { marke: 'lexus' }), toyotaCache);
    assert.strictEqual(r.km, 30420); assert.strictEqual(m.st.api[0].headers['x-appbrand'], 'L');
    m = toyotaMock(); S.reset(m.h);
    await fz.readOdometer(Object.assign({ country: 'LU' }, toyota), toyotaCache);
  });
  await fall('Toyota: andere VIN eingetragen → Fahrzeugliste wird neu geprüft', async () => {
    const m = toyotaMock(); S.reset(m.h);
    await wirft(fz.readOdometer(Object.assign({ vin: 'JTANDERE000000000' }, toyota), toyotaCache), (e) => { assert.strictEqual(e.code, 'vin'); assert.ok(e.falsch); });
  });
  await fall('Toyota: Anmeldung mit 429 abgelehnt → 4 Std. Sperre gemerkt, nächster Abruf sendet kein Passwort; Netzfehler sperrt nicht', async () => {
    let gemerkt = null;
    const merken = async (c) => { gemerkt = JSON.parse(JSON.stringify(c)); };
    const alt = process.env.TOYOTA_LOGIN_URL; process.env.TOYOTA_LOGIN_URL = 'http://127.0.0.1:9'; // nicht erreichbar
    try { await wirft(fz.readOdometer(toyota, {}, { merken }), (e) => assert.ok(e.temporary && !e.falsch)); } finally { process.env.TOYOTA_LOGIN_URL = alt; }
    assert.ok(!gemerkt || !gemerkt.anmeldeSperre, 'Netzfehler: keine Sperre');
    S.reset(() => ({ status: 429, body: {} }));
    await wirft(fz.readOdometer(toyota, {}, { merken }), (e) => assert.ok(e.temporary && !e.falsch));
    assert.ok(gemerkt && gemerkt.anmeldeSperre > Date.now() + 3.5 * 3600000, 'Sperre gemerkt');
    const m = toyotaMock(); S.reset(m.h);
    await wirft(fz.readOdometer(toyota, gemerkt), (e) => { assert.strictEqual(e.code, 'sperre'); assert.ok(e.temporary && e.bis === gemerkt.anmeldeSperre); });
    assert.strictEqual(m.st.auth.length + m.st.token.length, 0, 'kein Anmeldeversuch');
  });
  await fall('Toyota: Passwort falsch → falsch; E-Mail unbekannt → falsch', async () => {
    let m = toyotaMock(); S.reset(m.h);
    await wirft(fz.readOdometer(Object.assign({}, toyota, { password: 'x' }), {}), (e) => { assert.ok(e.badLogin && e.falsch); assert.strictEqual(e.code, 401); });
    m = toyotaMock(); S.reset(m.h);
    await wirft(fz.readOdometer(Object.assign({}, toyota, { email: 'nie@example.org' }), {}), (e) => { assert.ok(e.falsch); assert.strictEqual(e.code, 'user'); });
    assert.strictEqual(m.st.auth.length, 3);
  });

  // ================= Opel / Stellantis =================
  console.log('Opel / Stellantis');
  process.env.STELLANTIS_IDP_URL = S.url; process.env.STELLANTIS_API_URL = S.url + '/connectedcar/v4';
  const opelMod = require('../lib/marken/opel');
  const OPEL = { id: '07364655-93cb-4194-8158-6b035ac2c24c', secret: 'F2kK7lC5kF5qN7tM0wT8kE3cW1dP0wC5pI6vC0sQ5iP5cN8cJ8' };
  const opel = { marke: 'opel', country: 'DE' };
  let opelTok = null;
  await fall('Opel: codeStart → abfangen „mymopsdk://“, redirect mymopsdk://oauth2redirect/de, PKCE', () => {
    const st = opelMod.opel.codeStart(opel, 'http://localhost/egal');
    assert.strictEqual(st.abfangen, 'mymopsdk://');
    const u = new URL(st.url);
    assert.strictEqual(u.origin + u.pathname, S.url + '/am/oauth2/authorize');
    assert.strictEqual(u.searchParams.get('client_id'), OPEL.id); assert.strictEqual(u.searchParams.get('redirect_uri'), 'mymopsdk://oauth2redirect/de');
    assert.strictEqual(u.searchParams.get('scope'), 'openid profile'); assert.strictEqual(u.searchParams.get('locale'), 'de-DE');
    assert.strictEqual(u.searchParams.get('code_challenge'), sha(st.zustand.verifier));
    opel._st = st;
  });
  await fall('Opel: codeTausch (Basic client_id:secret, code_verifier)', async () => {
    S.reset((e) => {
      assert.strictEqual(e.method + ' ' + e.path, 'POST /am/oauth2/access_token'); assert.strictEqual(e.headers.authorization, basic(OPEL.id, OPEL.secret));
      assert.deepStrictEqual(e.form, { grant_type: 'authorization_code', code: 'OCODE', redirect_uri: 'mymopsdk://oauth2redirect/de', code_verifier: opel._st.zustand.verifier });
      return { body: { access_token: 'OAT1', refresh_token: 'ORT1', expires_in: 3600, id_token: 'x' } };
    });
    const r = await opelMod.opel.codeTausch(opel, 'mymopsdk://oauth2redirect/de?code=OCODE&state=' + opel._st.zustand.state, opel._st);
    const t = JSON.parse(r.token); assert.strictEqual(t.rt, 'ORT1'); assert.strictEqual(t.at, 'OAT1');
    opelTok = r.token;
    await wirft(opelMod.opel.codeTausch(opel, 'mymopsdk://oauth2redirect/de?error=access_denied', opel._st), (e) => assert.ok(/abgebrochen/.test(e.message)));
  });
  const psaApi = (realm, id, at) => (e) => {
    assert.strictEqual(e.headers['x-introspect-realm'], realm); assert.strictEqual(e.headers.authorization, 'Bearer ' + at);
    assert.strictEqual(e.q.get('client_id'), id); assert.strictEqual(e.q.get('locale'), 'de-DE'); assert.ok(/hal\+json/.test(e.headers.accept));
    if (e.path === '/connectedcar/v4/user/vehicles') return { body: { _embedded: { vehicles: [{ id: 'VID-1', vin: 'VXKUHZKXZ12345678', motorization: 'Electric' }] } } };
    if (e.path === '/connectedcar/v4/user/vehicles/VID-1/status') return { body: { odometer: { mileage: 23456.7, createdAt: '2026-12-17T07:52:00.000Z' } } };
    return { status: 404, body: { code: 40400 } };
  };
  let opelCache = null;
  await fall('Opel: Fahrzeugliste + Status → odometer.mileage', async () => {
    S.reset(psaApi('clientsB2COpel', OPEL.id, 'OAT1'));
    const r = await fz.readOdometer(Object.assign({ token: opelTok }, opel), {});
    assert.strictEqual(r.km, 23457); assert.strictEqual(r.reportedAt, '2026-12-17T07:52:00.000Z');
    assert.deepStrictEqual(S.pfade(), ['GET /connectedcar/v4/user/vehicles', 'GET /connectedcar/v4/user/vehicles/VID-1/status']);
    assert.strictEqual(r.cache.tok.auto, 'VID-1');
    opelCache = r.cache;
  });
  await fall('Opel: Refresh rotiert (scope, Basic) → merken mit neuem rt; gemerktes Auto ohne Liste', async () => {
    const c = JSON.parse(JSON.stringify(opelCache)); c.tok.atBis = 0; const gemerkt = []; let rf = null;
    const h = psaApi('clientsB2COpel', OPEL.id, 'OAT2');
    S.reset((e) => { if (e.path === '/am/oauth2/access_token') { assert.strictEqual(e.headers.authorization, basic(OPEL.id, OPEL.secret)); rf = e.form; return { body: { access_token: 'OAT2', refresh_token: 'ORT2', expires_in: 3600 } }; } return h(e); });
    const r = await fz.readOdometer(Object.assign({ token: opelTok }, opel), c, { merken: (x) => gemerkt.push(x.tok.rt) });
    assert.deepStrictEqual(rf, { grant_type: 'refresh_token', scope: 'openid profile', refresh_token: 'ORT1' });
    assert.deepStrictEqual(gemerkt, ['ORT2']); assert.strictEqual(r.km, 23457);
    assert.deepStrictEqual(S.pfade(), ['POST /am/oauth2/access_token', 'GET /connectedcar/v4/user/vehicles/VID-1/status']);
  });
  await fall('Opel: Refresh invalid_grant → falsch; Status 404 → temporary', async () => {
    const c = JSON.parse(JSON.stringify(opelCache)); c.tok.atBis = 0;
    S.reset(() => ({ status: 400, body: { error: 'invalid_grant', error_description: 'grant is invalid' } }));
    await wirft(fz.readOdometer(Object.assign({ token: opelTok }, opel), c), (e) => assert.ok(e.badLogin && e.falsch));
    S.reset((e) => (e.path.endsWith('/status') ? { status: 404, body: { code: 40400, message: "We didn't find the status for this vehicle" } } : psaApi('clientsB2COpel', OPEL.id, 'OAT1')(e)));
    await wirft(fz.readOdometer(Object.assign({ token: opelTok }, opel), opelCache), (e) => assert.strictEqual(e.temporary, true));
  });
  await fall('Peugeot über fahrzeug.js: eigener Realm/Client, VIN-Auswahl', async () => {
    const P = { id: '1eebc2d5-5df3-459b-a624-20abfcf82530' };
    S.reset(psaApi('clientsB2CPeugeot', P.id, 'PAT'));
    const r = await fz.readOdometer({ marke: 'peugeot', vin: 'vxkuhzkxz12345678', token: JSON.stringify({ rt: 'PRT', at: 'PAT', atBis: Date.now() + 3600000 }) }, {});
    assert.strictEqual(r.km, 23457); assert.strictEqual(r.cache.tok.vin, 'VXKUHZKXZ12345678');
    assert.strictEqual(opelMod.peugeot.codeStart({}).abfangen, 'mymap://');
  });

  // ================= Mercedes =================
  console.log('Mercedes');
  const mbMod = require('../lib/marken/mercedes');
  // Protobuf bauen
  const vi = (n) => { const a = []; n = BigInt(n); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; a.push(b); } while (n); return Buffer.from(a); };
  const tag = (nr, typ) => vi((nr << 3) | typ);
  const pV = (nr, n) => Buffer.concat([tag(nr, 0), vi(n)]);
  const pL = (nr, b) => { b = Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8'); return Buffer.concat([tag(nr, 2), vi(b.length), b]); };
  const pD = (nr, d) => { const b = Buffer.alloc(8); b.writeDoubleLE(d); return Buffer.concat([tag(nr, 1), b]); };
  const MVIN = 'W1K1770841N123456';
  const vsu = (km, o = {}) => pL(24, Buffer.concat([pV(1, o.seq || 7), pL(2, Buffer.concat([pL(1, o.vin || MVIN), pL(2, Buffer.concat([pL(1, o.vin || MVIN), pV(2, 1),
    pL(147, Buffer.concat([pV(1, km), pL(2, Buffer.concat([pL(1, pV(1, 1766000000)), o.status ? pV(2, o.status) : Buffer.alloc(0)])), pV(3, o.unit || 1), pL(4, km + ' km')]))]))]))]));
  const vep = (o) => pL(2, Buffer.concat([pL(1, Buffer.concat([pL(1, o.vin || MVIN), pL(2, Buffer.concat([pV(1, 3), pL(2, o.vin || MVIN), pV(10, 1766000000),
    pL(11, Buffer.concat([pL(1, 'range'), pL(2, pV(4, 400))])),
    pL(11, Buffer.concat([pL(1, 'odo'), pL(2, Buffer.concat([pV(1, 1766000100), o.ms ? pV(10, o.ms) : Buffer.alloc(0), o.status ? pV(3, o.status) : Buffer.alloc(0), o.int !== undefined ? pV(4, o.int) : pD(7, o.dbl), pL(11, 'x km')]))]))]))])), pV(2, 9)]));
  await fall('Mercedes-Protobuf: PushMessage Feld 24 / Attribut 147 (odo) + Ack E2 01', () => {
    const acks = [];
    const w = mbMod._auswerten(vsu(12345), MVIN, (b) => acks.push(b.toString('hex')));
    assert.deepStrictEqual(w, { km: 12345, at: new Date(1766000000 * 1000).toISOString() });
    assert.deepStrictEqual(acks, ['e201020807']);
  });
  await fall('Mercedes-Protobuf: Feld 24 – Meilen, Status ungültig, andere VIN, großer Wert (mehrbytiges varint)', () => {
    assert.ok(Math.abs(mbMod._auswerten(vsu(100, { unit: 2 }), MVIN, () => {}).km - 160.9344) < 1e-9);
    assert.strictEqual(mbMod._auswerten(vsu(100, { status: 4 }), MVIN, () => {}), null);
    assert.strictEqual(mbMod._auswerten(vsu(100, { vin: 'W1KANDERE00000000' }), MVIN, () => {}), null);
    const acks = []; assert.strictEqual(mbMod._auswerten(vsu(987654, { seq: 300 }), '', (b) => acks.push(b.toString('hex'))).km, 987654);
    assert.deepStrictEqual(acks, ['e2010308ac02']);
  });
  await fall('Mercedes-Protobuf: vepUpdates (Feld 2) Attribut „odo“ – double/int, Zeit in ms, Ack B2 01', () => {
    const acks = [];
    let w = mbMod._auswerten(vep({ dbl: 54321.5 }), MVIN, (b) => acks.push(b.toString('hex')));
    assert.deepStrictEqual(w, { km: 54321.5, at: new Date(1766000100 * 1000).toISOString() });
    assert.deepStrictEqual(acks, ['b201020809']);
    w = mbMod._auswerten(vep({ int: 777, ms: 1766000200123 }), MVIN, () => {});
    assert.deepStrictEqual(w, { km: 777, at: new Date(1766000200123).toISOString() });
    assert.strictEqual(mbMod._auswerten(vep({ int: 777, status: 1 }), MVIN, () => {}), null);
  });
  await fall('Mercedes-Protobuf: assigned_vehicles (Feld 19) → Ack BA 01 00, kein km', () => {
    const acks = [];
    assert.strictEqual(mbMod._auswerten(pL(19, pL(1, MVIN)), MVIN, (b) => acks.push(b.toString('hex'))), null);
    assert.deepStrictEqual(acks, ['ba0100']);
  });

  // WebSocket-Nachbau
  const WSS = mock(); await WSS.start(); W.push(WSS);
  const ws = { verb: [], plan: null };
  const rahmen = (op, d, fin = true) => { const l = d.length; const k = l < 126 ? Buffer.from([(fin ? 0x80 : 0) | op, l]) : Buffer.from([(fin ? 0x80 : 0) | op, 126, l >> 8, l & 255]); return Buffer.concat([k, d]); };
  WSS.srv.on('upgrade', (req, sock) => {
    WSS.socks.add(sock); sock.on('close', () => WSS.socks.delete(sock));
    const v = { headers: req.headers, rein: [], zu: false }; ws.verb.push(v);
    const plan = ws.plan(v);
    if (plan.status) { sock.end('HTTP/1.1 ' + plan.status + ' Nein\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return; }
    const acc = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + '\r\n\r\n');
    let rest = Buffer.alloc(0);
    sock.on('data', (c) => {
      rest = Buffer.concat([rest, c]);
      while (rest.length >= 2) {
        const op = rest[0] & 15, mask = rest[1] & 0x80; let l = rest[1] & 127, p = 2;
        if (l === 126) { l = rest.readUInt16BE(2); p = 4; }
        if (!mask) { v.unmaskiert = true; }
        if (rest.length < p + 4 + l) return;
        const m = rest.subarray(p, p + 4); const d = Buffer.from(rest.subarray(p + 4, p + 4 + l)); for (let i = 0; i < d.length; i++) d[i] ^= m[i % 4];
        rest = rest.subarray(p + 4 + l); v.rein.push({ op, d: d.toString('hex') });
        if (op === 8) v.zu = true;
      }
    });
    sock.on('error', () => {});
    for (const f of plan.senden || []) sock.write(f);
  });
  const MB_ODO = Buffer.concat([pL(19, pL(1, MVIN))]);
  const mbNormal = () => ({ senden: [rahmen(9, Buffer.from('hi')), rahmen(2, MB_ODO), rahmen(2, vsu(54321).subarray(0, 10), false), rahmen(0, vsu(54321).subarray(10), true)] });
  process.env.MB_WS_URL = WSS.url.replace('http:', 'ws:') + '/v2/ws'; process.env.MB_WS_WARTEN_MS = '3000';
  process.env.MB_LOGIN_URL = S.url; process.env.MB_BFF_URL = S.url + '/bff';
  const merc = { marke: 'mercedes', email: 'mb@example.org', password: 'mbpw' };
  const mbLogin = (opt = {}) => {
    const st = { schritte: [], challenge: null, token: [] };
    return { st, h: (e) => {
      st.schritte.push(e.method + ' ' + e.path);
      const dev = /CIAM\.DEVICE=([^;]+)/.exec(e.headers.cookie || '');
      if (e.path === '/as/authorization.oauth2') {
        assert.ok(dev, 'CIAM.DEVICE-Cookie'); st.geraet = dev[1];
        assert.strictEqual(e.q.get('client_id'), '62778dc4-1de3-44f4-af95-115f06a3a008'); assert.strictEqual(e.q.get('redirect_uri'), 'rismycar://login-callback');
        assert.strictEqual(e.q.get('scope'), 'email profile ciam-uid phone openid offline_access'); assert.ok(e.url.includes('scope=email%20profile'));
        st.challenge = e.q.get('code_challenge');
        return { status: 302, headers: { location: '/ciam/auth/login?resume=%2Fas%2FRES1%2Fresume%2Fas%2Fauthorization.ping', 'set-cookie': ['PF=abc; Path=/; Secure'] } };
      }
      if (e.path === '/ciam/auth/login' && e.method === 'GET') { assert.ok(/PF=abc/.test(e.headers.cookie)); return { headers: { 'content-type': 'text/html' }, body: '<html></html>' }; }
      if (e.path === '/ciam/auth/ua') { assert.ok(!e.headers.referer); assert.strictEqual(e.json.osName, 'iOS'); return { body: {} }; }
      if (e.path === '/ciam/auth/login/user') { assert.deepStrictEqual(e.json, { username: 'mb@example.org' }); return { body: { result: 'GOTO_LOGIN_PASSWORD' } }; }
      if (e.path === '/ciam/auth/login/pass') {
        assert.strictEqual(e.json.username, 'mb@example.org'); assert.strictEqual(e.json.rememberMe, false); assert.ok(e.json.rid);
        if (e.json.password !== 'mbpw') return { status: 400, body: { errorCode: 'INVALID_CREDENTIALS' } };
        if (opt.otp) return { body: { result: 'GOTO_LOGIN_OTP' } };
        return { body: { result: 'RESUME2OIDCP', token: 'PRE+TOKEN/1' } };
      }
      if (e.path === '/as/RES1/resume/as/authorization.ping') {
        assert.strictEqual(e.method, 'POST'); assert.strictEqual(e.body, 'token=' + encodeURIComponent('PRE+TOKEN/1'));
        return { status: 302, headers: { location: 'rismycar://login-callback?code=MBCODE&state=' } };
      }
      if (e.path === '/as/token.oauth2') {
        st.token.push(e);
        assert.strictEqual(e.headers['x-device-id'], opt.geraet || st.geraet); assert.ok(e.headers['ris-application-version']);
        if (e.form.grant_type === 'refresh_token') {
          if (opt.refreshKaputt) return { status: 400, body: { error: 'invalid_grant' } };
          return { body: { access_token: 'MAT2', refresh_token: 'MRT2', expires_in: 7199 } };
        }
        assert.strictEqual(e.form.code, 'MBCODE'); assert.strictEqual(sha(e.form.code_verifier), st.challenge);
        assert.strictEqual(e.form.client_id, '62778dc4-1de3-44f4-af95-115f06a3a008'); assert.strictEqual(e.form.redirect_uri, 'rismycar://login-callback');
        return { body: { access_token: 'MAT1', refresh_token: 'MRT1', expires_in: 7199 } };
      }
      if (e.path === '/bff/v2/vehicles') { assert.strictEqual(e.headers.authorization, 'Bearer MAT1'); return { body: { assignedVehicles: [{ fin: MVIN.toLowerCase() }], fleets: [{ bookedVehicles: [{ vin: MVIN }] }] } }; }
      return { status: 404 };
    } };
  };
  let mbCache = null;
  await fall('Mercedes: volle Anmeldung (Weiterleitung, ua, user, pass, resume → code, token) + Fahrzeugliste + WebSocket', async () => {
    const m = mbLogin(); S.reset(m.h); ws.plan = () => mbNormal(); ws.verb = [];
    const gemerkt = [];
    const r = await fz.readOdometer(merc, {}, { merken: (c) => gemerkt.push(c.tok.rt) });
    assert.strictEqual(r.km, 54321); assert.strictEqual(r.reportedAt, new Date(1766000000 * 1000).toISOString());
    assert.deepStrictEqual(m.st.schritte, ['GET /as/authorization.oauth2', 'GET /ciam/auth/login', 'POST /ciam/auth/ua', 'POST /ciam/auth/login/user', 'POST /ciam/auth/login/pass', 'POST /as/RES1/resume/as/authorization.ping', 'POST /as/token.oauth2', 'GET /bff/v2/vehicles']);
    assert.deepStrictEqual(gemerkt, ['MRT1']); assert.strictEqual(r.cache.vin, MVIN); assert.strictEqual(r.cache.geraet, m.st.geraet);
    const v = ws.verb[0];
    assert.strictEqual(v.headers.authorization, 'MAT1'); assert.strictEqual(v.headers['output-format'], 'PROTO'); assert.ok(v.headers['app-session-id']);
    await new Promise((ok) => setTimeout(ok, 100));
    assert.ok(!v.unmaskiert, 'Client-Rahmen maskiert');
    const ops = v.rein.map((x) => x.op + ':' + x.d);
    assert.ok(ops.includes('10:' + Buffer.from('hi').toString('hex')), 'Pong auf Ping');
    assert.ok(ops.includes('2:ba0100'), 'Ack assigned_vehicles'); assert.ok(ops.includes('2:e201020807'), 'Ack vehicle_status_updates');
    assert.ok(v.zu, 'Close-Rahmen gesendet');
    mbCache = r.cache;
  });
  await fall('Mercedes: Token abgelaufen → Refresh (X-Device-Id, ohne client_id), neuer rt gemerkt, WebSocket mit neuem Token', async () => {
    const c = JSON.parse(JSON.stringify(mbCache)); c.tok.atBis = 0;
    const m = mbLogin({ geraet: c.geraet }); S.reset(m.h); ws.plan = () => mbNormal(); ws.verb = []; const gemerkt = [];
    const r = await fz.readOdometer(merc, c, { merken: (x) => gemerkt.push(x.tok.rt) });
    assert.strictEqual(r.km, 54321);
    assert.deepStrictEqual(m.st.schritte, ['POST /as/token.oauth2']); assert.deepStrictEqual(m.st.token[0].form, { grant_type: 'refresh_token', refresh_token: 'MRT1' });
    assert.deepStrictEqual(gemerkt, ['MRT2']); assert.strictEqual(ws.verb[0].headers.authorization, 'MAT2');
  });
  await fall('Mercedes: WebSocket 401 → Refresh, zweiter Versuch; vepUpdates-Nachricht', async () => {
    const m = mbLogin({ geraet: mbCache.geraet }); S.reset(m.h); ws.verb = [];
    ws.plan = (v) => (v.headers.authorization === 'MAT1' ? { status: 401 } : { senden: [rahmen(2, vep({ int: 60001 }))] });
    const r = await fz.readOdometer(merc, mbCache);
    assert.strictEqual(r.km, 60001); assert.strictEqual(ws.verb.length, 2); assert.deepStrictEqual(m.st.schritte, ['POST /as/token.oauth2']);
  });
  await fall('Mercedes: Refresh abgelehnt → volle Anmeldung; WebSocket 429 → temporary', async () => {
    const c = JSON.parse(JSON.stringify(mbCache)); c.tok.atBis = 0;
    const m = mbLogin({ refreshKaputt: true, geraet: c.geraet }); S.reset(m.h); ws.plan = () => ({ status: 429 });
    await wirft(fz.readOdometer(Object.assign({ vin: MVIN }, merc), c), (e) => { assert.strictEqual(e.temporary, true); assert.ok(/429/.test(e.message)); });
    assert.strictEqual(m.st.schritte.filter((x) => x === 'POST /ciam/auth/login/pass').length, 1);
  });
  await fall('Mercedes: kein km-Stand in der Wartezeit → temporary; 2FA / falsches Passwort → falsch', async () => {
    process.env.MB_WS_WARTEN_MS = '400';
    let m = mbLogin(); S.reset(m.h); ws.plan = () => ({ senden: [rahmen(2, MB_ODO)] });
    await wirft(fz.readOdometer(Object.assign({ vin: MVIN }, merc), mbCache), (e) => assert.strictEqual(e.temporary, true));
    process.env.MB_WS_WARTEN_MS = '3000';
    m = mbLogin({ otp: true }); S.reset(m.h);
    await wirft(fz.readOdometer(merc, {}), (e) => { assert.ok(e.badLogin && !e.falsch); assert.strictEqual(e.code, 'mfa'); });
    m = mbLogin(); S.reset(m.h);
    await wirft(fz.readOdometer(Object.assign({}, merc, { password: 'x' }), {}), (e) => { assert.ok(e.badLogin && e.falsch); assert.strictEqual(e.code, 'pass'); });
  });

  await S.stop(); for (const w of W) await w.stop();
  console.log((fehler ? '✗ ' + fehler + ' von ' : '✓ alle ') + anzahl + ' Fälle' + (fehler ? ' fehlgeschlagen' : ' bestanden'));
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
